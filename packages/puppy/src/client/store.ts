import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";

import { restrictionsOf } from "#protocol";

import type { UploadFailure } from "./failure.js";
import { failure, messageOf, retrying, serverFailure } from "./failure.js";
import type {
  Added,
  Admission,
  Declared,
  Incoming,
  Snapshot,
  Started,
  State,
  Status,
  View,
} from "./lifecycle.js";
import {
  abandon,
  addedOf,
  admit,
  asFile,
  awaitDecision,
  awaitUpload,
  backedOff,
  cancel,
  complete,
  dismissRejection,
  fail,
  initial,
  localViews,
  movable,
  pause,
  planned,
  prepared,
  previewed,
  previewsOf,
  progressed,
  pump,
  queue,
  refuseBatch,
  remove,
  reprepare,
  reset,
  sameView,
  screen,
  setMeta,
  snapshotOf,
  stopAwaiting,
  stopDeciding,
  unqueue,
} from "./lifecycle.js";
import { aborted, randomKey } from "./shared.js";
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
    | { readonly accept?: readonly string[]; readonly maxSize?: number }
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
}

type Listener<Done, Meta> = (snapshot: Snapshot<Done, Meta>) => void;

interface Local<Done, Meta> {
  readonly file: File;
  readonly view: View<Done, Meta>;
}

interface Change<Done, Meta> {
  readonly before: State<Done, Meta>;
  readonly started: readonly Started<Done>[];
  readonly stopped: readonly string[];
  readonly dropped: readonly string[];
  readonly released: readonly Local<Done, Meta>[];
}

interface Previewing {
  readonly id: string;
  readonly file: File;
}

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

  return localViews(before).filter(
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
}: Local<Done, Meta>): PreparedFile<Meta> => ({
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
  const loaded = new Map<string, number>();
  const start = initial<Done, Meta>();

  const accept = options.source?.accept ?? restrictions.accept;

  const sourceRules = restrictionsOf({ ...options.source, accept });

  const admission: Admission = {
    bound: options.autoUpload,
    checks:
      options.transforms.length === 0
        ? [sourceRules, restrictions]
        : [sourceRules],
    maxFiles: restrictions.maxFiles,
    messages: options.messages,
    status: options.transforms.length === 0 ? "idle" : "preparing",
  };

  const declared: Declared = {
    accept,
    maxFiles: restrictions.maxFiles,
    resumable: options.strategy.resumable,
  };

  const held = yield* Ref.make<Held<Done, Meta>>({
    snapshot: snapshotOf(start, null, declared),
    state: start,
  });

  const waiters = new Set<(now: Held<Done, Meta>) => void>();
  let waking = false;

  const retries = retrying(options.attempts);

  const current = () => Ref.getUnsafe(held);

  const { release = () => Effect.void } = options.strategy;

  const releases = yield* FiberMap.make<string>().pipe(
    Scope.provide(yield* Scope.make())
  );

  const releaseAfter = (
    stopping: Effect.Effect<unknown>,
    local: Local<Done, Meta>
  ) =>
    FiberMap.run(
      releases,
      local.view.id,
      stopping.pipe(Effect.andThen(() => release(preparedOf(local)))),
      { onlyIfMissing: true }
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
      if (waking) {
        yield* Effect.yieldNow;
      }

      const now = yield* Clock.currentTimeMillis;

      const change = yield* Ref.modify(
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

      const committed = current();

      waking = true;

      for (const wake of waiters) {
        wake(committed);
      }

      waking = false;

      revoke(change.dropped);

      for (const tracked of change.released) {
        yield* releaseAfter(settled(jobs, tracked.view.id), tracked);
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
    plan
      .run((bytes) => {
        loaded.set(id, Math.max(loaded.get(id) ?? 0, bytes));
      })
      .pipe(
        Effect.result,
        Effect.ensuring(
          Effect.sync(() => {
            loaded.delete(id);
          })
        )
      );

  const wakeWhenDue = (id: string) =>
    Effect.gen(function* scheduleWake() {
      const now = yield* Clock.currentTimeMillis;

      const due =
        current().state.files.find(
          ({ view }) => view.id === id && view.status === "queued"
        )?.due ?? 0;

      if (due > 0) {
        yield* FiberSet.run(
          tasks,
          Effect.sleep(Math.max(0, due - now)).pipe(
            Effect.andThen(commit((state) => backedOff(state, id, due)))
          )
        );
      }
    });

  const settle = (id: string, outcome: Result.Result<Done, UploadFailure>) =>
    Result.match(outcome, {
      onFailure: ({ error }) =>
        commit(
          (state, now) =>
            fail(state, id, error, { attempts: options.attempts, now }),
          id
        ).pipe(Effect.andThen(wakeWhenDue(id))),
      onSuccess: (done) =>
        commit((state) => complete(state, id, done), id).pipe(
          Effect.flatMap((before) =>
            Effect.sync(() => {
              const after = complete(before, id, done);

              const view =
                after === before
                  ? undefined
                  : after.files.find((tracked) => tracked.view.id === id)?.view;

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
        ? settled(releases, started.id).pipe(
            Effect.andThen(runPlan(started)),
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
          commit(
            (state, now) =>
              fail(state, id, error, { attempts: options.attempts, now }),
            id
          ),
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

  const authorize = (ids: ReadonlySet<string>, tries: Ref.Ref<number>) =>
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

      const sending = current().state.files.flatMap(({ plan, source, view }) =>
        source.kind === "local" &&
        ids.has(view.id) &&
        view.status === "queued" &&
        plan === null
          ? [preparedOf({ file: source.file, view })]
          : []
      );

      if (sending.length > 0) {
        const plans = yield* Ref.update(tries, (count) => count + 1).pipe(
          Effect.andThen(options.strategy.prepare({ files: sending, input })),
          Effect.retry(retries)
        );

        yield* commit((state) => planned(state, plans));
      }
    }).pipe(
      Effect.catchTag("UploadFailure", ({ error }) =>
        Ref.get(tries).pipe(
          Effect.flatMap((attempts) =>
            commit((state) => refuseBatch(state, ids, error, attempts))
          )
        )
      )
    );

  const batch = (ids: ReadonlySet<string>) =>
    Ref.make(0).pipe(Effect.flatMap((tries) => authorize(ids, tries)));

  const waitFor = (ready: (now: Held<Done, Meta>) => boolean) =>
    Effect.callback<Held<Done, Meta>>((resume) => {
      const wake = (now: Held<Done, Meta>) => {
        if (ready(now)) {
          waiters.delete(wake);
          resume(Effect.succeed(now));
        }
      };

      waiters.add(wake);
      wake(current());

      return Effect.sync(() => {
        waiters.delete(wake);
      });
    });

  const emptied = (ids: ReadonlySet<string>) =>
    waitFor(
      ({ snapshot: { files } }) =>
        !files.some(
          (view) =>
            ids.has(view.id) &&
            (view.status === "queued" || view.status === "idle")
        )
    );

  const startBatch = (ids: ReadonlySet<string>, from: readonly Status[]) =>
    commit((state) => queue(state, ids, from)).pipe(
      Effect.flatMap((before) => {
        const moved = new Set(
          before.files.flatMap((tracked) =>
            movable(ids, from)(tracked) ? [tracked.view.id] : []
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

  let adds = 0;

  const undecided = new Map<number, AbortController>();

  const decide = (file: File, signal: AbortSignal) => {
    const hook = options.onBeforeAdd;

    return hook === undefined
      ? file
      : Result.getOrElse(
          Result.try(() => hook(file, { signal })),
          dropAndRethrow
        );
  };

  const admitFiles = (files: readonly Added<Done, Meta>[]) =>
    Effect.all(
      files.flatMap((added) =>
        added.kind === "local"
          ? [
              randomKey.pipe(
                Effect.map((key) => ({ ...added, id: `file-${key}` }))
              ),
            ]
          : []
      )
    ).pipe(
      Effect.flatMap((keyed) => {
        const saved = files.flatMap((added) =>
          added.kind === "saved" ? [added.view] : []
        );

        const [fresh, duplicates] = screen(
          current().state,
          keyed,
          admission.maxFiles === 1
        );

        const number = adds;
        const controller = new AbortController();

        adds += 1;

        const verdicts = fresh.map(({ file }) =>
          decide(file, controller.signal)
        );

        const list = (returned: readonly (File | false)[]) =>
          Effect.gen(function* listAdded() {
            const [kept, late] = screen(
              current().state,
              fresh.flatMap((entry, index) => {
                const chosen = chosenOf(entry.file, returned[index]);

                return chosen === false ? [] : [{ ...entry, chosen }];
              }),
              admission.maxFiles === 1
            );

            const incoming = yield* Effect.sync(() =>
              kept.map(
                ({ chosen, id, picked, relativePath }): Incoming<Meta> => ({
                  file: chosen,
                  id,
                  meta: options.metaOf(chosen),
                  picked,
                  relativePath,
                })
              )
            );

            const refused = [...duplicates, ...late];

            const ids = new Set(incoming.map(({ id }) => id));
            const added = new Set([...ids, ...saved.map(({ id }) => id)]);
            let listed = false;

            yield* commit((state) => {
              const next = admit(state, admission, incoming, saved, refused);

              listed =
                next !== state &&
                next.files.some(({ view }) => added.has(view.id));

              return next;
            });

            if (admission.maxFiles === 1 && listed) {
              for (const [earlier, pending] of undecided) {
                if (earlier < number) {
                  pending.abort();
                }
              }
            }

            return ids;
          });

        if (
          verdicts.every(
            (verdict): verdict is File | false => !Predicate.isPromise(verdict)
          )
        ) {
          return list(verdicts).pipe(Effect.map(Effect.succeed));
        }

        undecided.set(number, controller);

        return commit(awaitDecision).pipe(
          Effect.as(
            Effect.all(verdicts.map(awaited), {
              concurrency: "unbounded",
            }).pipe(
              Effect.raceFirst(
                aborted(controller.signal).pipe(Effect.as(null))
              ),
              Effect.flatMap((returned) =>
                returned === null || controller.signal.aborted
                  ? Effect.succeed(new Set<string>())
                  : list(returned)
              ),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  controller.abort();
                })
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  undecided.delete(number);
                }).pipe(Effect.andThen(commit(stopDeciding)))
              )
            )
          )
        );
      })
    );

  const leftPreparing = (id: string) =>
    waitFor(
      ({ state }) =>
        !state.files.some(
          ({ view }) => view.id === id && view.status === "preparing"
        )
    );

  const prepareAll = (ids: ReadonlySet<string>) =>
    Effect.gen(function* prepareEach() {
      for (const id of ids) {
        const target = localViews(current().state).find(
          ({ view }) => view.id === id && view.status === "preparing"
        );

        if (target !== undefined) {
          yield* FiberMap.run(jobs, id, prepare(id, target.file), {
            onlyIfMissing: true,
          });
          yield* leftPreparing(id);
        }
      }
    });

  const follow = (added: ReadonlySet<string>) =>
    Effect.gen(function* followAdded() {
      if (preview !== false) {
        yield* Queue.offerAll(
          previews,
          localViews(current().state).flatMap(({ file, view }) =>
            added.has(view.id) && file.type.startsWith("image/")
              ? [{ file, id: view.id }]
              : []
          )
        );
      }

      yield* prepareAll(added);

      if (options.autoUpload) {
        yield* startBatch(added, ["idle"]);
      }
    });

  const queueWaiting = waitFor(
    ({ state }) =>
      state.deciding === 0 &&
      !state.files.some(({ view }) => view.status === "preparing")
  ).pipe(
    Effect.andThen(() => {
      const waiting = new Set(
        current().snapshot.files.flatMap((view) =>
          view.status === "idle" || view.status === "failed" ? [view.id] : []
        )
      );

      return waiting.size === 0
        ? Effect.succeedNone
        : startBatch(waiting, ["idle", "failed"]).pipe(Effect.map(Option.some));
    })
  );

  const upload = Effect.gen(function* uploadAll() {
    const started = yield* Effect.acquireUseRelease(
      commit(awaitUpload),
      () => queueWaiting,
      () => commit(stopAwaiting)
    );

    if (Option.isSome(started)) {
      yield* Fiber.join(started.value);
    }

    const { snapshot } = yield* waitFor(
      (now) =>
        now.snapshot.status !== "uploading" && now.snapshot.status !== "paused"
    );

    return outcomeOf(snapshot);
  });

  const retryFailed = () =>
    startBatch(
      new Set(
        current().snapshot.files.flatMap((view) =>
          view.status === "failed" && view.error.retryable ? [view.id] : []
        )
      ),
      ["failed"]
    );

  const retryFile = (id: string) => {
    const ids = new Set([id]);

    return commit((state) => reprepare(state, id)).pipe(
      Effect.flatMap((before) =>
        reprepare(before, id) === before
          ? startBatch(ids, ["failed", "canceled"])
          : prepareAll(ids).pipe(Effect.andThen(startBatch(ids, ["idle"])))
      )
    );
  };

  const retry = (id: string | undefined) =>
    id === undefined ? retryFailed() : retryFile(id);

  const resume = (id: string | undefined) =>
    startBatch(
      id === undefined
        ? new Set(
            current().snapshot.files.flatMap((view) =>
              view.status === "paused" ? [view.id] : []
            )
          )
        : new Set([id]),
      ["paused"]
    );

  return {
    add: (files: readonly Added<Done, Meta>[]) =>
      admitFiles(files).pipe(Effect.flatten, Effect.flatMap(follow)),
    admit: admitFiles,
    command: (transition: (state: State<Done, Meta>) => State<Done, Meta>) =>
      commit(transition),
    deliver,
    follow,
    listeners,
    outcome: () => outcomeOf(current().snapshot),
    resume,
    retry,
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
        const listed = Effect.runSyncWith(services)(
          store.admit(Array.from(files, addedOf))
        );

        run(listed.pipe(Effect.flatMap(store.follow)));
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
      run(store.resume(id));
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
