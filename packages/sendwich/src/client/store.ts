import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import { absurd } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";

import { restrictionsOf } from "#protocol";

import { failure, messageOf, retrying, serverFailure } from "./failure.js";
import type {
  Added,
  Admission,
  Declared,
  Incoming,
  Snapshot,
  State,
  Tracked,
  Transfer,
  Transition,
  View,
  Work,
} from "./lifecycle.js";
import {
  abandon,
  addedOf,
  admit,
  decided,
  dispatch,
  asFile,
  backedOff,
  cancel,
  complete,
  decide,
  dismissRejection,
  fail,
  initial,
  localViews,
  pause,
  planned,
  prepared,
  previewed,
  previewsOf,
  progressed,
  pump,
  refuseBatch,
  remove,
  requestUpload,
  reset,
  resume,
  retry,
  retryFailed,
  sameView,
  screen,
  sendPrefix,
  setMeta,
  snapshotOf,
  unprepared,
  unqueue,
  worksOf,
} from "./lifecycle.js";
import { randomKey } from "./shared.js";
import type { PreparedFile, Strategy } from "./strategy.js";
import type {
  CompletedFile,
  Messages,
  PreviewOption,
  SavedFile,
  Transform,
  UploadResult,
  Uploader,
} from "./types.js";

export interface StoreOptions<Done, Meta, Input> {
  readonly strategy: Strategy<Done, Meta, Input>;
  readonly messages: Messages;
  readonly input: () => Input;
  readonly autoUpload: boolean;
  readonly concurrency: number;
  readonly attempts: number;
  readonly transforms: readonly Transform[];
  readonly preview?: PreviewOption | undefined;
  readonly source?:
    | {
        readonly accept?: readonly string[] | undefined;
        readonly maxSize?: number | undefined;
      }
    | undefined;
  readonly metaOf: (file: File) => Partial<Meta>;
  readonly onBeforeAdd?:
    | ((
        file: File,
        options: { readonly signal: AbortSignal }
      ) => File | false | Promise<File | false>)
    | undefined;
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
  readonly files?: readonly SavedFile<Done, Meta>[] | undefined;
}

class HookFailure extends Data.TaggedError("HookFailure")<{
  readonly cause: unknown;
}> {}

interface Held<Done, Meta> {
  readonly state: State<Done, Meta>;
  readonly snapshot: Snapshot<Done, Meta>;
  readonly works: ReadonlyMap<string, Work<Done>>;
}

type Listener<Done, Meta> = (snapshot: Snapshot<Done, Meta>) => void;

type Send<Done> = Extract<Work<Done>, { readonly kind: "send" }>;

type Commit<Done, Meta> = (
  transition: Transition<Done, Meta>
) => Effect.Effect<State<Done, Meta>>;

const transformFailure = (file: File, cause: unknown) =>
  failure({
    code: "transform",
    detail: `The transform option of the uploader threw for ${file.name}: ${messageOf(cause)}. Fix the transform, or catch the error and return the file unchanged.`,
    retryable: false,
  });

const inputFailure = (cause: unknown) =>
  serverFailure(
    `The input option of the uploader threw: ${messageOf(cause)}. Fix the input getter so it returns the input of the batch.`
  );

const releasedBy = <Done, Meta>(
  before: State<Done, Meta>,
  next: State<Done, Meta>
) => {
  const after = new Map(next.files.map(({ view }) => [view.id, view.status]));

  return before.files.flatMap((tracked) =>
    tracked.source.kind === "local" &&
    tracked.view.status !== "complete" &&
    tracked.view.status !== "canceled" &&
    (after.get(tracked.view.id) ?? "canceled") === "canceled"
      ? [{ file: tracked.source.file, tracked }]
      : []
  );
};

const completedBy = <Done, Meta>(
  before: State<Done, Meta>,
  next: State<Done, Meta>
) => {
  const sending = new Set(
    before.files.flatMap(({ phase, view }) =>
      phase.at === "sending" ? [view.id] : []
    )
  );

  return next.files.flatMap(({ view }) =>
    view.status === "complete" && sending.has(view.id) ? [view] : []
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
    : Effect.tryPromise(() => import("./thumbnail.js")).pipe(
        Effect.flatMap((thumbnails) =>
          thumbnails.thumbnail(file, preview.size)
        ),
        Effect.option
      );

const dropAndRethrow = (cause: unknown) => {
  queueMicrotask(() => {
    throw cause;
  });

  return false as const;
};

const chosenOf = (file: File, verdict: File | false | undefined) => {
  if (verdict === false) {
    return false;
  }

  if (verdict instanceof File) {
    return verdict;
  }

  return dropAndRethrow(
    new TypeError(
      `onBeforeAdd returned neither a File nor false for ${file.name}. Return a File, or false to leave the file out.`
    )
  );
};

const awaited = (verdict: File | false | Promise<File | false>) =>
  Predicate.isPromise(verdict)
    ? Effect.tryPromise({
        catch: (cause) => new HookFailure({ cause }),
        try: () => verdict,
      }).pipe(
        Effect.catchTag("HookFailure", ({ cause }) =>
          Effect.sync(() => dropAndRethrow(cause))
        )
      )
    : Effect.succeed(verdict);

const settled = (map: FiberMap.FiberMap<string>, id: string) =>
  Option.match(FiberMap.getUnsafe(map, id), {
    onNone: () => Effect.void,
    onSome: Fiber.await,
  });

const outcomeOf = <Done, Meta>(
  snapshot: Snapshot<Done, Meta>
): UploadResult<Done, Meta> => ({
  canceled: snapshot.files.filter((view) => view.status === "canceled"),
  completed: snapshot.files.filter((view) => view.status === "complete"),
  failed: snapshot.failed,
  rejections: snapshot.rejections,
});

const preparedOf = <Done, Meta>({
  file,
  view,
}: {
  readonly file: File;
  readonly view: View<Done, Meta>;
}): PreparedFile<Meta> => ({
  file,
  id: view.id,
  meta: view.meta,
  relativePath: view.relativePath,
});

export const openStore = Effect.fnUntraced(function* openStore<
  Done,
  Meta,
  Input,
>(options: StoreOptions<Done, Meta, Input>) {
  const { restrictions } = options.strategy;
  const listeners = new Set<Listener<Done, Meta>>();
  const transfers = new Map<number, Transfer>();
  const start = initial<Done, Meta>();
  const preview = options.preview ?? false;

  const accept = options.source?.accept ?? restrictions.accept;

  const sourceRules = restrictionsOf({
    accept,
    maxSize: options.source?.maxSize ?? restrictions.maxSize ?? undefined,
  });

  const admission: Admission = {
    checks:
      options.transforms.length === 0
        ? [sourceRules, restrictions]
        : [sourceRules],
    maxFiles: restrictions.maxFiles,
    messages: options.messages,
    previews: preview !== false,
    sends: options.autoUpload,
    transforms: options.transforms.length > 0,
  };

  const declared: Declared = {
    accept,
    maxFiles: restrictions.maxFiles,
    resumable: options.strategy.resumable,
  };

  const held = yield* Ref.make<Held<Done, Meta>>({
    snapshot: snapshotOf(start, null, declared),
    state: start,
    works: new Map(),
  });

  const waiters = new Set<(now: Held<Done, Meta>) => void>();

  const retries = retrying(options.attempts);

  const current = () => Ref.getUnsafe(held);

  const { release = () => Effect.void } = options.strategy;

  const releases = yield* FiberMap.make<string>().pipe(
    Scope.provide(yield* Scope.make())
  );

  const releaseAfter = (
    stopping: Effect.Effect<unknown>,
    {
      file,
      tracked,
    }: { readonly file: File; readonly tracked: Tracked<Done, Meta> }
  ) =>
    FiberMap.run(
      releases,
      tracked.view.id,
      stopping.pipe(
        Effect.andThen(() => release(preparedOf({ file, view: tracked.view })))
      ),
      { onlyIfMissing: true }
    );

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* closeStore() {
      const { state } = current();

      revoke(previewsOf(state));

      for (const local of releasedBy(state, start)) {
        yield* releaseAfter(Effect.void, local);
      }
    })
  );

  const working = yield* FiberMap.make<string>();
  const stopping = yield* FiberSet.make();

  let notified = current().snapshot;

  const readInput = Effect.try({ catch: inputFailure, try: options.input });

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
      return false;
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

    return true;
  });

  const transformed = (source: File) =>
    Effect.gen(function* runTransforms() {
      let file = source;

      for (const transform of options.transforms) {
        const input = file;

        const output = yield* Effect.tryPromise({
          catch: (cause) => transformFailure(source, cause),
          try: (signal) => Promise.resolve(transform(input, { signal })),
        });

        file = asFile(input, output);
      }

      return file;
    });

  const approved = (files: readonly View<Done, Meta>[], input: Input) => {
    const hook = options.onBeforeUpload;

    if (hook === undefined) {
      return Effect.succeed(true);
    }

    return Effect.tryPromise({
      catch: (cause) => new HookFailure({ cause }),
      try: (signal) => Promise.resolve(hook({ files, input, signal })),
    }).pipe(
      Effect.map((verdict) => verdict !== false),
      Effect.catchTag("HookFailure", ({ cause }) =>
        Effect.sync(() => dropAndRethrow(cause))
      )
    );
  };

  const performing = (commit: Commit<Done, Meta>) => {
    const flushProgress = Effect.sleep("100 millis").pipe(
      Effect.andThen(commit((state, now) => progressed(state, transfers, now))),
      Effect.forever
    );

    const send = ({ id, plan, run }: Send<Done>) =>
      settled(releases, id).pipe(
        Effect.andThen(
          plan.run({
            loaded: (bytes) => {
              const { from, loaded } = transfers.get(run) ?? {
                from: 0,
                loaded: 0,
              };

              transfers.set(run, { from, loaded: Math.max(loaded, bytes) });
            },
            resumed: (offset) => {
              const loaded = transfers.get(run)?.loaded ?? 0;

              transfers.set(run, {
                from: offset,
                loaded: Math.max(loaded, offset),
              });
            },
          })
        ),
        Effect.result,
        Effect.ensuring(
          Effect.sync(() => {
            transfers.delete(run);
          })
        ),
        Effect.raceFirst(flushProgress),
        Effect.flatMap((sent) =>
          Result.match(sent, {
            onFailure: ({ error }) =>
              commit((state, now) =>
                fail(state, run, error, { attempts: options.attempts, now })
              ),
            onSuccess: (done) => commit((state) => complete(state, run, done)),
          })
        )
      );

    const showPreview = (
      { file, id }: { readonly file: File; readonly id: string },
      size: Exclude<PreviewOption, false>
    ) =>
      previewOf(file, size).pipe(
        Effect.flatMap((source) =>
          Effect.sync(() =>
            Option.isSome(source) ? URL.createObjectURL(source.value) : null
          ).pipe(
            Effect.flatMap((url) =>
              commit((state) => previewed(state, id, url)).pipe(
                Effect.flatMap((after) =>
                  Effect.sync(() => {
                    revoke(
                      url === null || previewsOf(after).has(url) ? [] : [url]
                    );
                  })
                )
              )
            ),
            Effect.uninterruptible
          )
        )
      );

    const authorize = (batch: number) => {
      const members = () =>
        current().state.files.filter(
          ({ phase }) => phase.at === "authorizing" && phase.batch === batch
        );

      return Ref.make(0).pipe(
        Effect.flatMap((tries) =>
          Effect.gen(function* authorizeBatch() {
            const input = yield* readInput;

            if (
              !(yield* approved(
                members().map(({ view }) => view),
                input
              ))
            ) {
              return yield* commit((state) => unqueue(state, batch));
            }

            const sending = members().flatMap(({ source, view }) =>
              source.kind === "local"
                ? [preparedOf({ file: source.file, view })]
                : []
            );

            if (sending.length === 0) {
              return current().state;
            }

            const plans = yield* Ref.update(tries, (count) => count + 1).pipe(
              Effect.andThen(
                options.strategy.prepare({ files: sending, input })
              ),
              Effect.retry(retries)
            );

            return yield* commit((state) => planned(state, batch, plans));
          }).pipe(
            Effect.catchTag("UploadFailure", ({ error }) =>
              Ref.get(tries).pipe(
                Effect.flatMap((attempts) =>
                  commit((state) => refuseBatch(state, batch, error, attempts))
                )
              )
            )
          )
        )
      );
    };

    return (work: Work<Done>): Effect.Effect<unknown> => {
      switch (work.kind) {
        case "decide": {
          return work.settle;
        }

        case "transform": {
          return transformed(work.file).pipe(
            Effect.matchEffect({
              onFailure: ({ error }) =>
                commit((state) => unprepared(state, work, error)),
              onSuccess: (file) =>
                commit((state) =>
                  prepared(state, restrictions, options.messages, work, file)
                ),
            })
          );
        }

        case "preview": {
          return preview === false ? Effect.void : showPreview(work, preview);
        }

        case "authorize": {
          return authorize(work.batch);
        }

        case "wake": {
          return Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) => Effect.sleep(Math.max(0, work.due - now))),
            Effect.andThen(
              commit((state) => backedOff(state, work.id, work.due))
            )
          );
        }

        case "send": {
          return send(work);
        }

        default: {
          return absurd(work);
        }
      }
    };
  };

  const commit: Commit<Done, Meta> = (transition) =>
    Effect.withFiber((committing) =>
      Effect.gen(function* commitTransition() {
        const now = yield* Clock.currentTimeMillis;

        const [before, after] = yield* Ref.modify(
          held,
          (
            was
          ): readonly [
            readonly [Held<Done, Meta>, Held<Done, Meta>],
            Held<Done, Meta>,
          ] => {
            const changed = transition(was.state, now);

            if (changed === was.state) {
              return [[was, was], was];
            }

            const state = pump(changed, options.concurrency, now);

            const next = {
              snapshot: sameView(state, was.state)
                ? was.snapshot
                : snapshotOf(state, was.snapshot, declared),
              state,
              works: worksOf(state),
            };

            return [[was, next], next];
          }
        );

        if (after === before) {
          return after.state;
        }

        for (const wake of waiters) {
          wake(after);
        }

        revoke(droppedBy(before.state, after.state));

        for (const local of releasedBy(before.state, after.state)) {
          const sends = sendPrefix(local.tracked.view.id);

          yield* releaseAfter(
            Effect.all(
              [...working].flatMap(([key, fiber]) =>
                key.startsWith(sends) ? [Fiber.await(fiber)] : []
              ),
              { discard: true }
            ),
            local
          );
        }

        for (const key of before.works.keys()) {
          const fiber = after.works.has(key)
            ? Option.none()
            : FiberMap.getUnsafe(working, key);

          if (Option.isSome(fiber) && fiber.value !== committing) {
            yield* FiberSet.run(stopping, Fiber.interrupt(fiber.value));
          }
        }

        for (const [key, work] of after.works) {
          if (!before.works.has(key) && current().works.has(key)) {
            yield* FiberMap.run(
              working,
              key,
              Effect.suspend(() => performing(commit)(work)),
              { startImmediately: false }
            );
          }
        }

        const outermost = yield* notify;

        yield* Effect.sync(() => {
          for (const view of completedBy(before.state, after.state)) {
            options.onFileComplete?.(view);
          }
        }).pipe(
          Effect.ensuring(
            Effect.suspend(() =>
              outermost && dispatch(current().state) !== current().state
                ? commit(dispatch)
                : Effect.void
            )
          )
        );

        return after.state;
      })
    ).pipe(Effect.uninterruptible);

  let adds = 0;

  const decideOn = (file: File, signal: AbortSignal) => {
    const hook = options.onBeforeAdd;

    return hook === undefined
      ? file
      : Result.getOrElse(
          Result.try(() => hook(file, { signal })),
          dropAndRethrow
        );
  };

  const add = (files: readonly Added<Done, Meta>[]) =>
    Effect.gen(function* addFiles() {
      const keyed = yield* Effect.all(
        files.flatMap((added) =>
          added.kind === "local"
            ? [
                randomKey.pipe(
                  Effect.map((key) => ({ ...added, id: `file-${key}` }))
                ),
              ]
            : []
        )
      );

      const saved = files.flatMap((added) =>
        added.kind === "saved" ? [added.view] : []
      );

      const replacing = admission.maxFiles === 1;
      const [fresh, duplicates] = screen(current().state, keyed, replacing);
      const number = adds;
      const controller = new AbortController();

      adds += 1;

      const verdicts = fresh.map(({ file }) =>
        decideOn(file, controller.signal)
      );

      const list = (returned: readonly (File | false)[]) =>
        Effect.suspend(() => {
          const [kept, late] = screen(
            current().state,
            fresh.flatMap((entry, index) => {
              const chosen = chosenOf(entry.file, returned[index]);

              return chosen === false ? [] : [{ ...entry, chosen }];
            }),
            replacing
          );

          const incoming = kept.map(
            ({ chosen, id, picked, relativePath }): Incoming<Meta> => ({
              file: chosen,
              id,
              meta: options.metaOf(chosen),
              picked,
              relativePath,
            })
          );

          return commit((state) =>
            admit(state, admission, {
              add: number,
              duplicates: [...duplicates, ...late],
              incoming,
              saved,
            })
          );
        });

      if (
        verdicts.every(
          (verdict): verdict is File | false => !Predicate.isPromise(verdict)
        )
      ) {
        return yield* list(verdicts);
      }

      return yield* commit((state) =>
        decide(state, {
          add: number,
          settle: Effect.all(verdicts.map(awaited), {
            concurrency: "unbounded",
          }).pipe(
            Effect.flatMap(list),
            Effect.ensuring(commit((later) => decided(later, number))),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                controller.abort();
              })
            )
          ),
        })
      );
    });

  const untilSettled = Effect.callback<Held<Done, Meta>>((finish) => {
    let waited = false;

    const wake = (now: Held<Done, Meta>) => {
      waited ||= !now.state.awaiting;

      if (
        waited &&
        now.snapshot.status !== "uploading" &&
        now.snapshot.status !== "paused"
      ) {
        waiters.delete(wake);
        finish(Effect.succeed(now));
      }
    };

    waiters.add(wake);
    wake(current());

    return Effect.sync(() => {
      waiters.delete(wake);
    });
  });

  const upload = commit(requestUpload).pipe(
    Effect.andThen(untilSettled),
    Effect.map(({ snapshot }) => outcomeOf(snapshot))
  );

  return {
    add,
    command: (transition: (state: State<Done, Meta>) => State<Done, Meta>) =>
      commit(transition),
    deliver,
    listeners,
    outcome: () => outcomeOf(current().snapshot),
    snapshot: () => current().snapshot,
    sources: () =>
      new Map(
        localViews(current().state).map(({ file, view }) => [view.id, file])
      ),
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
  const closed = yield* Deferred.make<UploadResult<Done, Meta>>();
  let destroyed = false;

  const final = Deferred.await(closed);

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
        Effect.runSyncWith(services)(store.add(Array.from(files, addedOf)));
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

      const listening = [...store.listeners];
      const before = store.snapshot();

      store.listeners.clear();
      Effect.runForkWith(services)(
        FiberSet.clear(commands).pipe(
          Effect.andThen(store.command(abandon)),
          Effect.andThen(
            Effect.sync(() => {
              const after = store.snapshot();

              if (after !== before) {
                for (const listener of listening) {
                  store.deliver(listener, after);
                }
              }
            })
          ),
          Effect.andThen(Effect.sync(store.outcome)),
          Effect.flatMap((outcome) => Deferred.succeed(closed, outcome)),
          Effect.andThen(Scope.close(scope, Exit.void))
        )
      );
    },
    dismissRejection: (id) => {
      command((state) => dismissRejection(state, id));
    },
    getSnapshot: store.snapshot,
    pause: (id) => {
      command((state) => pause(state, id === undefined ? null : new Set([id])));
    },
    remove: (id) => {
      command((state) => remove(state, id));
    },
    reset: () => {
      command(reset);
    },
    resume: (id) => {
      command((state) =>
        resume(state, id === undefined ? null : new Set([id]))
      );
    },
    retry: (id) => {
      command((state) =>
        id === undefined ? retryFailed(state) : retry(state, id)
      );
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
    upload: () =>
      Effect.runPromiseWith(services)(
        destroyed
          ? final
          : FiberSet.run(commands, store.upload).pipe(
              Effect.flatMap(Fiber.join),
              Effect.catchCause((cause) =>
                destroyed ? final : Effect.failCause(cause)
              )
            )
      ),
  };

  uploader.add(options.files ?? []);

  return uploader;
});
