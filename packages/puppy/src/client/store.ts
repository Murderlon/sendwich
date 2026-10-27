import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { CompletedResponse, Json, RestrictionConfig } from "#protocol";
import { completedResponse, routeConfigJson } from "#protocol";

import { messageOf, serverFailure, UploadFailure } from "./failure.js";
import type {
  Added,
  Incoming,
  Meta,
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
  clearRejections,
  complete,
  configured,
  dismissRejection,
  fail,
  failAdd,
  failBatch,
  forget,
  granted,
  initial,
  pend,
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
import type { CachedConfig, HeadersOption } from "./requests.js";
import {
  authorize,
  endpointOf,
  fetchConfig,
  read,
  withSignal,
} from "./requests.js";
import { Transport } from "./transport.js";
import type {
  CompletedFile,
  Messages,
  PreviewOption,
  Transform,
  UploadResult,
  Uploader,
} from "./types.js";

export type Outcome = UploadResult<Json, Meta, Json>;

export interface StoreOptions {
  readonly url: string;
  readonly route: string;
  readonly cache: Ref.Ref<Option.Option<CachedConfig>>;
  readonly headers?: HeadersOption;
  readonly ids: Ref.Ref<number>;
  readonly messages: Messages;
  readonly config: unknown;
  readonly input: Json | undefined | (() => Json | undefined);
  readonly autoUpload: boolean;
  readonly concurrency: number;
  readonly attempts: number;
  readonly transforms: readonly Transform[];
  readonly preview?: PreviewOption | undefined;
  readonly sourceAccept?: readonly string[] | undefined;
  readonly metaOf: (file: File) => Meta;
  readonly onBeforeAdd?: ((file: File) => File | false) | undefined;
  readonly onBeforeUpload?:
    | ((batch: {
        readonly files: readonly View[];
        readonly input: Json | undefined;
        readonly signal: AbortSignal;
      }) => false | undefined | Promise<false | undefined>)
    | undefined;
  readonly onFileComplete?:
    | ((file: CompletedFile<Json, Meta>) => void)
    | undefined;
}

class HookFailure extends Data.TaggedError("HookFailure")<{
  readonly cause: unknown;
}> {}

interface Held {
  readonly state: State;
  readonly snapshot: Snapshot;
}

type Listener = (snapshot: Snapshot) => void;

interface Change {
  readonly before: State;
  readonly started: readonly Started[];
  readonly stopped: readonly string[];
  readonly dropped: readonly string[];
}

interface Previewing {
  readonly id: string;
  readonly file: File;
}

interface Sent {
  readonly outcome: Result.Result<CompletedResponse, UploadFailure>;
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

const stoppedBy = (before: State, next: State) => {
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

const droppedBy = (before: State, next: State) => {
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

const outcomeOf = (snapshot: Snapshot): Outcome => ({
  completed: snapshot.files.filter((view) => view.status === "complete"),
  error: snapshot.error,
  failed: snapshot.files.filter((view) => view.status === "failed"),
  rejections: snapshot.rejections,
});

export const openStore = Effect.fnUntraced(function* openStore(
  options: StoreOptions
) {
  const transport = yield* Transport;
  const listeners = new Set<Listener>();
  const loaded = new Map<string, number>();
  const adds = yield* Ref.make(0);
  const configLock = yield* Semaphore.make(1);
  const admission = yield* Semaphore.make(1);

  const givenConfig = Schema.decodeUnknownEffect(routeConfigJson)({
    [options.route]: options.config,
  }).pipe(
    Effect.flatMap((all) => Effect.fromOption(Record.get(all, options.route))),
    Effect.mapError(() =>
      serverFailure(
        `The config option for "${options.route}" is not a puppy route config. Pass routeConfig(router).${options.route} from the server.`
      )
    )
  );

  const start: State =
    options.config === undefined
      ? initial
      : {
          ...initial,
          config: Option.getOrNull(yield* Effect.option(givenConfig)),
        };

  const held = yield* SubscriptionRef.make<Held>({
    snapshot: snapshotOf(start, null),
    state: start,
  });

  const policy = {
    schedule: Schedule.exponential("1 second"),
    times: options.attempts - 1,
    while: (failure: UploadFailure) => failure.error.retryable,
  };

  const current = () => SubscriptionRef.getUnsafe(held);

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      revoke(previewsOf(current().state));
    })
  );

  const jobs = yield* FiberMap.make<string>();
  const tasks = yield* FiberSet.make();
  const starts = yield* Queue.unbounded<Started>();
  const previews = yield* Queue.unbounded<Previewing>();

  let notified = current().snapshot;

  const readInput = Effect.sync(() =>
    Predicate.isFunction(options.input) ? options.input() : options.input
  );

  let notifying = false;

  const deliver = (listener: Listener, snapshot: Snapshot) => {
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
    transition: (state: State, now: number) => State,
    owner: string | null = null
  ): Effect.Effect<State> =>
    Effect.gen(function* commitTransition() {
      const now = yield* Clock.currentTimeMillis;

      const change = yield* SubscriptionRef.modify(
        held,
        (before): readonly [Change, Held] => {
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
                : snapshotOf(next, before.snapshot),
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

  const putOnce = ({ file, grant, id }: Started) =>
    Effect.gen(function* putFile() {
      const attempts = yield* Ref.make(0);

      const outcome = yield* Ref.update(attempts, (count) => count + 1).pipe(
        Effect.andThen(
          transport.put({
            file,
            onLoaded: (bytes) => {
              loaded.set(id, Math.max(loaded.get(id) ?? 0, bytes));
            },
            token: grant.token,
            url: grant.url,
          })
        ),
        Effect.flatMap((reply) => read(completedResponse, reply, "PUT")),
        Effect.retry(policy),
        Effect.result
      );

      loaded.delete(id);

      const sent: Sent = { outcome, tries: yield* Ref.get(attempts) };

      return sent;
    });

  const settle = (id: string, { outcome, tries }: Sent) =>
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

  const send = (started: Started) =>
    Effect.suspend(() =>
      current().state.files.some(
        ({ grant, view }) =>
          view.id === started.id &&
          view.status === "uploading" &&
          grant === started.grant
      )
        ? putOnce(started).pipe(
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

  const loadConfig = configLock.withPermits(1)(
    Effect.suspend(() =>
      Option.match(Option.fromNullishOr(current().state.config), {
        onNone: () =>
          (options.config === undefined
            ? endpointOf(options.url).pipe(
                Effect.flatMap((endpoint) =>
                  fetchConfig(
                    options.cache,
                    endpoint,
                    options.route,
                    options.headers
                  )
                ),
                Effect.retry(policy)
              )
            : givenConfig
          ).pipe(
            Effect.tap((config) => commit((state) => configured(state, config)))
          ),
        onSome: Effect.succeed,
      })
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

  const prepare = (id: string, source: File, config: RestrictionConfig) =>
    transformed(source).pipe(
      Effect.matchEffect({
        onFailure: ({ error }) =>
          commit((state) => fail(state, id, error, 0), id),
        onSuccess: (file) =>
          commit(
            (state) => prepared(state, config, options.messages, id, file),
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

  const approved = (ids: ReadonlySet<string>, input: Json | undefined) => {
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

      const sending = current().state.files.filter(
        ({ grant, view }) =>
          ids.has(view.id) && view.status === "queued" && grant === null
      );

      if (sending.length > 0) {
        const endpoint = yield* endpointOf(options.url);

        const grants = yield* authorize(
          endpoint,
          options.route,
          input,
          sending,
          options.headers
        ).pipe(Effect.retry(policy));

        yield* commit((state) => granted(state, grants));
      }
    }).pipe(
      Effect.catchTag("UploadFailure", ({ error }) =>
        commit((state) => refuseBatch(state, ids, error))
      )
    );

  const waitFor = (ready: (now: Held) => boolean) =>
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
      const config = yield* loadConfig;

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
        ({ file, meta, relativePath }, index): Incoming => ({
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
            config,
            options.messages,
            incoming,
            options.transforms.length === 0
          ),
        token
      );

      return { added: new Set(incoming.map(({ id }) => id)), config };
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

      const { added, config } = admitted.value;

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
          yield* FiberMap.run(jobs, id, prepare(id, target.file, config)).pipe(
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
    command: (transition: (state: State) => State) => commit(transition),
    listeners,
    prefetch: loadConfig.pipe(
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

export const openUploader = Effect.fnUntraced(function* openUploader(
  options: StoreOptions
) {
  const scope = yield* Scope.make();
  const store = yield* openStore(options).pipe(Scope.provide(scope));
  const commands = yield* FiberSet.make().pipe(Scope.provide(scope));
  const services = yield* Effect.context<Transport>();
  const destroyed = new AbortController();

  const run = (effect: Effect.Effect<unknown, never, Transport>) => {
    if (!destroyed.signal.aborted) {
      Effect.runForkWith(services)(FiberSet.run(commands, effect));
    }
  };

  const command = (transition: (state: State) => State) => {
    run(store.command(transition));
  };

  let primed = false;

  const prime = () => {
    if (!primed) {
      primed = true;
      run(store.prefetch);
    }
  };

  const uploader: Uploader<Json, Meta, Json> = {
    add: (files) => {
      run(store.add(Array.from(files, addedOf)));
    },
    cancel: (id) => {
      command((state) =>
        cancel(state, id === undefined ? null : new Set([id]))
      );
    },
    clearRejections: () => {
      command(clearRejections);
    },
    destroy: () => {
      if (destroyed.signal.aborted) {
        return;
      }

      destroyed.abort();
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
    sourceAccept: options.sourceAccept ?? null,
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
        withSignal(store.upload, destroyed.signal).pipe(
          Effect.catchCause((cause) =>
            destroyed.signal.aborted ? Effect.never : Effect.failCause(cause)
          )
        )
      ),
  };

  return uploader;
});
