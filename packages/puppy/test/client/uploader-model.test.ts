import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { absurd } from "effect/Function";
import * as Queue from "effect/Queue";
import * as fc from "fast-check";
import { httpUpload } from "puppy/client";
import type { Transform } from "puppy/client";

import type { Sent } from "./fixtures.js";
import { advance, endpoint, fakeTime, png, receiver } from "./fixtures.js";

type Kind = "ok" | "type" | "size";

type Via = "direct" | "listener";

type Command =
  | { readonly kind: "add"; readonly files: readonly Kind[] }
  | {
      readonly kind: "upload" | "reset" | "cancelAll" | "dismissAll";
      readonly via: Via;
    }
  | { readonly kind: "elapse" }
  | {
      readonly kind: "cancel" | "retry" | "remove" | "dismiss";
      readonly pick: number;
      readonly via: Via;
    }
  | {
      readonly kind: "transformed" | "network" | "succeed";
      readonly pick: number;
    }
  | {
      readonly kind: "server";
      readonly pick: number;
      readonly status: 503 | 415;
    };

interface Sequence {
  readonly transform: boolean;
  readonly commands: readonly Command[];
}

interface Touch {
  readonly touch?: number;
}

const concurrency = 2;

const attempts = 3;

const maxFiles = 4;

const handleOf = () =>
  httpUpload<unknown, Touch>({
    accept: ["image/png"],
    maxFiles,
    maxSize: 1000,
    url: endpoint,
  });

type Uploader = ReturnType<ReturnType<typeof handleOf>["uploader"]>;

type Snapshot = ReturnType<Uploader["getSnapshot"]>;

type Status = Snapshot["files"][number]["status"];

interface Added {
  readonly name: string;
  readonly kind: Kind;
}

interface ModelFile {
  readonly name: string;
  readonly kind: Kind;
  readonly status: Status;
  readonly tries: number;
  readonly code: string | null;
  readonly backoff: boolean;
}

interface Model {
  readonly files: readonly ModelFile[];
  readonly rejections: readonly {
    readonly name: string;
    readonly reason: string;
  }[];
  readonly groups: readonly (readonly string[])[];
  readonly waiting: boolean;
}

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

interface Preparing {
  readonly name: string;
  readonly release: () => void;
}

const without = <A>(list: A[], entry: A) => {
  const index = list.indexOf(entry);

  if (index !== -1) {
    list.splice(index, 1);
  }
};

// oxlint-disable promise/avoid-new -- a transform held until the model releases it, or until the store aborts it, needs a Promise settled from outside
const heldTransform =
  (preparing: Preparing[]): Transform =>
  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the transform contract returns a Promise
  (file, { signal }) =>
    // @effect-diagnostics-next-line newPromise:off -- the model releases the transform by hand, and the store's signal rejects it
    new Promise<File>((resolve, reject) => {
      const entry: Preparing = {
        name: file.name,
        release: () => {
          without(preparing, entry);
          resolve(file);
        },
      };

      preparing.push(entry);
      signal.addEventListener(
        "abort",
        () => {
          without(preparing, entry);
          reject(new Error("The store aborted the transform"));
        },
        { once: true }
      );
    });
// oxlint-enable promise/avoid-new

const settle = Effect.repeat(Effect.yieldNow, { times: 60 });

const active: ReadonlySet<Status> = new Set([
  "preparing",
  "queued",
  "uploading",
]);

const statusOf = (files: readonly ModelFile[]) => {
  if (files.some((file) => active.has(file.status))) {
    return "busy";
  }

  return files.length === 0 || files.some((file) => file.status === "idle")
    ? "idle"
    : "complete";
};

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

const startBatch = (model: Model, names: ReadonlySet<string>): Model => ({
  ...model,
  files: model.files.map((file) =>
    names.has(file.name)
      ? { ...file, code: null, status: "queued", tries: 0 }
      : file
  ),
});

const namesWith = (model: Model, status: Status) =>
  new Set(
    model.files.flatMap((file) => (file.status === status ? [file.name] : []))
  );

const finish = (model: Model): Model => {
  const started =
    model.waiting && !model.files.some((file) => file.status === "preparing")
      ? { ...startBatch(model, namesWith(model, "idle")), waiting: false }
      : model;

  return { ...started, files: pump(started.files) };
};

const change = (
  model: Model,
  name: string | undefined,
  to: (file: ModelFile) => ModelFile
): Model => ({
  ...model,
  files: model.files.map((file) => (file.name === name ? to(file) : file)),
});

const failed =
  (code: string) =>
  (file: ModelFile): ModelFile =>
    file.tries < attempts && code !== "invalid_type"
      ? { ...file, backoff: true, tries: file.tries + 1 }
      : { ...file, code, status: "failed" };

const added = (
  model: Model,
  files: readonly Added[],
  transform: boolean
): Model => {
  const passed = transform ? files : files.filter(({ kind }) => kind === "ok");
  const accepted = passed.slice(0, Math.max(0, maxFiles - model.files.length));

  return {
    ...model,
    files: [
      ...model.files,
      ...accepted.map(({ kind, name }) => ({
        backoff: false,
        code: null,
        kind,
        name,
        status: transform ? ("preparing" as const) : ("idle" as const),
        tries: 0,
      })),
    ],
    groups: transform
      ? [...model.groups, accepted.map(({ name }) => name)]
      : model.groups,
    rejections: [
      ...(transform
        ? []
        : files.flatMap(({ kind, name }) =>
            kind === "ok" ? [] : [{ name, reason: kind }]
          )),
      ...passed
        .slice(accepted.length)
        .map(({ name }) => ({ name, reason: "count" })),
    ],
  };
};

const transformed = (model: Model, preparing: Preparing | undefined): Model => {
  const target = model.files.find(
    (file) => file.name === preparing?.name && file.status === "preparing"
  );

  if (target === undefined) {
    return model;
  }

  return target.kind === "ok"
    ? change(model, target.name, (file) => ({ ...file, status: "idle" }))
    : {
        ...model,
        files: model.files.filter((file) => file !== target),
        rejections: [
          ...model.rejections,
          { name: target.name, reason: target.kind },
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
  rejections: model.rejections,
  status: statusOf(model.files),
});

const transforming = (model: Model) =>
  model.groups
    .flatMap((group) => {
      const first = group.find((name) =>
        model.files.some(
          (file) => file.name === name && file.status === "preparing"
        )
      );

      return first === undefined ? [] : [first];
    })
    .toSorted();

interface Step {
  readonly command: Command;
  readonly target: number;
  readonly added: readonly Added[];
  readonly request: Sent | undefined;
  readonly preparing: Preparing | undefined;
}

const uploaded = (model: Model): Model =>
  model.files.some((file) => file.status === "preparing")
    ? { ...model, waiting: true }
    : startBatch(model, namesWith(model, "idle"));

const stopped = (file: ModelFile): ModelFile =>
  active.has(file.status) ? { ...file, status: "canceled" } : file;

const retried = (model: Model, target: ModelFile | undefined): Model =>
  target?.status === "failed"
    ? startBatch(model, new Set([target.name]))
    : model;

const nextModel = (
  model: Model,
  step: Step,
  { transform }: Sequence
): Model => {
  const target = model.files[step.target];
  const sending = step.request?.name;

  switch (step.command.kind) {
    case "add": {
      return added(model, step.added, transform);
    }

    case "upload": {
      return uploaded(model);
    }

    case "reset": {
      return { ...model, files: [], rejections: [] };
    }

    case "cancel": {
      return change(model, target?.name, stopped);
    }

    case "cancelAll": {
      return { ...model, files: model.files.map(stopped) };
    }

    case "elapse": {
      return {
        ...model,
        files: model.files.map((file) => ({ ...file, backoff: false })),
      };
    }

    case "remove": {
      return {
        ...model,
        files: model.files.filter((file) => file !== target),
      };
    }

    case "retry": {
      return retried(model, target);
    }

    case "dismiss": {
      const dismissed =
        step.command.pick % Math.max(1, model.rejections.length);

      return {
        ...model,
        rejections: model.rejections.filter((_, index) => index !== dismissed),
      };
    }

    case "dismissAll": {
      return { ...model, rejections: [] };
    }

    case "transformed": {
      return transformed(model, step.preparing);
    }

    case "network": {
      return change(model, sending, failed("network"));
    }

    case "server": {
      return change(
        model,
        sending,
        failed(step.command.status === 503 ? "server" : "invalid_type")
      );
    }

    case "succeed": {
      return change(model, sending, (file) => ({
        ...file,
        status: "complete",
      }));
    }

    default: {
      return absurd(step.command);
    }
  }
};

interface Harness {
  readonly uploader: Uploader;
  readonly perform: (via: Via, action: () => void) => Effect.Effect<void>;
  readonly upload: () => void;
}

const drive = (
  { perform, upload, uploader }: Harness,
  step: Step
): Effect.Effect<unknown> => {
  const { added: files, command, request, target } = step;
  const id = uploader.getSnapshot().files[target]?.id ?? "";

  switch (command.kind) {
    case "add": {
      return Effect.sync(() => {
        uploader.add(files.map(({ kind, name }) => fileOf(kind, name)));
      });
    }

    case "upload": {
      return perform(command.via, upload);
    }

    case "reset": {
      return perform(command.via, () => {
        uploader.reset();
      });
    }

    case "cancel": {
      return perform(command.via, () => {
        uploader.cancel(id);
      });
    }

    case "cancelAll": {
      return perform(command.via, () => {
        uploader.cancel();
      });
    }

    case "remove": {
      return perform(command.via, () => {
        uploader.remove(id);
      });
    }

    case "retry": {
      return perform(command.via, () => {
        uploader.retry(id);
      });
    }

    case "dismiss": {
      return perform(command.via, () => {
        const { rejections } = uploader.getSnapshot();

        uploader.dismissRejection(
          rejections[command.pick % Math.max(1, rejections.length)]?.id ?? ""
        );
      });
    }

    case "dismissAll": {
      return perform(command.via, () => {
        uploader.dismissRejection();
      });
    }

    case "elapse": {
      return advance(5000).pipe(Effect.andThen(settle));
    }

    case "transformed": {
      return Effect.sync(() => {
        step.preparing?.release();
      });
    }

    case "network": {
      return Effect.sync(() => {
        request?.drop();
      });
    }

    case "succeed": {
      return Effect.sync(() => {
        request?.respond(200, { name: request.name });
      });
    }

    case "server": {
      return Effect.sync(() => {
        request?.respond(command.status, {
          message: `The endpoint answered ${command.status}.`,
        });
      });
    }

    default: {
      return absurd(command);
    }
  }
};

const picked = <A>(list: readonly A[], pick: number) =>
  list[pick % Math.max(1, list.length)];

const runSequence = (sequence: Sequence) =>
  Effect.gen(function* runCommands() {
    const { commands, transform } = sequence;
    const backend = receiver(() => "hold");
    const preparing: Preparing[] = [];

    const uploader = handleOf().uploader({
      concurrency,
      retry: { attempts },
      transform: transform ? [heldTransform(preparing)] : [],
    });

    let armed: (() => void) | null = null;
    let touches = 0;
    let unsettled = 0;
    const uploads: ReturnType<typeof uploader.upload>[] = [];

    const watch = (upload: ReturnType<typeof uploader.upload>) =>
      Effect.forkChild(
        Effect.tryPromise(
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands upload()'s Promise to Effect
          () => upload
        ).pipe(
          Effect.ignore,
          Effect.ensuring(
            Effect.sync(() => {
              unsettled -= 1;
            })
          )
        )
      );

    uploader.subscribe(() => {
      const action = armed;

      armed = null;
      action?.();
    });

    let seen = uploader.getSnapshot();

    uploader.subscribe((snapshot) => {
      seen = snapshot;
    });

    const harness: Harness = {
      perform: (via, action) =>
        Effect.gen(function* performCommand() {
          const id = uploader.getSnapshot().files[0]?.id;

          if (via === "listener" && id !== undefined) {
            armed = action;
            touches += 1;
            uploader.setMeta(id, { touch: touches });
          } else {
            action();
          }

          if (armed !== null) {
            armed = null;
            action();
          }

          for (const upload of uploads.splice(0)) {
            yield* watch(upload);
          }
        }),
      upload: () => {
        unsettled += 1;
        uploads.push(uploader.upload());
      },
      uploader,
    };

    let model: Model = {
      files: [],
      groups: [],
      rejections: [],
      waiting: false,
    };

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
        preparing: picked(preparing, pick),
        request: picked(backend.open(), pick),
        target: pick % Math.max(1, model.files.length),
      };

      named += step.added.length;

      yield* drive(harness, step);
      model = finish(nextModel(model, step, sequence));
      yield* settle;

      const label = JSON.stringify(command);

      expect(view(uploader.getSnapshot()), label).toStrictEqual(
        expected(model)
      );
      expect(
        backend
          .open()
          .map(({ name }) => name)
          .toSorted(),
        `${label}: one request in flight per uploading file outside its backoff`
      ).toStrictEqual(
        model.files
          .filter((file) => file.status === "uploading" && !file.backoff)
          .map((file) => file.name)
          .toSorted()
      );
      expect(
        preparing.map(({ name }) => name).toSorted(),
        `${label}: one transform running per add with a file still preparing`
      ).toStrictEqual(transforming(model));
      expect(
        seen,
        `${label}: every listener saw the latest snapshot last`
      ).toBe(uploader.getSnapshot());
      expect(
        statusOf(model.files) === "busy" || model.waiting ? 0 : unsettled,
        `${label}: upload() settles once nothing is busy`
      ).toBe(0);
    }

    uploader.destroy();
  });

const pick = fc.nat({ max: 7 });

const via = fc.constantFrom<Via>("direct", "listener");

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
  {
    arbitrary: fc.record({ kind: fc.constant("upload" as const), via }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constantFrom(
        "reset" as const,
        "cancelAll" as const,
        "dismissAll" as const
      ),
      via,
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("elapse" as const) }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constantFrom(
        "cancel" as const,
        "retry" as const,
        "remove" as const,
        "dismiss" as const
      ),
      pick,
      via,
    }),
    weight: 4,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("transformed" as const), pick }),
    weight: 3,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("network" as const), pick }),
    weight: 4,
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
  { kind: "upload", via: "direct" },
];

const examples: (readonly [Sequence])[] = [
  [
    {
      commands: [
        { files: ["ok", "type", "size"], kind: "add" },
        { files: ["type", "size"], kind: "add" },
        { kind: "dismiss", pick: 0, via: "direct" },
        { files: ["size", "type", "size"], kind: "add" },
        { kind: "dismiss", pick: 1, via: "listener" },
        { kind: "dismissAll", via: "listener" },
      ],
      transform: false,
    },
  ],
  [
    {
      commands: [
        ...uploading,
        { kind: "network", pick: 0 },
        { kind: "elapse" },
        { kind: "network", pick: 0 },
        { kind: "elapse" },
        { kind: "network", pick: 0 },
        { kind: "retry", pick: 0, via: "direct" },
      ],
      transform: false,
    },
  ],
  [
    {
      commands: [...uploading, { kind: "server", pick: 1, status: 415 }],
      transform: false,
    },
  ],
  [
    {
      commands: [...uploading, { kind: "server", pick: 0, status: 503 }],
      transform: false,
    },
  ],
  [
    {
      commands: [
        { files: ["ok"], kind: "add" },
        { kind: "upload", via: "direct" },
        { kind: "cancel", pick: 0, via: "direct" },
      ],
      transform: false,
    },
  ],
  [
    {
      commands: [
        { files: ["ok", "ok"], kind: "add" },
        { kind: "cancel", pick: 1, via: "direct" },
        { kind: "transformed", pick: 0 },
      ],
      transform: true,
    },
  ],
  [
    {
      commands: [...uploading, { kind: "cancel", pick: 0, via: "listener" }],
      transform: false,
    },
  ],
  ...(
    [
      { kind: "cancel", pick: 0, via: "direct" },
      { kind: "remove", pick: 0, via: "listener" },
      { kind: "reset", via: "direct" },
      { kind: "cancelAll", via: "listener" },
    ] as const
  ).map((clear): readonly [Sequence] => [
    {
      commands: [
        ...uploading,
        { kind: "server", pick: 0, status: 503 },
        clear,
        { kind: "elapse" },
      ],
      transform: false,
    },
  ]),
  [
    {
      commands: [
        { files: ["ok", "size"], kind: "add" },
        { kind: "upload", via: "direct" },
        { kind: "server", pick: 0, status: 415 },
        { kind: "retry", pick: 0, via: "direct" },
        { kind: "succeed", pick: 0 },
      ],
      transform: false,
    },
  ],
  [
    {
      commands: [
        { files: ["ok", "ok"], kind: "add" },
        { kind: "upload", via: "listener" },
        { kind: "transformed", pick: 1 },
        { files: ["ok"], kind: "add" },
        { kind: "transformed", pick: 0 },
        { kind: "transformed", pick: 0 },
        { kind: "succeed", pick: 1 },
      ],
      transform: true,
    },
  ],
];

interface Job {
  readonly sequence: Sequence;
  readonly settle: (failure: string | null) => void;
}

// oxlint-disable promise/avoid-new -- fast-check awaits each property run, and the queue worker settles the Promise from the test fiber
const enqueue =
  (jobs: Queue.Queue<Job>) =>
  // oxlint-disable-next-line typescript/promise-function-async -- fast-check awaits each property run, and the queue worker settles it from the test fiber
  (sequence: Sequence): Promise<void> =>
    // @effect-diagnostics-next-line newPromise:off -- fast-check awaits each property run, and the queue worker settles it from the test fiber
    new Promise((resolve, reject) => {
      Queue.offerUnsafe(jobs, {
        sequence,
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
          fc.record({
            commands: fc.array(command, {
              maxLength: 24,
              minLength: 1,
              size: "max",
            }),
            transform: fc.boolean(),
          }),
          enqueue(jobs)
        ),
        { examples, numRuns: 4000 }
      )
  );

describe("generated uploader model", () => {
  it.live(
    "matches the pure model when commands land at quiet points, while a transform runs, while a request waits out its backoff, and from inside a listener",
    () =>
      Effect.gen(function* generated() {
        yield* fakeTime;

        const jobs = yield* Queue.unbounded<Job>();

        yield* Queue.take(jobs).pipe(
          Effect.flatMap((job) =>
            runSequence(job.sequence).pipe(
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
