import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { absurd } from "effect/Function";
import * as fc from "fast-check";
import { s3Upload } from "puppy/client";
import { vi } from "vitest";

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

const handleOf = () =>
  s3Upload({
    key: ({ file }) => file.name,
    multipart: true,
    sign: presignedFor,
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
  readonly operation: "create" | "part" | "complete";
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

  return method === "PUT" ? "part" : "complete";
};

const refusalOf = (failure: Failure, upload: StoredUpload | undefined) => {
  if (failure === "denied") {
    return s3Error("AccessDenied", 403);
  }

  return failure === "gone" && upload !== undefined
    ? s3Error("NoSuchUpload", 404)
    : s3Error("SlowDown", 503);
};

const partList =
  /<Part><PartNumber>(?<number>\d+)<\/PartNumber><ETag>(?<etag>[^<]+)<\/ETag><\/Part>/gu;

const bytesOf = (index: number) => {
  const bytes = new Uint8Array(partSize + 3).fill(index);

  bytes.set([index, 1, 2], partSize);

  return bytes;
};

// oxlint-disable promise/avoid-new -- the fake S3 holds each request until a command answers it, or until the client aborts it
const fakeS3 = (resuming: (key: string) => boolean) => {
  const uploads = new Map<string, StoredUpload>();
  const objects = new Map<string, Uint8Array>();
  const pending: Pending[] = [];
  const acknowledged = new Set<string>();
  const violations: string[] = [];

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

  vi.stubGlobal(
    "fetch",
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the fake S3 answers fetch with a Promise it settles later
    (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      const key = url.pathname.slice(1);
      const uploadId = url.searchParams.get("uploadId");
      const partNumber = Number(url.searchParams.get("partNumber"));

      if (request.method === "DELETE") {
        return Promise.resolve(abort(uploadId ?? ""));
      }

      const operation = operationOf(request.method, url.searchParams);

      if (
        operation === "part" &&
        acknowledged.has(`${uploadId}#${partNumber}`)
      ) {
        violations.push(
          `part ${partNumber} of ${uploadId} re-sent after S3 acknowledged it`
        );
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
    }
  );

  const accept = (entry: Pending, bytes: Uint8Array): Response => {
    const upload = uploads.get(entry.uploadId ?? "");

    if (entry.operation === "create") {
      const uploadId = `up-${uploads.size + 1}`;

      uploads.set(uploadId, {
        key: entry.key,
        parts: new Map(),
        state: "open",
      });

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

    const object = Buffer.concat(parts);

    if (!object.equals(bytesOf(Number(entry.key.slice(1))))) {
      violations.push(`object ${entry.key} differs from the file's bytes`);
    }

    objects.set(entry.key, object);
    upload.state = "completed";

    return new Response(
      s3Xml(
        `<CompleteMultipartUploadResult><Key>${entry.key}</Key></CompleteMultipartUploadResult>`
      )
    );
  };

  return {
    answer: (entry: Pending) =>
      Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to Effect
        () => entry.request.arrayBuffer()
      ).pipe(
        Effect.flatMap((body) =>
          Effect.sync(() => {
            without(pending, entry);
            entry.answer(accept(entry, new Uint8Array(body)));
          })
        )
      ),
    fail: (entry: Pending, failure: Failure) =>
      Effect.sync(() => {
        without(pending, entry);

        const upload = uploads.get(entry.uploadId ?? "");

        if (failure === "gone" && upload !== undefined) {
          upload.state = "expired";
        }

        entry.answer(refusalOf(failure, upload));
      }),
    objects,
    pending,
    uploads,
    violations,
  };
};
// oxlint-enable promise/avoid-new

interface ModelFile {
  readonly name: string;
  readonly status: Status;
  readonly tries: number;
  readonly code: string | null;
  readonly backoff: boolean;
}

const pump = (files: readonly ModelFile[]): readonly ModelFile[] => {
  let free =
    concurrency - files.filter((file) => file.status === "uploading").length;

  return files.map((file) => {
    if (file.status !== "queued" || free === 0) {
      return file;
    }

    free -= 1;

    return { ...file, backoff: false, status: "uploading", tries: 1 };
  });
};

const queued = (file: ModelFile): ModelFile => ({
  ...file,
  code: null,
  status: "queued",
  tries: 0,
});

const failed =
  (code: string, retryable: boolean) =>
  (file: ModelFile): ModelFile =>
    retryable && file.tries < attempts
      ? { ...file, backoff: true, tries: file.tries + 1 }
      : { ...file, code, status: "failed" };

const active: ReadonlySet<Status> = new Set(["queued", "uploading"]);

interface Step {
  readonly command: Command;
  readonly target: ModelFile | undefined;
  readonly request: Pending | undefined;
  readonly added: readonly string[];
}

const nextFiles = (
  files: readonly ModelFile[],
  { added, command, request, target }: Step
): readonly ModelFile[] => {
  const change = (
    name: string | undefined,
    to: (file: ModelFile) => ModelFile
  ) => files.map((file) => (file.name === name ? to(file) : file));

  switch (command.kind) {
    case "add": {
      return [
        ...files,
        ...added.map((name) => ({
          backoff: false,
          code: null,
          name,
          status: "idle" as const,
          tries: 0,
        })),
      ];
    }

    case "upload": {
      return files.map((file) =>
        file.status === "idle" ? queued(file) : file
      );
    }

    case "reset": {
      return [];
    }

    case "elapse": {
      return files.map((file) => ({ ...file, backoff: false }));
    }

    case "answer": {
      return request?.operation === "complete"
        ? change(request.key, (file) => ({ ...file, status: "complete" }))
        : files;
    }

    case "fail": {
      return change(
        request?.key,
        command.failure === "denied"
          ? failed("forbidden", false)
          : failed("server", true)
      );
    }

    case "retry": {
      return target?.status === "failed" ? change(target.name, queued) : files;
    }

    case "cancel": {
      return change(target?.name, (file) =>
        active.has(file.status) ? { ...file, status: "canceled" } : file
      );
    }

    case "remove": {
      return files.filter((file) => file !== target);
    }

    default: {
      return absurd(command);
    }
  }
};

const settle = Effect.repeat(Effect.yieldNow, { times: 60 });

const drive = (
  uploader: Uploader,
  s3: ReturnType<typeof fakeS3>,
  { added, command, request }: Step,
  id: string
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

    case "answer": {
      return request === undefined ? Effect.void : s3.answer(request);
    }

    case "fail": {
      return request === undefined
        ? Effect.void
        : s3.fail(request, command.failure);
    }

    case "retry": {
      return Effect.sync(() => {
        uploader.retry(id);
      });
    }

    case "cancel": {
      return Effect.sync(() => {
        uploader.cancel(id);
      });
    }

    case "remove": {
      return Effect.sync(() => {
        uploader.remove(id);
      });
    }

    default: {
      return absurd(command);
    }
  }
};

const checkStep = (
  label: string,
  uploader: Uploader,
  s3: ReturnType<typeof fakeS3>,
  files: readonly ModelFile[]
) => {
  const canResume = (key: string) =>
    files.some((file) => file.name === key && resumable.has(file.status));

  expect(
    uploader.getSnapshot().files.map((file) => ({
      attempts: file.status === "failed" ? file.attempts : null,
      code: file.status === "failed" ? file.error.code : null,
      name: file.name,
      status: file.status,
    })),
    label
  ).toStrictEqual(
    files.map((file) => ({
      attempts: file.status === "failed" ? file.tries : null,
      code: file.status === "failed" ? file.code : null,
      name: file.name,
      status: file.status,
    }))
  );
  expect(
    s3.pending.map(({ key }) => key).toSorted(),
    `${label}: one request in flight per uploading file outside its backoff`
  ).toStrictEqual(
    files
      .flatMap((file) =>
        file.status === "uploading" && !file.backoff ? [file.name] : []
      )
      .toSorted()
  );
  expect(
    [...s3.uploads.values()].flatMap((upload) =>
      upload.state === "open" && !canResume(upload.key) ? [upload.key] : []
    ),
    `${label}: only a file that can still resume keeps its upload open`
  ).toStrictEqual([]);
  expect(
    files.flatMap((file) =>
      file.status === "complete" && !s3.objects.has(file.name)
        ? [file.name]
        : []
    ),
    `${label}: S3 stores an object for every completed file`
  ).toStrictEqual([]);
  expect(s3.violations, label).toStrictEqual([]);
};

const namesFrom = (first: number, command: Command) =>
  command.kind === "add"
    ? Array.from({ length: command.count }, (_, index) => `f${first + index}`)
    : [];

const runSequence = (commands: readonly Command[]) =>
  Effect.gen(function* runCommands() {
    let destroyed = false;
    const uploader = handleOf().uploader({ concurrency, retry: { attempts } });

    const s3 = fakeS3(
      (key) =>
        !destroyed &&
        uploader
          .getSnapshot()
          .files.some((file) => file.name === key && resumable.has(file.status))
    );

    let files: readonly ModelFile[] = [];
    let named = 1;

    for (const command of commands) {
      const pick = "pick" in command ? command.pick : 0;
      const index = pick % Math.max(1, files.length);

      const step: Step = {
        added: namesFrom(named, command),
        command,
        request: s3.pending[pick % Math.max(1, s3.pending.length)],
        target: files[index],
      };

      named += step.added.length;

      yield* drive(
        uploader,
        s3,
        step,
        uploader.getSnapshot().files[index]?.id ?? ""
      );
      files = pump(nextFiles(files, step));
      yield* settle;
      checkStep(JSON.stringify(command), uploader, s3, files);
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
    expect(s3.violations, "destroy").toStrictEqual([]);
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

const examples: [readonly Command[]][] = [
  [[...started, { kind: "answer", pick: 0 }, { kind: "answer", pick: 0 }]],
  [
    [
      ...started,
      { failure: "busy", kind: "fail", pick: 0 },
      { kind: "elapse" },
      { kind: "answer", pick: 0 },
      { kind: "answer", pick: 0 },
    ],
  ],
  [
    [
      ...started,
      { failure: "denied", kind: "fail", pick: 0 },
      { kind: "retry", pick: 0 },
      { kind: "answer", pick: 0 },
      { kind: "answer", pick: 0 },
    ],
  ],
  [
    [
      ...started,
      { failure: "gone", kind: "fail", pick: 0 },
      { kind: "elapse" },
      { kind: "answer", pick: 0 },
      { kind: "answer", pick: 0 },
      { kind: "answer", pick: 0 },
      { kind: "answer", pick: 0 },
    ],
  ],
  [[...started, { kind: "cancel", pick: 0 }]],
  [
    [
      ...started,
      { failure: "busy", kind: "fail", pick: 0 },
      { kind: "cancel", pick: 0 },
    ],
  ],
  [
    [
      ...started,
      { failure: "denied", kind: "fail", pick: 0 },
      { kind: "remove", pick: 0 },
    ],
  ],
  [[...started, { kind: "reset" }]],
  [[...started, { failure: "denied", kind: "fail", pick: 0 }]],
];

describe("generated s3Upload multipart model", () => {
  it.live(
    "keeps every part S3 acknowledged, aborts every upload a dropped file leaves open, and matches the pure model",
    () =>
      Effect.gen(function* generated() {
        yield* fakeTime;

        yield* modelCheck(
          fc.array(command, { maxLength: 32, minLength: 1, size: "max" }),
          runSequence,
          { examples, numRuns: 1000 }
        );
      }),
    120_000
  );
});
