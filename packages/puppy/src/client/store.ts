import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { messageOf, retrying, UploadFailure } from "./failure.js";
import type {
  Added,
  Declared,
  Incoming,
  Snapshot,
  Started,
  State,
  Tracked,
  View,
} from "./lifecycle.js";
import {
  addedOf,
  admit,
  asFile,
  cancel,
  complete,
  dismissRejection,
  fail,
  initial,
  planned,
  prepared,
  previewed,
  previewsOf,
  progressed,
  pump,
  queue,
  queueable,
  refuseBatch,
  remove,
  reset,
  sameView,
  setMeta,
  snapshotOf,
  unqueue,
} from "./lifecycle.js";
import type { Strategy } from "./strategy.js";
import type {
  CompletedFile,
  Messages,
  PreviewOption,
  Transform,
  UploadResult,
  Uploader,
} from "./types.js";

export interface StoreOptions<Done, Meta, Input> {
  readonly strategy: Strategy<Done, Meta, Input>;
  readonly ids: Ref.Ref<number>;
  readonly messages: Messages;
  readonly input: () => Input;
  readonly autoUpload: boolean;
  readonly concurrency: number;
  readonly attempts: number;
  readonly transforms: readonly Transform[];
  readonly preview?: PreviewOption | undefined;
  readonly sourceAccept?: readonly string[] | undefined;
  readonly metaOf: (file: File) => Partial<Meta>;
  readonly onBeforeAdd?: ((file: File) => File | false) | undefined;
  readonly onBeforeUpload?:
    | ((batch: {
        readonly files: readonly View<Done, Meta>[];
        readonly input: Input;
        readonly signal: AbortSignal;
      }) => false | undefined | Promise<false | undefined>)
    | undefined;
  readonly onFileComplete?:
    | ((file: CompletedFile<Done, Meta>) => void)
    | undefined;
}

class HookFailure extends Data.TaggedError("HookFailure")<{
  readonly cause: unknown;
}> {}

interface Held<Done, Meta> {
  readonly state: State<Done, Meta>;
  readonly snapshot: Snapshot<Done, Meta>;
}

type Listener<Done, Meta> = (snapshot: Snapshot<Done, Meta>) => void;

interface Change<Done, Meta> {
  readonly before: State<Done, Meta>;
  readonly started: readonly Started<Done>[];
  readonly stopped: readonly string[];
  readonly dropped: readonly string[];
  readonly released: readonly Tracked<Done, Meta>[];
}

interface Previewing {
  readonly id: string;
  readonly file: File;
}

interface Sent<Done> {
  readonly outcome: Result.Result<Done, UploadFailure>;
  readonly tries: number;
}

const transformFailure = (file: File, cause: unknown) =>
  new UploadFailure({
    error: {
      code: "transform",
      message: `${file.name} could not be prepared for upload: ${messageOf(cause)}`,
      retryable: false,
    },
  });

const stoppedBy = <Done, Meta>(
  before: State<Done, Meta>,
  next: State<Done, Meta>
) => {
  const after = new Map(next.files.map(({ view }) => [view.id, view.status]));

  return before.files.flatMap(({ view }) =>
    (view.status === "preparing" || view.status === "uploading") &&
    after.get(view.id) !== view.status
      ? [view.id]
      : []
  );
};

const releasedBy = <Done, Meta>(
  before: State<Done, Meta>,
  next: State<Done, Meta>
) => {
  const after = new Map(next.files.map(({ view }) => [view.id, view.status]));

  return before.files.filter(
    ({ view }) =>
      view.status !== "complete" &&
      view.status !== "canceled" &&
      (after.get(view.id) ?? "canceled") === "canceled"
  );
};

const droppedBy = <Done, Meta>(
  before: State<Done, Meta>,
  next: State<Done, Meta>
) => {
  const kept = previewsOf(next);

  return [...previewsOf(before)].filter((url) => !kept.has(url));
};

const revoke = (urls: Iterable<string>) => {
  for (const url of urls) {
    URL.revokeObjectURL(url);
  }
};

const previewOf = (file: File, preview: Exclude<PreviewOption, false>) =>
  preview === true
    ? Effect.succeedSome<Blob>(file)
    : Effect.tryPromise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the lazy import's Promise to Effect
        () => import("./thumbnail.js")
      ).pipe(
        Effect.flatMap((thumbnails) =>
          thumbnails.thumbnail(file, preview.size)
        ),
        Effect.option
      );

const outcomeOf = <Done, Meta>(
  snapshot: Snapshot<Done, Meta>
): UploadResult<Done, Meta> => ({
  completed: snapshot.files.filter((view) => view.status === "complete"),
  error: snapshot.error,
  failed: snapshot.files.filter((view) => view.status === "failed"),
  rejections: snapshot.rejections,
});

export const openStore = Effect.fnUntraced(function* openStore<
  Done,
  Meta,
  Input,
>(options: StoreOptions<Done, Meta, Input>) {
  const { restrictions } = options.strategy;
  const listeners = new Set<Listener<Done, Meta>>();
  const loaded = new Map<string, number>();
  const start = initial<Done, Meta>();

  const declared: Declared = {
    accept: options.sourceAccept ?? restrictions.accept,
    maxFiles: restrictions.maxFiles,
  };

  const held = yield* SubscriptionRef.make<Held<Done, Meta>>({
    snapshot: snapshotOf(start, null, declared),
    state: start,
  });

  const retries = retrying(options.attempts);

  const current = () => SubscriptionRef.getUnsafe(held);

  const { release } = options.strategy;

  const releaseAfter = (
    stopping: Effect.Effect<unknown>,
    { file, view }: Tracked<Done, Meta>
  ) =>
    release === undefined
      ? Effect.void
      : Effect.forkDetach(
          stopping.pipe(
            Effect.andThen(() =>
              release({ file, id: view.id, meta: view.meta })
            )
          )
        );

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* closeStore() {
      const { state } = current();

      revoke(previewsOf(state));

      for (const tracked of releasedBy(state, start)) {
        yield* releaseAfter(Effect.void, tracked);
      }
    })
  );

  const jobs = yield* FiberMap.make<string>();
  const tasks = yield* FiberSet.make();
  const starts = yield* Queue.unbounded<Started<Done>>();
  const previews = yield* Queue.unbounded<Previewing>();

  let notified = current().snapshot;

  const readInput = Effect.sync(options.input);

  let notifying = false;

  const deliver = (
    listener: Listener<Done, Meta>,
    snapshot: Snapshot<Done, Meta>
  ) => {
    const delivered = Result.try(() => {
      listener(snapshot);
    });

    if (Result.isFailure(delivered)) {
      queueMicrotask(() => {
        throw delivered.failure;
      });
    }
  };

  const notify = Effect.sync(() => {
    if (notifying) {
      return;
    }

    notifying = true;

    while (current().snapshot !== notified) {
      const { snapshot } = current();

      notified = snapshot;

      for (const listener of listeners) {
        if (current().snapshot !== snapshot) {
          break;
        }

        deliver(listener, snapshot);
      }
    }

    notifying = false;
  });

  const commit = (
    transition: (state: State<Done, Meta>, now: number) => State<Done, Meta>,
    owner: string | null = null
  ): Effect.Effect<State<Done, Meta>> =>
    Effect.gen(function* commitTransition() {
      const now = yield* Clock.currentTimeMillis;

      const change = yield* SubscriptionRef.modify(
        held,
        (before): readonly [Change<Done, Meta>, Held<Done, Meta>] => {
          const changed = transition(before.state, now);

          if (changed === before.state) {
            return [
              {
                before: before.state,
                dropped: [],
                released: [],
                started: [],
                stopped: [],
              },
              before,
            ];
          }

          const [next, started] = pump(changed, options.concurrency, now);

          return [
            {
              before: before.state,
              dropped: droppedBy(before.state, next),
              released: releasedBy(before.state, next),
              started,
              stopped: stoppedBy(before.state, next).filter(
                (id) => id !== owner
              ),
            },
            {
              snapshot: sameView(next, before.state)
                ? before.snapshot
                : snapshotOf(next, before.snapshot, declared),
              state: next,
            },
          ];
        }
      );

      revoke(change.dropped);

      for (const tracked of change.released) {
        yield* releaseAfter(
          Option.match(FiberMap.getUnsafe(jobs, tracked.view.id), {
            onNone: () => Effect.void,
            onSome: Fiber.await,
          }),
          tracked
        );
      }

      for (const id of change.stopped) {
        yield* FiberSet.run(tasks, FiberMap.remove(jobs, id));
      }

      yield* Queue.offerAll(starts, change.started);
      yield* notify;

      return change.before;
    }).pipe(Effect.uninterruptible);

  const flushProgress = Effect.sleep("100 millis").pipe(
    Effect.andThen(commit((state, now) => progressed(state, loaded, now))),
    Effect.forever
  );

  const runPlan = ({ id, plan }: Started<Done>) =>
    Effect.gen(function* runFilePlan() {
      const attempts = yield* Ref.make(0);

      const outcome = yield* Ref.update(attempts, (count) => count + 1).pipe(
        Effect.andThen(
          plan.run((bytes) => {
            loaded.set(id, Math.max(loaded.get(id) ?? 0, bytes));
          })
        ),
        Effect.retry(retries),
        Effect.result
      );

      loaded.delete(id);

      const sent: Sent<Done> = {
        outcome,
        tries: yield* Ref.get(attempts),
      };

      return sent;
    });

  const settle = (id: string, { outcome, tries }: Sent<Done>) =>
    Result.match(outcome, {
      onFailure: ({ error }) =>
        commit((state) => fail(state, id, error, tries), id),
      onSuccess: (done) =>
        commit((state) => complete(state, id, done), id).pipe(
          Effect.andThen(
            Effect.sync(() => {
              const view = current().snapshot.files.find(
                (candidate) => candidate.id === id
              );

              if (view?.status === "complete") {
                options.onFileComplete?.(view);
              }
            })
          )
        ),
    });

  const send = (started: Started<Done>) =>
    Effect.suspend(() =>
      current().state.files.some(
        ({ plan, view }) =>
          view.id === started.id &&
          view.status === "uploading" &&
          plan === started.plan
      )
        ? runPlan(started).pipe(
            Effect.raceFirst(flushProgress),
            Effect.flatMap((sent) => settle(started.id, sent))
          )
        : Effect.void
    );

  yield* FiberSet.run(
    tasks,
    Queue.take(starts).pipe(
      Effect.flatMap((started) =>
        FiberMap.run(jobs, started.id, send(started))
      ),
      Effect.forever
    )
  );

  const transformed = (source: File) =>
    Effect.gen(function* runTransforms() {
      let file = source;

      for (const transform of options.transforms) {
        const input = file;

        const output = yield* Effect.tryPromise({
          catch: (cause) => transformFailure(source, cause),
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and a transform may return a File, a Blob or a Promise of either
          try: (signal) => Promise.resolve(transform(input, { signal })),
        });

        file = asFile(input, output);
      }

      return file;
    });

  const prepare = (id: string, source: File) =>
    transformed(source).pipe(
      Effect.matchEffect({
        onFailure: ({ error }) =>
          commit((state) => fail(state, id, error, 0), id),
        onSuccess: (file) =>
          commit(
            (state) =>
              prepared(state, restrictions, options.messages, id, file),
            id
          ),
      })
    );

  const showPreview = (
    { file, id }: Previewing,
    preview: Exclude<PreviewOption, false>
  ) =>
    Effect.gen(function* showFilePreview() {
      if (!current().state.files.some(({ view }) => view.id === id)) {
        return;
      }

      const source = yield* previewOf(file, preview);

      if (Option.isSome(source)) {
        yield* Effect.sync(() => URL.createObjectURL(source.value)).pipe(
          Effect.flatMap((url) =>
            commit((state) => previewed(state, id, url)).pipe(
              Effect.flatMap((before) =>
                Effect.sync(() => {
                  revoke(previewed(before, id, url) === before ? [url] : []);
                })
              )
            )
          ),
          Effect.uninterruptible
        );
      }
    });

  const preview = options.preview ?? false;

  if (preview !== false) {
    yield* FiberSet.run(
      tasks,
      Queue.take(previews).pipe(
        Effect.flatMap((previewing) => showPreview(previewing, preview)),
        Effect.forever
      )
    );
  }

  const approved = (ids: ReadonlySet<string>, input: Input) => {
    const hook = options.onBeforeUpload;

    if (hook === undefined) {
      return Effect.succeed(true);
    }

    const files = current().snapshot.files.filter(
      (view) => ids.has(view.id) && view.status === "queued"
    );

    return Effect.tryPromise({
      catch: (cause) => new HookFailure({ cause }),
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and onBeforeUpload may answer with a value or a Promise
      try: (signal) => Promise.resolve(hook({ files, input, signal })),
    }).pipe(
      Effect.map((verdict) => verdict !== false),
      Effect.catchTag("HookFailure", ({ cause }) =>
        Effect.sync(() => {
          queueMicrotask(() => {
            throw cause;
          });

          return false;
        })
      )
    );
  };

  const batch = (ids: ReadonlySet<string>) =>
    Effect.gen(function* authorizeBatch() {
      if (
        !current().state.files.some(
          ({ view }) => ids.has(view.id) && view.status === "queued"
        )
      ) {
        return;
      }

      const input = yield* readInput;

      if (!(yield* approved(ids, input))) {
        yield* commit((state) => unqueue(state, ids));
      }

      const sending = current().state.files.flatMap(({ file, plan, view }) =>
        ids.has(view.id) && view.status === "queued" && plan === null
          ? [
              {
                file,
                id: view.id,
                meta: view.meta,
              },
            ]
          : []
      );

      if (sending.length > 0) {
        const plans = yield* options.strategy.prepare({
          files: sending,
          input,
        });

        yield* commit((state) => planned(state, plans));
      }
    }).pipe(
      Effect.catchTag("UploadFailure", ({ error }) =>
        commit((state) => refuseBatch(state, ids, error))
      )
    );

  const waitFor = (ready: (now: Held<Done, Meta>) => boolean) =>
    SubscriptionRef.changes(held).pipe(
      Stream.filter(ready),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
      Effect.orDie
    );

  const emptied = (ids: ReadonlySet<string>) =>
    waitFor(
      ({ snapshot: { files } }) =>
        !files.some(
          (view) =>
            ids.has(view.id) &&
            (view.status === "queued" || view.status === "idle")
        )
    );

  const startBatch = (ids: ReadonlySet<string>) =>
    commit((state) => queue(state, ids)).pipe(
      Effect.flatMap((before) => {
        const moved = new Set(
          before.files.flatMap(({ view }) =>
            ids.has(view.id) && queueable(view) ? [view.id] : []
          )
        );

        return FiberSet.run(
          tasks,
          moved.size === 0
            ? Effect.void
            : batch(moved).pipe(Effect.raceFirst(emptied(moved)), Effect.asVoid)
        );
      })
    );

  const admitFiles = (files: readonly Added[]) =>
    Effect.gen(function* admitIncoming() {
      const picked = yield* Effect.sync(() =>
        files.flatMap(({ file, relativePath }) => {
          const kept = options.onBeforeAdd?.(file) ?? file;

          return kept === false
            ? []
            : [{ file: kept, meta: options.metaOf(kept), relativePath }];
        })
      );

      const first = yield* Ref.getAndUpdate(
        options.ids,
        (id) => id + picked.length
      );

      const incoming = picked.map(
        ({ file, meta, relativePath }, index): Incoming<Meta> => ({
          file,
          id: `file-${first + index}`,
          meta,
          relativePath,
        })
      );

      yield* commit((state) =>
        admit(
          state,
          restrictions,
          options.messages,
          incoming,
          options.transforms.length === 0
        )
      );

      return new Set(incoming.map(({ id }) => id));
    });

  const follow = (added: ReadonlySet<string>) =>
    Effect.gen(function* followAdded() {
      if (preview !== false) {
        yield* Queue.offerAll(
          previews,
          current().state.files.flatMap(({ file, view }) =>
            added.has(view.id) && file.type.startsWith("image/")
              ? [{ file, id: view.id }]
              : []
          )
        );
      }

      for (const id of added) {
        const target = current().state.files.find(
          ({ view }) => view.id === id && view.status === "preparing"
        );

        if (target !== undefined) {
          yield* FiberMap.run(jobs, id, prepare(id, target.file)).pipe(
            Effect.flatMap(Fiber.await)
          );
        }
      }

      if (options.autoUpload) {
        yield* startBatch(added);
      }
    });

  const upload = Effect.gen(function* uploadAll() {
    yield* waitFor(
      ({ state }) =>
        !state.files.some(({ view }) => view.status === "preparing")
    );

    const idle = new Set(
      current().snapshot.files.flatMap((view) =>
        view.status === "idle" ? [view.id] : []
      )
    );

    if (idle.size > 0) {
      yield* Fiber.join(yield* startBatch(idle));
    }

    const { snapshot } = yield* waitFor(
      (now) => now.snapshot.status !== "busy"
    );

    return outcomeOf(snapshot);
  });

  const retry = (id: string | undefined) =>
    startBatch(
      new Set(
        current().snapshot.files.flatMap((view) =>
          view.status === "failed" &&
          (id === undefined ? view.error.retryable : view.id === id)
            ? [view.id]
            : []
        )
      )
    );

  return {
    add: (files: readonly Added[]) =>
      admitFiles(files).pipe(Effect.flatMap(follow)),
    admit: admitFiles,
    command: (transition: (state: State<Done, Meta>) => State<Done, Meta>) =>
      commit(transition),
    follow,
    listeners,
    retry,
    snapshot: () => current().snapshot,
    upload,
  };
});

export const openUploader = Effect.fnUntraced(function* openUploader<
  Done,
  Meta,
  Input,
>(options: StoreOptions<Done, Meta, Input>) {
  const scope = yield* Scope.make();
  const store = yield* openStore(options).pipe(Scope.provide(scope));
  const commands = yield* FiberSet.make().pipe(Scope.provide(scope));
  const services = yield* Effect.context();
  let destroyed = false;

  const run = (effect: Effect.Effect<unknown>) => {
    if (!destroyed) {
      Effect.runForkWith(services)(FiberSet.run(commands, effect));
    }
  };

  const command = (
    transition: (state: State<Done, Meta>) => State<Done, Meta>
  ) => {
    run(store.command(transition));
  };

  const uploader: Uploader<Done, Meta> = {
    add: (files) => {
      if (!destroyed) {
        run(
          store.follow(
            Effect.runSyncWith(services)(
              store.admit(Array.from(files, addedOf))
            )
          )
        );
      }
    },
    cancel: (id) => {
      command((state) =>
        cancel(state, id === undefined ? null : new Set([id]))
      );
    },
    destroy: () => {
      if (destroyed) {
        return;
      }

      destroyed = true;
      store.listeners.clear();
      Effect.runForkWith(services)(Scope.close(scope, Exit.void));
    },
    dismissRejection: (id) => {
      command((state) => dismissRejection(state, id));
    },
    getSnapshot: store.snapshot,
    remove: (id) => {
      command((state) => remove(state, id));
    },
    reset: () => {
      command(reset);
    },
    retry: (id) => {
      run(store.retry(id));
    },
    setMeta: (id, meta) => {
      command((state) => setMeta(state, id, meta));
    },
    subscribe: (listener) => {
      store.listeners.add(listener);

      return () => {
        store.listeners.delete(listener);
      };
    },
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and upload only hands Effect.runPromiseWith's Promise to the caller
    upload: () =>
      Effect.runPromiseWith(services)(
        FiberSet.run(commands, store.upload).pipe(
          Effect.flatMap(Fiber.join),
          Effect.catchCause((cause) =>
            destroyed ? Effect.never : Effect.failCause(cause)
          )
        )
      ),
  };

  return uploader;
});
