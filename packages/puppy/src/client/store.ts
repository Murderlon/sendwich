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
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { messageOf, retrying, UploadFailure } from "./failure.js";
import type {
  Added,
  Incoming,
  Snapshot,
  Started,
  State,
  View,
} from "./lifecycle.js";
import {
  addedOf,
  admit,
  asFile,
  cancel,
  complete,
  configured,
  dismissRejection,
  fail,
  failAdd,
  failBatch,
  forget,
  initial,
  pend,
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
import type { Completion, Policy, Strategy } from "./strategy.js";
import type {
  CompletedFile,
  Messages,
  PreviewOption,
  Transform,
  UploadProof,
  UploadResult,
  Uploader,
} from "./types.js";

export type Outcome<Done, Meta, Proof extends UploadProof> = UploadResult<
  Done,
  Meta,
  Proof
>;

export interface StoreOptions<Done, Meta, Input, Proof extends UploadProof> {
  readonly strategy: Strategy<Done, Meta, Input, Proof>;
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
        readonly files: readonly View<Done, Meta, Proof>[];
        readonly input: Input;
        readonly signal: AbortSignal;
      }) => false | undefined | Promise<false | undefined>)
    | undefined;
  readonly onFileComplete?:
    | ((file: CompletedFile<Done, Meta, Proof>) => void)
    | undefined;
}

class HookFailure extends Data.TaggedError("HookFailure")<{
  readonly cause: unknown;
}> {}

interface Held<Done, Meta, Proof extends UploadProof> {
  readonly state: State<Done, Meta, Proof>;
  readonly snapshot: Snapshot<Done, Meta, Proof>;
}

type Listener<Done, Meta, Proof extends UploadProof> = (
  snapshot: Snapshot<Done, Meta, Proof>
) => void;

interface Change<Done, Meta, Proof extends UploadProof> {
  readonly before: State<Done, Meta, Proof>;
  readonly started: readonly Started<Done, Proof>[];
  readonly stopped: readonly string[];
  readonly dropped: readonly string[];
}

interface Previewing {
  readonly id: string;
  readonly file: File;
}

interface Sent<Done, Proof extends UploadProof> {
  readonly outcome: Result.Result<
    Completion<Done, Proof>,
    UploadFailure<Proof>
  >;
  readonly tries: number;
}

const transformFailure = <Proof extends UploadProof>(
  file: File,
  cause: unknown
) =>
  new UploadFailure<Proof>({
    error: {
      code: "transform",
      message: `${file.name} could not be prepared for upload: ${messageOf(cause)}`,
      retryable: false,
    },
  });

const stoppedBy = <Done, Meta, Proof extends UploadProof>(
  before: State<Done, Meta, Proof>,
  next: State<Done, Meta, Proof>
) => {
  const after = new Map(next.files.map(({ view }) => [view.id, view.status]));

  return [
    ...before.files.flatMap(({ view }) =>
      (view.status === "preparing" || view.status === "uploading") &&
      after.get(view.id) !== view.status
        ? [view.id]
        : []
    ),
    ...before.admitting.filter((token) => !next.admitting.includes(token)),
  ];
};

const droppedBy = <Done, Meta, Proof extends UploadProof>(
  before: State<Done, Meta, Proof>,
  next: State<Done, Meta, Proof>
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

const outcomeOf = <Done, Meta, Proof extends UploadProof>(
  snapshot: Snapshot<Done, Meta, Proof>
): Outcome<Done, Meta, Proof> => ({
  completed: snapshot.files.filter((view) => view.status === "complete"),
  error: snapshot.error,
  failed: snapshot.files.filter((view) => view.status === "failed"),
  rejections: snapshot.rejections,
});

export const openStore = Effect.fnUntraced(function* openStore<
  Done,
  Meta,
  Input,
  Proof extends UploadProof,
>(options: StoreOptions<Done, Meta, Input, Proof>) {
  const { strategy } = options;
  const sourceAccept = options.sourceAccept ?? null;
  const listeners = new Set<Listener<Done, Meta, Proof>>();
  const loaded = new Map<string, number>();
  const adds = yield* Ref.make(0);
  const policyLock = yield* Semaphore.make(1);
  const admission = yield* Semaphore.make(1);

  const start = initial<Done, Meta, Proof>(Option.getOrNull(strategy.known));

  const held = yield* SubscriptionRef.make<Held<Done, Meta, Proof>>({
    snapshot: snapshotOf(start, null, sourceAccept),
    state: start,
  });

  const retries = retrying(options.attempts);

  const current = () => SubscriptionRef.getUnsafe(held);

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      revoke(previewsOf(current().state));
    })
  );

  const jobs = yield* FiberMap.make<string>();
  const tasks = yield* FiberSet.make();
  const starts = yield* Queue.unbounded<Started<Done, Proof>>();
  const previews = yield* Queue.unbounded<Previewing>();

  let notified = current().snapshot;

  const readInput = Effect.sync(options.input);

  let notifying = false;

  const deliver = (
    listener: Listener<Done, Meta, Proof>,
    snapshot: Snapshot<Done, Meta, Proof>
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
    transition: (
      state: State<Done, Meta, Proof>,
      now: number
    ) => State<Done, Meta, Proof>,
    owner: string | null = null
  ): Effect.Effect<State<Done, Meta, Proof>> =>
    Effect.gen(function* commitTransition() {
      const now = yield* Clock.currentTimeMillis;

      const change = yield* SubscriptionRef.modify(
        held,
        (
          before
        ): readonly [Change<Done, Meta, Proof>, Held<Done, Meta, Proof>] => {
          const changed = transition(before.state, now);

          if (changed === before.state) {
            return [
              { before: before.state, dropped: [], started: [], stopped: [] },
              before,
            ];
          }

          const [next, started] = pump(changed, options.concurrency, now);

          return [
            {
              before: before.state,
              dropped: droppedBy(before.state, next),
              started,
              stopped: stoppedBy(before.state, next).filter(
                (id) => id !== owner
              ),
            },
            {
              snapshot: sameView(next, before.state)
                ? before.snapshot
                : snapshotOf(next, before.snapshot, sourceAccept),
              state: next,
            },
          ];
        }
      );

      revoke(change.dropped);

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

  const runPlan = ({ id, plan }: Started<Done, Proof>) =>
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

      const sent: Sent<Done, Proof> = {
        outcome,
        tries: yield* Ref.get(attempts),
      };

      return sent;
    });

  const settle = (id: string, { outcome, tries }: Sent<Done, Proof>) =>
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

  const send = (started: Started<Done, Proof>) =>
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

  const loadPolicy = policyLock.withPermits(1)(
    Effect.suspend(() => {
      const { policy } = current().state;

      return policy === null
        ? strategy.loadPolicy.pipe(
            Effect.tap((loadedPolicy) =>
              commit((state) => configured(state, loadedPolicy))
            )
          )
        : Effect.succeed(policy);
    })
  );

  const transformed = (source: File) =>
    Effect.gen(function* runTransforms() {
      let file = source;

      for (const transform of options.transforms) {
        const input = file;

        const output = yield* Effect.tryPromise({
          catch: (cause) => transformFailure<Proof>(source, cause),
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and a transform may return a File, a Blob or a Promise of either
          try: (signal) => Promise.resolve(transform(input, { signal })),
        });

        file = asFile(input, output);
      }

      return file;
    });

  const prepare = (id: string, source: File, policy: Policy) =>
    transformed(source).pipe(
      Effect.matchEffect({
        onFailure: ({ error }) =>
          commit((state) => fail(state, id, error, 0), id),
        onSuccess: (file) =>
          commit(
            (state) => prepared(state, policy, options.messages, id, file),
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
                relativePath: view.relativePath,
              },
            ]
          : []
      );

      if (sending.length > 0) {
        const plans = yield* strategy.prepare({ files: sending, input });

        yield* commit((state) => planned(state, plans));
      }
    }).pipe(
      Effect.catchTag("UploadFailure", ({ error }) =>
        commit((state) => refuseBatch(state, ids, error))
      )
    );

  const waitFor = (ready: (now: Held<Done, Meta, Proof>) => boolean) =>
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

  const admitFiles = (token: string, files: readonly Added[]) =>
    Effect.gen(function* admitIncoming() {
      const policy = yield* loadPolicy;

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

      yield* commit(
        (state) =>
          admit(
            state,
            token,
            policy,
            options.messages,
            incoming,
            options.transforms.length === 0
          ),
        token
      );

      return { added: new Set(incoming.map(({ id }) => id)), policy };
    }).pipe(
      Effect.tapError(({ error }) =>
        commit((state) => failAdd(state, token, error), token)
      ),
      Effect.ensuring(commit((state) => forget(state, token), token))
    );

  const add = (files: readonly Added[]) =>
    Effect.gen(function* addFiles() {
      const token = `add-${yield* Ref.getAndUpdate(adds, (count) => count + 1)}`;

      yield* commit((state) => pend(state, token));

      const admitted = yield* FiberMap.run(
        jobs,
        token,
        admission.withPermits(1)(admitFiles(token, files))
      ).pipe(Effect.flatMap(Fiber.await));

      if (Exit.isFailure(admitted)) {
        return;
      }

      const { added, policy } = admitted.value;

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
          yield* FiberMap.run(jobs, id, prepare(id, target.file, policy)).pipe(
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
        state.admitting.length === 0 &&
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
    add,
    command: (
      transition: (state: State<Done, Meta, Proof>) => State<Done, Meta, Proof>
    ) => commit(transition),
    listeners,
    prefetch: loadPolicy.pipe(
      Effect.catchTag("UploadFailure", ({ error }) =>
        commit((state) => failBatch(state, error))
      ),
      Effect.asVoid
    ),
    retry,
    snapshot: () => current().snapshot,
    upload,
  };
});

export const openUploader = Effect.fnUntraced(function* openUploader<
  Done,
  Meta,
  Input,
  Proof extends UploadProof,
>(options: StoreOptions<Done, Meta, Input, Proof>) {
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
    transition: (state: State<Done, Meta, Proof>) => State<Done, Meta, Proof>
  ) => {
    run(store.command(transition));
  };

  let primed = false;

  const prime = () => {
    if (!primed) {
      primed = true;
      run(store.prefetch);
    }
  };

  const uploader: Uploader<Done, Meta, Proof> = {
    add: (files) => {
      run(store.add(Array.from(files, addedOf)));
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
      prime();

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
