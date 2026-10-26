import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { absurd } from "effect/Function";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import { TestClock } from "effect/testing";
import * as fc from "fast-check";

import type { Json } from "#protocol";
import { authorizeRequest, decodeJson } from "#protocol";

import type { UploadFailure } from "../../src/client/failure.js";
import { networkFailure } from "../../src/client/failure.js";
import { defaultMessages } from "../../src/client/lifecycle.js";
import type { Meta, Snapshot } from "../../src/client/lifecycle.js";
import { openUploader } from "../../src/client/store.js";
import type { Reply, TransportPort } from "../../src/client/transport.js";
import { Transport } from "../../src/client/transport.js";
import type { Uploader } from "../../src/client/types.js";

type Kind = "ok" | "type" | "size";

type Command =
  | { readonly kind: "add"; readonly files: readonly Kind[] }
  | { readonly kind: "upload" }
  | {
      readonly kind: "cancel" | "retry" | "remove" | "network" | "succeed";
      readonly pick: number;
    }
  | {
      readonly kind: "server";
      readonly pick: number;
      readonly status: 503 | 415;
    };

type Status = Snapshot["files"][number]["status"];

interface ModelFile {
  readonly name: string;
  readonly status: Status;
  readonly tries: number;
  readonly code: string | null;
}

interface Model {
  readonly files: readonly ModelFile[];
  readonly rejections: readonly {
    readonly name: string;
    readonly reason: string;
  }[];
}

const concurrency = 2;

const attempts = 3;

const maxFiles = 4;

const endpoint = "http://localhost/api/upload";

const config = {
  gallery: {
    accept: [{ maxSize: 1000, pattern: "image/png" }],
    inputRequired: false,
    maxFiles,
  },
};

const png = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

const fileOf = (kind: Kind, name: string): File => {
  switch (kind) {
    case "type": {
      return new File([png], name, { type: "application/pdf" });
    }

    case "size": {
      return new File([new Uint8Array(1001)], name, { type: "image/png" });
    }

    case "ok": {
      return new File([png], name, { type: "image/png" });
    }

    default: {
      return absurd(kind);
    }
  }
};

const reply = (status: number, body: Json): Reply => ({
  etag: null,
  status,
  text: JSON.stringify(body),
});

interface Pending {
  readonly name: string;
  readonly done: Deferred.Deferred<Reply, UploadFailure>;
}

const grantsFor = (text: string) =>
  Result.match(decodeJson(authorizeRequest)(text), {
    onFailure: () => reply(400, {}),
    onSuccess: ({ files }) =>
      reply(200, {
        files: files.map(({ name }) => ({
          id: `server-${name}`,
          target: {
            kind: "handler",
            method: "PUT",
            url: `${endpoint}?route=gallery`,
          },
          token: `token-${name}`,
        })),
      }),
  });

const fakeServer = () => {
  const pending: Pending[] = [];

  const port: TransportPort = {
    put: ({ file }) =>
      Effect.gen(function* holdPut() {
        const done = yield* Deferred.make<Reply, UploadFailure>();
        const entry = { done, name: file.name };

        pending.push(entry);

        return yield* Deferred.await(done).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              pending.splice(pending.indexOf(entry), 1);
            })
          )
        );
      }),
    send: (request) =>
      request.method === "GET"
        ? Effect.succeed(reply(200, config))
        : Effect.promise(
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to Effect
            () => request.text()
          ).pipe(Effect.map(grantsFor)),
  };

  return { pending, port };
};

const settle = Effect.repeat(
  TestClock.adjust("5 seconds").pipe(
    Effect.andThen(Effect.repeat(Effect.yieldNow, { times: 20 }))
  ),
  { times: 3 }
);

const pump = (files: readonly ModelFile[]): readonly ModelFile[] => {
  let free =
    concurrency - files.filter((file) => file.status === "uploading").length;

  return files.map((file) => {
    if (file.status !== "queued" || free === 0) {
      return file;
    }

    free -= 1;

    return { ...file, status: "uploading", tries: 1 };
  });
};

const statusOf = (files: readonly ModelFile[]) => {
  if (
    files.some(
      (file) => file.status === "queued" || file.status === "uploading"
    )
  ) {
    return "busy";
  }

  return files.length === 0 || files.some((file) => file.status === "idle")
    ? "idle"
    : "done";
};

const change = (
  model: Model,
  name: string | undefined,
  to: (file: ModelFile) => ModelFile
): Model => ({
  ...model,
  files: pump(
    model.files.map((file) => (file.name === name ? to(file) : file))
  ),
});

const failed =
  (code: string) =>
  (file: ModelFile): ModelFile =>
    file.tries < attempts && code !== "invalid_type"
      ? { ...file, tries: file.tries + 1 }
      : { ...file, code, status: "failed" };

const added = (
  model: Model,
  files: readonly { readonly name: string; readonly kind: Kind }[]
): Model => {
  const passed = files.filter(({ kind }) => kind === "ok");
  const slots = Math.max(0, maxFiles - model.files.length);

  return {
    files: [
      ...model.files,
      ...passed.slice(0, slots).map(({ name }) => ({
        code: null,
        name,
        status: "idle" as const,
        tries: 0,
      })),
    ],
    rejections: [
      ...files.flatMap(({ kind, name }) =>
        kind === "ok" ? [] : [{ name, reason: kind }]
      ),
      ...passed.slice(slots).map(({ name }) => ({ name, reason: "count" })),
    ],
  };
};

const view = (snapshot: Snapshot) => ({
  files: snapshot.files.map((file) => ({
    attempts: file.status === "failed" ? file.attempts : null,
    code: file.status === "failed" ? file.error.code : null,
    name: file.name,
    status: file.status,
  })),
  refs: snapshot.refs.length,
  rejections: snapshot.rejections.map((rejection) => ({
    name: rejection.file.name,
    reason: rejection.reason,
  })),
  status: snapshot.status,
});

const expected = (model: Model) => ({
  files: model.files.map((file) => ({
    attempts: file.status === "failed" ? file.tries : null,
    code: file.status === "failed" ? file.code : null,
    name: file.name,
    status: file.status,
  })),
  refs: model.files.filter((file) => file.status === "complete").length,
  rejections: model.rejections,
  status: statusOf(model.files),
});

interface Step {
  readonly command: Command;
  readonly target: number;
  readonly added: readonly { readonly name: string; readonly kind: Kind }[];
  readonly put: Pending | undefined;
}

const nextModel = (model: Model, step: Step): Model => {
  const target = model.files[step.target];
  const name = step.put?.name;

  switch (step.command.kind) {
    case "add": {
      return added(model, step.added);
    }

    case "upload": {
      return change(model, undefined, (file) => file);
    }

    case "cancel": {
      return change(model, target?.name, (file) =>
        file.status === "queued" || file.status === "uploading"
          ? { ...file, status: "canceled" }
          : file
      );
    }

    case "remove": {
      return {
        ...model,
        files: pump(model.files.filter((file) => file !== target)),
      };
    }

    case "retry": {
      return change(model, target?.name, (file) =>
        file.status === "failed"
          ? { ...file, code: null, status: "queued", tries: 0 }
          : file
      );
    }

    case "network": {
      return change(model, name, failed("network"));
    }

    case "server": {
      return change(
        model,
        name,
        failed(step.command.status === 503 ? "server" : "invalid_type")
      );
    }

    case "succeed": {
      return change(model, name, (file) => ({ ...file, status: "complete" }));
    }

    default: {
      return absurd(step.command);
    }
  }
};

const queuedAll = (model: Model): Model => ({
  ...model,
  files: model.files.map((file) =>
    file.status === "idle" ? { ...file, status: "queued" } : file
  ),
});

const drive = (
  uploader: Uploader<Json, Meta, Json>,
  { added: files, command, put, target }: Step
): Effect.Effect<unknown> => {
  const id = uploader.getSnapshot().files[target]?.id ?? "";

  switch (command.kind) {
    case "add": {
      return Effect.sync(() => {
        uploader.add(files.map(({ kind, name }) => fileOf(kind, name)));
      });
    }

    case "upload": {
      return Effect.forkChild(
        Effect.promise(
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands upload()'s Promise to Effect
          () => uploader.upload()
        ).pipe(Effect.ignore)
      );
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

    case "retry": {
      return Effect.sync(() => {
        uploader.retry(id);
      });
    }

    case "network": {
      return put === undefined
        ? Effect.void
        : Deferred.fail(put.done, networkFailure);
    }

    case "server": {
      return put === undefined
        ? Effect.void
        : Deferred.succeed(
            put.done,
            reply(command.status, {
              code: command.status === 503 ? "server" : "invalid_type",
              message: `The server answered ${command.status}.`,
              retryable: command.status === 503,
            })
          );
    }

    case "succeed": {
      return put === undefined
        ? Effect.void
        : Deferred.succeed(
            put.done,
            reply(200, {
              id: `server-${put.name}`,
              key: `gallery/${put.name}`,
              ref: `ref.${put.name}`,
              result: { name: put.name },
              url: null,
            })
          );
    }

    default: {
      return absurd(command);
    }
  }
};

const runSequence = (commands: readonly Command[]) =>
  Effect.gen(function* sequence() {
    const server = fakeServer();

    const uploader = yield* openUploader({
      attempts,
      autoUpload: false,
      cache: Ref.makeUnsafe(Option.none()),
      concurrency,
      config: undefined,
      ids: Ref.makeUnsafe(0),
      input: undefined,
      messages: defaultMessages,
      metaOf: () => ({}),
      route: "gallery",
      transforms: [],
      url: endpoint,
    }).pipe(Effect.provideService(Transport, server.port));

    let model: Model = { files: [], rejections: [] };
    let named = 0;

    yield* settle;

    for (const command of commands) {
      const pick = "pick" in command ? command.pick : 0;
      const first = named;

      const step: Step = {
        added:
          command.kind === "add"
            ? command.files.map((kind, index) => ({
                kind,
                name: `f${first + index + 1}.png`,
              }))
            : [],
        command,
        put: server.pending[pick % Math.max(1, server.pending.length)],
        target: pick % Math.max(1, model.files.length),
      };

      named += step.added.length;

      yield* drive(uploader, step);
      model = nextModel(
        command.kind === "upload" ? queuedAll(model) : model,
        step
      );
      yield* settle;

      expect(
        view(uploader.getSnapshot()),
        JSON.stringify(command)
      ).toStrictEqual(expected(model));
      expect(
        server.pending.map(({ name }) => name).toSorted(),
        "one PUT in flight per uploading file"
      ).toStrictEqual(
        model.files
          .filter((file) => file.status === "uploading")
          .map((file) => file.name)
          .toSorted()
      );
    }

    uploader.destroy();
  });

const pick = fc.nat({ max: 7 });

const command: fc.Arbitrary<Command> = fc.oneof(
  {
    arbitrary: fc.record({
      files: fc.array(fc.constantFrom<Kind>("ok", "ok", "ok", "type", "size"), {
        maxLength: 3,
        minLength: 1,
      }),
      kind: fc.constant("add" as const),
    }),
    weight: 3,
  },
  { arbitrary: fc.constant({ kind: "upload" as const }), weight: 2 },
  {
    arbitrary: fc.record({
      kind: fc.constantFrom(
        "cancel" as const,
        "retry" as const,
        "remove" as const
      ),
      pick,
    }),
    weight: 3,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("network" as const), pick }),
    weight: 5,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("succeed" as const), pick }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("server" as const),
      pick,
      status: fc.constantFrom<503 | 415>(503, 415),
    }),
    weight: 2,
  }
);

const uploading: readonly Command[] = [
  { files: ["ok", "ok", "ok"], kind: "add" },
  { kind: "upload" },
];

const examples: (readonly [readonly Command[]])[] = [
  [
    [
      ...uploading,
      { kind: "network", pick: 0 },
      { kind: "network", pick: 0 },
      { kind: "network", pick: 0 },
      { kind: "retry", pick: 0 },
    ],
  ],
  [[...uploading, { kind: "server", pick: 1, status: 415 }]],
  [[...uploading, { kind: "server", pick: 0, status: 503 }]],
];

interface Job {
  readonly commands: readonly Command[];
  readonly settle: (failure: string | null) => void;
}

// oxlint-disable promise/avoid-new -- fast-check awaits each property run, and the queue worker settles the Promise from the test fiber
const enqueue =
  (jobs: Queue.Queue<Job>) =>
  // oxlint-disable-next-line typescript/promise-function-async -- fast-check awaits each property run, and the queue worker settles it from the test fiber
  (commands: readonly Command[]): Promise<void> =>
    // @effect-diagnostics-next-line newPromise:off -- fast-check awaits each property run, and the queue worker settles it from the test fiber under TestClock
    new Promise((resolve, reject) => {
      Queue.offerUnsafe(jobs, {
        commands,
        settle: (failure) => {
          if (failure === null) {
            resolve();
          } else {
            reject(new Error(failure));
          }
        },
      });
    });
// oxlint-enable promise/avoid-new

const property = (jobs: Queue.Queue<Job>) =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands fast-check's Promise to Effect
    () =>
      fc.assert(
        fc.asyncProperty(
          fc.array(command, { maxLength: 24, minLength: 1 }),
          enqueue(jobs)
        ),
        { examples, numRuns: 500 }
      )
  );

describe("generated uploader model", () => {
  it.effect(
    "matches the pure model after every add, upload, cancel, retry, remove and failure",
    () =>
      Effect.gen(function* generated() {
        const jobs = yield* Queue.unbounded<Job>();

        yield* Queue.take(jobs).pipe(
          Effect.flatMap((job) =>
            runSequence(job.commands).pipe(
              Effect.exit,
              Effect.flatMap((exit) =>
                Effect.sync(() => {
                  job.settle(
                    Exit.isSuccess(exit) ? null : Cause.pretty(exit.cause)
                  );
                })
              )
            )
          ),
          Effect.forever,
          Effect.forkScoped
        );

        yield* property(jobs);
      }),
    120_000
  );
});
