import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { absurd } from "effect/Function";
import * as Schema from "effect/Schema";
import * as fc from "fast-check";
import type { S3Object, S3Route, UploadHandle } from "sendwich/client";
import { s3Upload } from "sendwich/client";
import { vi } from "vitest";

import type { RefusalBody, SignRequest } from "../../src/protocol/endpoint.js";
import {
  completeRequest,
  openRequest,
  signRequest,
  startRequest,
} from "../../src/protocol/endpoint.js";
import {
  advance,
  fakeTime,
  modelCheck,
  presignedFor,
  run,
} from "./fixtures.js";

type Failure = "busy" | "denied" | "gone";

type Command =
  | { readonly kind: "add"; readonly count: number }
  | { readonly kind: "upload" | "reset" | "elapse" }
  | { readonly kind: "answer"; readonly pick: number }
  | { readonly kind: "fail"; readonly pick: number; readonly failure: Failure }
  | {
      readonly kind: "retry" | "cancel" | "remove";
      readonly pick: number;
    };

const concurrency = 2;

const attempts = 2;

const partSize = 5 * 1024 * 1024;

type Mode = "sign" | "route" | "route with onUploaded";

const route = "https://app.example.com/api/uploads";

const inParts = (file: File) => Number(file.name.slice(1)) % 2 === 0;

const handleOf = (
  mode: Mode
): UploadHandle<S3Object, Readonly<Record<string, never>>, undefined> =>
  mode === "sign"
    ? s3Upload({
        key: ({ file }) => file.name,
        multipart: inParts,
        sign: presignedFor,
      })
    : s3Upload<S3Route<undefined, S3Object>>({
        endpoint: route,
        multipart: inParts,
      });

type Uploader = ReturnType<ReturnType<typeof handleOf>["uploader"]>;

type Status = ReturnType<Uploader["getSnapshot"]>["files"][number]["status"];

const resumable: ReadonlySet<Status> = new Set([
  "idle",
  "queued",
  "uploading",
  "failed",
]);

interface Pending {
  readonly operation: "create" | "put" | "part" | "complete" | "confirm";
  readonly key: string;
  readonly uploadId: string | null;
  readonly partNumber: number;
  readonly request: Request;
  readonly answer: (response: Response) => void;
}

interface StoredUpload {
  readonly key: string;
  readonly parts: Map<
    number,
    { readonly etag: string; readonly bytes: Uint8Array }
  >;
  state: "open" | "completed" | "aborted" | "expired";
}

const s3Xml = (body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;

const s3Error = (code: string, status: number) =>
  new Response(
    s3Xml(`<Error><Code>${code}</Code><Message>${code}</Message></Error>`),
    {
      status,
    }
  );

const refusals = {
  busy: ["SlowDown", 503],
  denied: ["AccessDenied", 403],
  gone: ["NoSuchUpload", 404],
} as const satisfies Record<Failure, readonly [string, number]>;

const without = <A>(list: A[], entry: A) => {
  const index = list.indexOf(entry);

  if (index !== -1) {
    list.splice(index, 1);
  }
};

const operationOf = (method: string, query: URLSearchParams) => {
  if (query.has("uploads")) {
    return "create";
  }

  if (method === "PUT") {
    return query.has("partNumber") ? "part" : "put";
  }

  return "complete";
};

const routeMessage = Schema.Union([
  startRequest,
  openRequest,
  signRequest,
  completeRequest,
]);

type RouteMessage = typeof routeMessage.Type;

const decodeMessage = Schema.decodeUnknownSync(routeMessage);

const refusal = (status: number, body: RefusalBody) =>
  Response.json(body, { status });

const confirmRefusals = {
  busy: () => new Response("busy", { status: 503 }),
  denied: () =>
    refusal(403, {
      code: "forbidden",
      detail:
        "The upload grant expired. Retry the file to start the upload again.",
      message: "The upload was not allowed. Try again.",
    }),
  gone: () =>
    refusal(409, {
      code: "not_stored",
      detail:
        "S3 holds no object at the key to match the upload, so the file uploads again.",
      message: "The upload did not finish. Try again.",
    }),
} as const satisfies Record<Failure, () => Response>;

const presignedAt = (key: string, message: SignRequest) => {
  if (message.operation === "putObject") {
    return presignedFor({
      contentType: "video/mp4",
      key,
      operation: message.operation,
    });
  }

  if (message.operation === "uploadPart") {
    return presignedFor({
      key,
      operation: message.operation,
      partNumber: message.partNumber,
      uploadId: message.uploadId,
    });
  }

  return presignedFor({
    key,
    operation: message.operation,
    uploadId: message.uploadId,
  });
};

const partList =
  /<Part><PartNumber>(?<number>\d+)<\/PartNumber><ETag>(?<etag>[^<]+)<\/ETag><\/Part>/gu;

const bytesOf = (index: number) => {
  const bytes = new Uint8Array(partSize + 3).fill(index);

  bytes.set([index, 1, 2], partSize);

  return bytes;
};

const fakeS3 = (mode: Mode, resuming: (key: string) => boolean) => {
  const uploads = new Map<string, StoredUpload>();
  const objects = new Map<string, Uint8Array>();
  const pending: Pending[] = [];
  const acknowledged = new Set<string>();
  const violations: string[] = [];
  const grants = new Map<string, { readonly key: string; refused: boolean }>();
  const stored = new Set<string>();
  const confirmed = new Map<string, unknown>();

  const store = (key: string, object: Uint8Array) => {
    if (!Buffer.from(object).equals(bytesOf(Number(key.slice(1))))) {
      violations.push(`object ${key} differs from the file's bytes`);
    }

    objects.set(key, object);
    stored.add(key);
  };

  const opened = (key: string) => {
    const uploadId = `up-${uploads.size + 1}`;

    uploads.set(uploadId, { key, parts: new Map(), state: "open" });

    return uploadId;
  };

  const granted = (grant: string, type: string) => {
    const known = grants.get(grant);

    if (known === undefined || known.refused) {
      violations.push(`${type} with the refused grant ${grant}`);
    }

    return known?.key ?? "";
  };

  const answerRoute = (
    request: Request,
    message: RouteMessage
  ): Response | Promise<Response> => {
    switch (message.type) {
      case "start": {
        return Response.json({
          complete: mode === "route with onUploaded",
          files: message.files.map(({ name }) => {
            const grant = `g${grants.size + 1}`;

            grants.set(grant, { key: name, refused: false });

            return { grant, key: name, partSize };
          }),
        });
      }

      case "open": {
        return Response.json({
          grant: message.grant,
          uploadId: opened(granted(message.grant, "open")),
        });
      }

      case "sign": {
        const key = granted(message.grant, "sign");

        if (message.operation !== "abortMultipartUpload" && stored.has(key)) {
          violations.push(`${message.operation} of ${key} after S3 stored it`);
        }

        return Response.json({
          headers: {},
          url: presignedAt(key, message).url,
        });
      }

      case "complete": {
        const key = granted(message.grant, "complete");

        if (mode !== "route with onUploaded") {
          violations.push(`complete of ${key} at a route without onUploaded`);
        }

        // @effect-diagnostics-next-line newPromise:off -- the fake route holds each complete message until a command answers it, or until the client aborts it
        return new Promise<Response>((resolve, reject) => {
          const entry: Pending = {
            answer: resolve,
            key,
            operation: "confirm",
            partNumber: 0,
            request,
            uploadId: message.grant,
          };

          pending.push(entry);
          request.signal.addEventListener(
            "abort",
            () => {
              without(pending, entry);
              reject(new Error("The client aborted the request"));
            },
            { once: true }
          );
        });
      }

      default: {
        return absurd(message);
      }
    }
  };

  const abort = (uploadId: string) => {
    const upload = uploads.get(uploadId);

    if (upload === undefined) {
      violations.push(`abort of unknown upload ${uploadId}`);

      return s3Error("NoSuchUpload", 404);
    }

    if (upload.state === "completed") {
      violations.push(`abort of completed upload ${uploadId}`);
    }

    if (pending.some((entry) => entry.uploadId === uploadId)) {
      violations.push(
        `abort of ${uploadId} while a request for it is in flight`
      );
    }

    if (resuming(upload.key)) {
      violations.push(`abort of ${uploadId} while ${upload.key} can resume`);
    }

    if (upload.state !== "open") {
      return s3Error("NoSuchUpload", 404);
    }

    upload.state = "aborted";

    return new Response(null, { status: 204 });
  };

  vi.stubGlobal("fetch", (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const key = url.pathname.slice(1);

    if (request.url === route) {
      return request
        .clone()
        .json()
        .then(decodeMessage)
        .then((message) => answerRoute(request, message));
    }

    const uploadId = url.searchParams.get("uploadId");
    const partNumber = Number(url.searchParams.get("partNumber"));

    if (request.method === "DELETE") {
      return Promise.resolve(abort(uploadId ?? ""));
    }

    const operation = operationOf(request.method, url.searchParams);

    if (operation === "part" && acknowledged.has(`${uploadId}#${partNumber}`)) {
      violations.push(
        `part ${partNumber} of ${uploadId} re-sent after S3 acknowledged it`
      );
    }

    if (operation !== "complete" && stored.has(key)) {
      violations.push(`${operation} of ${key} re-sent after S3 stored it`);
    }

    // @effect-diagnostics-next-line newPromise:off -- the fake S3 holds each request until a command answers it, or until the client aborts it
    return new Promise((resolve, reject) => {
      const entry: Pending = {
        answer: resolve,
        key,
        operation,
        partNumber,
        request,
        uploadId,
      };

      pending.push(entry);
      request.signal.addEventListener(
        "abort",
        () => {
          without(pending, entry);
          reject(new Error("The client aborted the request"));
        },
        { once: true }
      );
    });
  });

  const accept = (entry: Pending, bytes: Uint8Array): Response => {
    const upload = uploads.get(entry.uploadId ?? "");

    if (entry.operation === "confirm") {
      if (!objects.has(entry.key)) {
        violations.push(`complete of ${entry.key} before S3 stored it`);
      }

      const data = { confirmed: `${entry.key} with ${entry.uploadId}` };

      confirmed.set(entry.key, data);

      return Response.json({ data });
    }

    if (entry.operation === "put") {
      store(entry.key, bytes);

      return new Response(null, { headers: { ETag: '"whole"' } });
    }

    if (entry.operation === "create") {
      const uploadId = opened(entry.key);

      return new Response(
        s3Xml(
          `<InitiateMultipartUploadResult><Key>${entry.key}</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`
        )
      );
    }

    if (upload?.state !== "open") {
      violations.push(
        `${entry.operation} of ${entry.uploadId} after it closed`
      );

      return s3Error("NoSuchUpload", 404);
    }

    if (entry.operation === "part") {
      const etag = `"${entry.uploadId}-${entry.partNumber}"`;

      upload.parts.set(entry.partNumber, { bytes, etag });
      acknowledged.add(`${entry.uploadId}#${entry.partNumber}`);

      return new Response(null, { headers: { ETag: etag } });
    }

    const listed = [...new TextDecoder().decode(bytes).matchAll(partList)];

    const parts = listed.flatMap(({ groups }, index) => {
      const part = upload.parts.get(index + 1);

      return part !== undefined &&
        Number(groups?.number) === index + 1 &&
        part.etag === groups?.etag
        ? [part.bytes]
        : [];
    });

    if (parts.length !== listed.length || parts.length !== upload.parts.size) {
      violations.push(`complete of ${entry.uploadId} lists the wrong parts`);

      return s3Error("InvalidPart", 400);
    }

    store(entry.key, Buffer.concat(parts));
    upload.state = "completed";

    return new Response(
      s3Xml(
        `<CompleteMultipartUploadResult><Key>${entry.key}</Key></CompleteMultipartUploadResult>`
      )
    );
  };

  return {
    answer: (entry: Pending) =>
      Effect.promise(() => entry.request.arrayBuffer()).pipe(
        Effect.flatMap((body) =>
          Effect.sync(() => {
            without(pending, entry);
            entry.answer(accept(entry, new Uint8Array(body)));
          })
        )
      ),
    confirmed,
    fail: (entry: Pending, failure: Failure) =>
      Effect.sync(() => {
        without(pending, entry);

        if (entry.operation === "confirm") {
          if (failure !== "busy") {
            const grant = grants.get(entry.uploadId ?? "");

            if (grant !== undefined) {
              grant.refused = true;
            }

            stored.delete(entry.key);
          }

          if (failure === "gone") {
            objects.delete(entry.key);
          }

          entry.answer(confirmRefusals[failure]());

          return;
        }

        const upload = uploads.get(entry.uploadId ?? "");

        const sent =
          failure === "gone" && upload === undefined ? "busy" : failure;

        if (upload !== undefined && sent === "gone") {
          upload.state = "expired";
        }

        const [code, status] = refusals[sent];

        entry.answer(s3Error(code, status));
      }),
    objects,
    pending,
    uploads,
    violations,
  };
};

const settle = Effect.repeat(Effect.yieldNow, { times: 60 });

interface Picked {
  readonly added: readonly string[];
  readonly id: string;
  readonly request: Pending | undefined;
}

const drive = (
  uploader: Uploader,
  s3: ReturnType<typeof fakeS3>,
  command: Command,
  { added, id, request }: Picked
): Effect.Effect<unknown> => {
  switch (command.kind) {
    case "add": {
      return Effect.sync(() => {
        uploader.add(
          added.map(
            (name) =>
              new File([bytesOf(Number(name.slice(1)))], name, {
                type: "video/mp4",
              })
          )
        );
      });
    }

    case "upload": {
      return Effect.forkChild(run(uploader.upload));
    }

    case "reset": {
      return Effect.sync(uploader.reset);
    }

    case "elapse": {
      return advance(5000);
    }

    case "answer":
    case "fail": {
      if (request === undefined) {
        return Effect.void;
      }

      return command.kind === "answer"
        ? s3.answer(request)
        : s3.fail(request, command.failure);
    }

    case "retry":
    case "cancel":
    case "remove": {
      return Effect.sync(() => {
        uploader[command.kind](id);
      });
    }

    default: {
      return absurd(command);
    }
  }
};

const runSequence = ({
  commands,
  mode,
}: {
  readonly mode: Mode;
  readonly commands: readonly Command[];
}) =>
  Effect.gen(function* runCommands() {
    let destroyed = false;
    let named = 1;

    const uploader = handleOf(mode).uploader({
      concurrency,
      retry: { attempts },
    });

    const canResume = (key: string) =>
      !destroyed &&
      uploader
        .getSnapshot()
        .files.some((file) => file.name === key && resumable.has(file.status));

    const s3 = fakeS3(mode, canResume);

    for (const command of commands) {
      const pick = "pick" in command ? command.pick : 0;
      const { files } = uploader.getSnapshot();
      const first = named;
      const count = command.kind === "add" ? command.count : 0;

      yield* drive(uploader, s3, command, {
        added: Array.from({ length: count }, (_, index) => `f${first + index}`),
        id: files[pick % Math.max(1, files.length)]?.id ?? "",
        request: s3.pending[pick % Math.max(1, s3.pending.length)],
      });
      named += count;
      yield* settle;

      const label = JSON.stringify(command);

      expect(
        [...s3.uploads.values()].flatMap((upload) =>
          upload.state === "open" && !canResume(upload.key) ? [upload.key] : []
        ),
        `${label}: only a file that can still resume keeps its upload open`
      ).toStrictEqual([]);
      expect(
        uploader
          .getSnapshot()
          .files.flatMap((file) =>
            file.status === "complete" && !s3.objects.has(file.name)
              ? [file.name]
              : []
          ),
        `${label}: S3 stores an object for every completed file`
      ).toStrictEqual([]);
      expect(
        uploader
          .getSnapshot()
          .files.flatMap((file) =>
            file.status === "complete" ? [[file.name, file.result]] : []
          ),
        `${label}: a file completes through a route with onUploaded only with what its complete message answered, and otherwise with its key`
      ).toStrictEqual(
        uploader
          .getSnapshot()
          .files.flatMap((file) =>
            file.status === "complete"
              ? [
                  [
                    file.name,
                    mode === "route with onUploaded"
                      ? (s3.confirmed.get(file.name) ?? "never confirmed")
                      : expect.objectContaining({ key: file.name }),
                  ],
                ]
              : []
          )
      );
      expect(s3.violations.join("\n"), label).toBe("");
    }

    destroyed = true;
    uploader.destroy();
    yield* settle;

    expect(
      [...s3.uploads].flatMap(([uploadId, upload]) =>
        upload.state === "open" ? [uploadId] : []
      ),
      "every upload is completed or aborted after destroy"
    ).toStrictEqual([]);
    expect(s3.pending, "destroy stops every request").toStrictEqual([]);
    expect(s3.violations.join("\n"), "destroy").toBe("");
  });

const pick = fc.nat({ max: 7 });

const weighted = <A>(weight: number, arbitrary: fc.Arbitrary<A>) => ({
  arbitrary,
  weight,
});

const command: fc.Arbitrary<Command> = fc.oneof(
  weighted(
    2,
    fc.record({
      count: fc.integer({ max: 2, min: 1 }),
      kind: fc.constant("add" as const),
    })
  ),
  weighted(3, fc.record({ kind: fc.constant("upload" as const) })),
  weighted(2, fc.record({ kind: fc.constant("elapse" as const) })),
  weighted(1, fc.record({ kind: fc.constant("reset" as const) })),
  weighted(12, fc.record({ kind: fc.constant("answer" as const), pick })),
  weighted(
    3,
    fc.record({
      failure: fc.constantFrom<Failure>("busy", "denied", "gone"),
      kind: fc.constant("fail" as const),
      pick,
    })
  ),
  weighted(2, fc.record({ kind: fc.constant("retry" as const), pick })),
  weighted(
    1,
    fc.record({
      kind: fc.constantFrom("cancel" as const, "remove" as const),
      pick,
    })
  )
);

const started: readonly Command[] = [
  { count: 1, kind: "add" },
  { kind: "upload" },
  { kind: "answer", pick: 0 },
  { kind: "answer", pick: 0 },
];

const answered = (times: number): readonly Command[] =>
  Array.from({ length: times }, () => ({ kind: "answer", pick: 0 }) as const);

const confirming: readonly (readonly Command[])[] = [
  [{ count: 1, kind: "add" }, { kind: "upload" }, ...answered(1)],
  [
    { count: 1, kind: "add" },
    { kind: "reset" },
    { count: 1, kind: "add" },
    { kind: "upload" },
    ...answered(3),
  ],
];

const examples: [Sequence][] = [
  ...(
    [
      [...started, { kind: "cancel", pick: 0 }],
      [
        ...started,
        { failure: "denied", kind: "fail", pick: 0 },
        { kind: "remove", pick: 0 },
      ],
      [...started, { kind: "reset" }],
      [...started, { failure: "denied", kind: "fail", pick: 0 }],
    ] satisfies readonly Command[][]
  ).map((commands): [Sequence] => [{ commands, mode: "sign" }]),
  ...(["busy", "denied", "gone"] as const).flatMap((failure) =>
    confirming.flatMap((stored) =>
      (
        [
          [
            ...stored,
            { failure, kind: "fail", pick: 0 },
            { kind: "elapse" },
            { kind: "retry", pick: 0 },
            { kind: "elapse" },
            ...answered(4),
          ],
          [
            ...stored,
            { failure, kind: "fail", pick: 0 },
            { kind: "remove", pick: 0 },
          ],
        ] satisfies readonly Command[][]
      ).map((commands): [Sequence] => [
        { commands, mode: "route with onUploaded" },
      ])
    )
  ),
];

interface Sequence {
  readonly mode: Mode;
  readonly commands: readonly Command[];
}

describe("generated s3Upload model", () => {
  it.live(
    "keeps every part S3 acknowledged, never re-sends a stored file's bytes, completes a routed file only with the data its complete message answered, and aborts every upload a dropped file leaves open but never one a file can resume or has completed",
    () =>
      Effect.gen(function* generated() {
        yield* fakeTime;

        yield* modelCheck(
          fc.record({
            commands: fc.array(command, {
              maxLength: 32,
              minLength: 1,
              size: "max",
            }),
            mode: fc.constantFrom<Mode>(
              "sign",
              "route",
              "route with onUploaded"
            ),
          }),
          runSequence,
          { examples, numRuns: 1000 }
        );
      }),
    120_000
  );
});
