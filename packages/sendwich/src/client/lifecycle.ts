import * as Array from "effect/Array";
import type * as Effect from "effect/Effect";
import { absurd } from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

import type { FileRejection, Restrictions } from "#protocol";
import { pathInFolder, sizeTexts } from "#protocol";

import { backoffMillis } from "./failure.js";
import type { Plan } from "./strategy.js";
import type {
  CompletedFile,
  FileBase,
  Messages,
  Progress,
  Rejection,
  DroppedFile,
  SavedFile,
  UploadError,
  UploadFile,
  UploaderSnapshot,
} from "./types.js";

export type View<Done, Meta> = UploadFile<Done, Meta>;

export type Snapshot<Done, Meta> = UploaderSnapshot<Done, Meta>;

export type Status = UploadFile<unknown, unknown>["status"];

export type Source =
  | { readonly kind: "local"; readonly file: File }
  | { readonly kind: "saved" };

export type Phase<Done> =
  | {
      readonly at: "preparing";
      readonly group: number;
      readonly sends: boolean;
    }
  | { readonly at: "idle"; readonly sendsWith: number | null }
  | {
      readonly at: "authorizing";
      readonly batch: number;
      readonly progress: Progress | null;
    }
  | {
      readonly at: "ready";
      readonly plan: Plan<Done>;
      readonly attempts: number;
      readonly progress: Progress | null;
    }
  | {
      readonly at: "backoff";
      readonly plan: Plan<Done>;
      readonly attempts: number;
      readonly due: number;
      readonly progress: Progress;
    }
  | {
      readonly at: "sending";
      readonly plan: Plan<Done>;
      readonly attempts: number;
      readonly run: number;
      readonly started: number;
      readonly progress: Progress;
    }
  | { readonly at: "paused"; readonly progress: Progress | null }
  | { readonly at: "complete"; readonly result: Done }
  | {
      readonly at: "failed";
      readonly error: UploadError;
      readonly attempts: number;
    }
  | { readonly at: "canceled" };

export interface Tracked<Done, Meta> {
  readonly view: View<Done, Meta>;
  readonly phase: Phase<Done>;
  readonly source: Source;
  readonly transformed: boolean;
  readonly picked: string | null;
  readonly previewing: File | null;
}

export interface Deciding {
  readonly add: number;
  readonly settle: Effect.Effect<void>;
}

export interface State<Done, Meta> {
  readonly files: readonly Tracked<Done, Meta>[];
  readonly rejections: readonly Rejection[];
  readonly deciding: readonly Deciding[];
  readonly awaiting: boolean;
  readonly issued: number;
}

export type Transition<Done, Meta> = (
  state: State<Done, Meta>,
  now: number
) => State<Done, Meta>;

export type Work<Done> =
  | { readonly kind: "decide"; readonly settle: Effect.Effect<void> }
  | {
      readonly kind: "transform";
      readonly id: string;
      readonly group: number;
      readonly file: File;
    }
  | { readonly kind: "preview"; readonly id: string; readonly file: File }
  | { readonly kind: "authorize"; readonly batch: number }
  | { readonly kind: "wake"; readonly id: string; readonly due: number }
  | {
      readonly kind: "send";
      readonly id: string;
      readonly run: number;
      readonly plan: Plan<Done>;
    };

export interface Picked {
  readonly kind: "local";
  readonly file: File;
  readonly relativePath: string | null;
}

export type Added<Done, Meta> =
  | Picked
  | { readonly kind: "saved"; readonly view: CompletedFile<Done, Meta> };

export interface Incoming<Meta> extends Omit<Picked, "kind"> {
  readonly id: string;
  readonly meta: Partial<Meta>;
  readonly picked: string;
}

export interface Arrival<Done, Meta> {
  readonly add: number;
  readonly incoming: readonly Incoming<Meta>[];
  readonly saved: readonly CompletedFile<Done, Meta>[];
  readonly duplicates: readonly Pick<Incoming<Meta>, "file" | "id">[];
}

export const initial = <Done, Meta>(): State<Done, Meta> => ({
  awaiting: false,
  deciding: [],
  files: [],
  issued: 0,
  rejections: [],
});

export const defaultMessages: Messages = {
  count: ({ file, maxFiles }) =>
    `${file.name} was left out. This upload takes at most ${maxFiles} ${maxFiles === 1 ? "file" : "files"}.`,
  duplicate: ({ file }) => `${file.name} is already in the list.`,
  size: ({ file, maxSize, size }) => {
    const [sizeText, limitText] = sizeTexts(size, maxSize);

    return `${file.name} is ${sizeText}. The limit is ${limitText}.`;
  },
  type: ({ accept, file }) =>
    `${file.name} is not an accepted type. Accepted types: ${accept.join(", ")}.`,
};

const pathOf = (path: string) =>
  Predicate.isString(path) ? Result.getOrNull(pathInFolder(path)) : null;

export const addedOf = <Done, Meta>(
  entry: File | DroppedFile | SavedFile<Done, Meta>
): Added<Done, Meta> => {
  if ("arrayBuffer" in entry) {
    return {
      file: entry,
      kind: "local",
      relativePath:
        Predicate.hasProperty(entry, "webkitRelativePath") &&
        Predicate.isString(entry.webkitRelativePath)
          ? pathOf(entry.webkitRelativePath)
          : null,
    };
  }

  if (!("result" in entry)) {
    return {
      file: entry.file,
      kind: "local",
      relativePath: pathOf(entry.relativePath),
    };
  }

  const { id, meta = {}, name, preview = null, result, size, type } = entry;
  const { relativePath = null } = entry;

  return {
    kind: "saved",
    view: {
      editable: true,
      id,
      meta,
      name,
      preview,
      relativePath: relativePath === null ? null : pathOf(relativePath),
      result,
      size,
      status: "complete",
      type,
    },
  };
};

const fingerprintOf = ({ file, relativePath }: Picked) =>
  JSON.stringify([file.name, file.size, file.lastModified, relativePath]);

export const screen = <Done, Meta, Entry extends Picked>(
  state: State<Done, Meta>,
  picks: readonly Entry[],
  replacing: boolean
) => {
  const present = new Set(
    replacing
      ? []
      : state.files.flatMap(({ picked, view }) =>
          picked === null || view.status === "canceled" ? [] : [picked]
        )
  );

  return Array.partition(picks, (pick) => {
    const picked = fingerprintOf(pick);

    if (present.has(picked)) {
      return Result.fail(pick);
    }

    present.add(picked);

    return Result.succeed({ ...pick, picked });
  });
};

export const localViews = <Done, Meta>(state: State<Done, Meta>) =>
  state.files.flatMap(({ source, view }) =>
    source.kind === "local" ? [{ file: source.file, view }] : []
  );

const unseen = <Done, Meta>(
  state: State<Done, Meta>,
  saved: readonly CompletedFile<Done, Meta>[]
) => {
  const known = new Set(state.files.map(({ view }) => view.id));

  return saved.filter((view) => {
    const fresh = !known.has(view.id);

    known.add(view.id);

    return fresh;
  });
};

const baseOf = <Done, Meta>({
  id,
  meta,
  name,
  preview,
  relativePath,
  size,
  type,
}: View<Done, Meta>): FileBase<Meta> => ({
  id,
  meta,
  name,
  preview,
  relativePath,
  size,
  type,
});

const rejectionOf = (
  { accept }: Restrictions,
  messages: Messages,
  { file, id }: Pick<Incoming<unknown>, "file" | "id">,
  rejection: FileRejection
): Rejection => {
  if (rejection.reason === "size") {
    const size = {
      file,
      id,
      maxSize: rejection.maxSize,
      reason: "size" as const,
      size: file.size,
    };

    return { ...size, message: messages.size(size) };
  }

  const type = {
    accept,
    file,
    id,
    reason: "type" as const,
  };

  return { ...type, message: messages.type(type) };
};

const checked = (
  checks: readonly Restrictions[],
  messages: Messages,
  entry: Pick<Incoming<unknown>, "file" | "id">
): Result.Result<void, Rejection> => {
  for (const restrictions of checks) {
    const result = restrictions.check(entry.file);

    if (Result.isFailure(result)) {
      return Result.fail(
        rejectionOf(restrictions, messages, entry, result.failure)
      );
    }
  }

  return Result.void;
};

export interface Admission {
  readonly checks: readonly Restrictions[];
  readonly maxFiles: number | null;
  readonly messages: Messages;
  readonly transforms: boolean;
  readonly sends: boolean;
  readonly previews: boolean;
}

const edit = <Done, Meta>(
  state: State<Done, Meta>,
  matches: (tracked: Tracked<Done, Meta>) => boolean,
  to: (tracked: Tracked<Done, Meta>) => Tracked<Done, Meta>
): State<Done, Meta> => {
  const files = state.files.map((tracked) =>
    matches(tracked) ? to(tracked) : tracked
  );

  return files.some((tracked, index) => tracked !== state.files[index])
    ? { ...state, files }
    : state;
};

const progressAt = (
  loaded: number,
  total: number,
  bytesPerSecond: number
): Progress => ({
  bytesPerSecond,
  eta: bytesPerSecond > 0 ? (total - loaded) / bytesPerSecond : null,
  loaded,
  percent: total === 0 ? 0 : Math.floor((loaded * 100) / total),
  total,
});

const viewOf = <Done, Meta>(
  base: FileBase<Meta>,
  phase: Phase<Done>
): View<Done, Meta> => {
  switch (phase.at) {
    case "preparing":
    case "idle":
    case "canceled": {
      return { ...base, editable: true, status: phase.at };
    }

    case "authorizing":
    case "ready":
    case "backoff": {
      return phase.progress === null
        ? { ...base, editable: false, status: "queued" }
        : {
            ...base,
            editable: false,
            progress: phase.progress,
            status: "uploading",
          };
    }

    case "sending": {
      return {
        ...base,
        editable: false,
        progress: phase.progress,
        status: "uploading",
      };
    }

    case "paused": {
      return {
        ...base,
        editable: true,
        progress: phase.progress ?? progressAt(0, base.size, 0),
        status: "paused",
      };
    }

    case "complete": {
      return {
        ...base,
        editable: true,
        result: phase.result,
        status: "complete",
      };
    }

    case "failed": {
      return {
        ...base,
        attempts: phase.attempts,
        editable: true,
        error: phase.error,
        status: "failed",
      };
    }

    default: {
      return absurd(phase);
    }
  }
};

const sameShown = <Done, Meta>(
  next: View<Done, Meta>,
  previous: View<Done, Meta>
) =>
  next.status === "uploading"
    ? previous.status === "uploading" && next.progress === previous.progress
    : next.status === "queued" && previous.status === "queued";

const at = <Done, Meta>(
  tracked: Tracked<Done, Meta>,
  phase: Phase<Done>
): Tracked<Done, Meta> => {
  const view = viewOf(baseOf(tracked.view), phase);

  return {
    ...tracked,
    phase,
    view: sameShown(view, tracked.view) ? tracked.view : view,
  };
};

const shift = <Done, Meta>(
  state: State<Done, Meta>,
  phaseOf: (tracked: Tracked<Done, Meta>) => Phase<Done> | null
): State<Done, Meta> => {
  const files = state.files.map((tracked) => {
    const phase = phaseOf(tracked);

    return phase === null ? tracked : at(tracked, phase);
  });

  return files.some((tracked, index) => tracked !== state.files[index])
    ? { ...state, files }
    : state;
};

const among =
  (ids: ReadonlySet<string> | null, statuses: readonly Status[]) =>
  <Done, Meta>({ view }: Tracked<Done, Meta>) =>
    (ids === null || ids.has(view.id)) && statuses.includes(view.status);

const sendsOnceReady = <Done, Meta>(
  { awaiting }: State<Done, Meta>,
  { phase }: Tracked<Done, Meta>
) => phase.at === "idle" && (phase.sendsWith !== null || awaiting);

const underway =
  <Done, Meta>(
    state: State<Done, Meta>,
    ids: ReadonlySet<string> | null,
    statuses: readonly Status[]
  ) =>
  (tracked: Tracked<Done, Meta>) =>
    among(ids, statuses)(tracked) ||
    (among(ids, ["idle"])(tracked) && sendsOnceReady(state, tracked));

const resting = { at: "idle", sendsWith: null } as const;

const canceled = { at: "canceled" } as const;

const listing = <Done, Meta>(
  state: State<Done, Meta>,
  { checks, messages, previews, sends, transforms, ...admission }: Admission,
  { duplicates, incoming, saved }: Arrival<Done, Meta>
): State<Done, Meta> => {
  const fresh = unseen(state, saved);

  if (
    incoming.length === 0 &&
    duplicates.length === 0 &&
    saved.length > 0 &&
    fresh.length === 0
  ) {
    return state;
  }

  const maxFiles = admission.maxFiles ?? Number.POSITIVE_INFINITY;

  const [passed, refused] = Array.partition(incoming, (entry) =>
    checked(checks, messages, entry).pipe(Result.map(() => entry))
  );

  const slots =
    maxFiles === 1
      ? 1
      : Math.max(0, maxFiles - state.files.length - fresh.length);

  const accepted = passed.slice(0, slots);

  const overflow = passed.slice(slots).map(({ file, id }): Rejection => {
    const count = {
      file,
      id,
      maxFiles,
      reason: "count" as const,
    };

    return { ...count, message: messages.count(count) };
  });

  const kept = maxFiles === 1 && accepted.length > 0 ? [] : fresh;
  const restored = maxFiles === 1 ? kept.slice(-1) : kept;
  const replace = maxFiles === 1 && accepted.length + restored.length > 0;
  const group = state.issued;

  return {
    ...state,
    files: [
      ...(replace ? [] : state.files),
      ...restored.map((view): Tracked<Done, Meta> => ({
        phase: { at: "complete", result: view.result },
        picked: null,
        previewing: null,
        source: { kind: "saved" },
        transformed: true,
        view,
      })),
      ...accepted.map(
        ({ file, id, meta, picked, relativePath }): Tracked<Done, Meta> => ({
          phase: transforms
            ? { at: "preparing", group, sends }
            : { at: "idle", sendsWith: sends ? group : null },
          picked,
          previewing: previews && file.type.startsWith("image/") ? file : null,
          source: { file, kind: "local" },
          transformed: !transforms,
          view: {
            editable: true,
            id,
            meta,
            name: file.name,
            preview: null,
            relativePath,
            size: file.size,
            status: transforms ? "preparing" : "idle",
            type: file.type,
          },
        })
      ),
    ],
    issued: group + 1,
    rejections: [
      ...duplicates.map(({ file, id }): Rejection => {
        const duplicate = { file, id, reason: "duplicate" as const };

        return { ...duplicate, message: messages.duplicate(duplicate) };
      }),
      ...refused,
      ...overflow,
    ],
  };
};

export const admit = <Done, Meta>(
  state: State<Done, Meta>,
  admission: Admission,
  arrival: Arrival<Done, Meta>
): State<Done, Meta> => {
  const next = listing(state, admission, arrival);

  const arrived = new Set(
    [...arrival.incoming, ...arrival.saved].map(({ id }) => id)
  );

  const supersedes =
    admission.maxFiles === 1 &&
    next !== state &&
    next.files.some(({ view }) => arrived.has(view.id));

  const deciding = next.deciding.filter(({ add }) =>
    supersedes ? add > arrival.add : add !== arrival.add
  );

  return deciding.length === next.deciding.length
    ? next
    : { ...next, deciding };
};

export const decide = <Done, Meta>(
  state: State<Done, Meta>,
  pending: Deciding
): State<Done, Meta> => ({
  ...state,
  deciding: [...state.deciding, pending],
});

export const decided = <Done, Meta>(
  state: State<Done, Meta>,
  add: number
): State<Done, Meta> =>
  state.deciding.some((pending) => pending.add === add)
    ? {
        ...state,
        deciding: state.deciding.filter((pending) => pending.add !== add),
      }
    : state;

export const prepared = <Done, Meta>(
  state: State<Done, Meta>,
  restrictions: Restrictions,
  messages: Messages,
  { group, id }: { readonly id: string; readonly group: number },
  file: File
): State<Done, Meta> => {
  const target = state.files.find(
    ({ phase, view }) =>
      view.id === id && phase.at === "preparing" && phase.group === group
  );

  if (target === undefined || target.phase.at !== "preparing") {
    return state;
  }

  const { sends } = target.phase;

  return Result.match(checked([restrictions], messages, { file, id }), {
    onFailure: (rejection) => ({
      ...state,
      files: state.files.filter((tracked) => tracked !== target),
      rejections: [...state.rejections, rejection],
    }),
    onSuccess: () =>
      edit(
        state,
        (tracked) => tracked === target,
        (tracked) =>
          at(
            {
              ...tracked,
              source: { file, kind: "local" },
              transformed: true,
              view: {
                ...tracked.view,
                name: file.name,
                size: file.size,
                type: file.type,
              },
            },
            { at: "idle", sendsWith: sends ? group : null }
          )
      ),
  });
};

export const unprepared = <Done, Meta>(
  state: State<Done, Meta>,
  { group, id }: { readonly id: string; readonly group: number },
  error: UploadError
): State<Done, Meta> =>
  shift(state, ({ phase, view }) =>
    view.id === id && phase.at === "preparing" && phase.group === group
      ? { at: "failed", attempts: 0, error }
      : null
  );

const batched = <Done, Meta>(
  state: State<Done, Meta>,
  matches: (tracked: Tracked<Done, Meta>) => boolean
): State<Done, Meta> => {
  const batch = state.issued;

  const next = shift(state, (tracked) =>
    tracked.transformed && matches(tracked)
      ? {
          at: "authorizing",
          batch,
          progress:
            tracked.phase.at === "paused" ? tracked.phase.progress : null,
        }
      : null
  );

  return next === state ? state : { ...next, issued: batch + 1 };
};

export const resume = <Done, Meta>(
  state: State<Done, Meta>,
  ids: ReadonlySet<string> | null
): State<Done, Meta> => batched(state, among(ids, ["paused"]));

export const retryFailed = <Done, Meta>(
  state: State<Done, Meta>
): State<Done, Meta> =>
  batched(state, ({ phase }) => phase.at === "failed" && phase.error.retryable);

export const retry = <Done, Meta>(
  state: State<Done, Meta>,
  id: string
): State<Done, Meta> => {
  const stopped = among(new Set([id]), ["failed", "canceled"]);
  const group = state.issued;

  const next = shift(state, (tracked) =>
    !tracked.transformed && stopped(tracked)
      ? { at: "preparing", group, sends: true }
      : null
  );

  return next === state
    ? batched(state, stopped)
    : { ...next, issued: group + 1 };
};

export const requestUpload = <Done, Meta>(
  state: State<Done, Meta>
): State<Done, Meta> => (state.awaiting ? state : { ...state, awaiting: true });

export const unqueue = <Done, Meta>(
  state: State<Done, Meta>,
  batch: number
): State<Done, Meta> =>
  shift(state, ({ phase }) =>
    phase.at === "authorizing" && phase.batch === batch ? resting : null
  );

export const refuseBatch = <Done, Meta>(
  state: State<Done, Meta>,
  batch: number,
  error: UploadError,
  attempts: number
): State<Done, Meta> =>
  shift(state, ({ phase }) =>
    phase.at === "authorizing" && phase.batch === batch
      ? { at: "failed", attempts, error }
      : null
  );

export const planned = <Done, Meta>(
  state: State<Done, Meta>,
  batch: number,
  plans: ReadonlyMap<string, Plan<Done>>
): State<Done, Meta> =>
  shift(state, ({ phase, view }) => {
    if (phase.at !== "authorizing" || phase.batch !== batch) {
      return null;
    }

    const plan = plans.get(view.id);

    return plan === undefined
      ? resting
      : { at: "ready", attempts: 0, plan, progress: phase.progress };
  });

const frozen = (progress: Progress): Progress =>
  progress.bytesPerSecond === 0
    ? progress
    : { ...progress, bytesPerSecond: 0, eta: null };

const progressOf = (
  loaded: number,
  total: number,
  sent: number,
  elapsed: number
) =>
  progressAt(
    loaded,
    total,
    elapsed > 0 ? Math.round((sent * 1000) / elapsed) : 0
  );

export const sendPrefix = (id: string) => `send:${id}:`;

const sentWithGroup = <Done, Meta>(
  state: State<Done, Meta>
): State<Done, Meta> => {
  const preparing = new Set(
    state.files.flatMap(({ phase }) =>
      phase.at === "preparing" ? [phase.group] : []
    )
  );

  return shift(state, ({ phase }) =>
    phase.at === "idle" &&
    phase.sendsWith !== null &&
    !preparing.has(phase.sendsWith)
      ? { at: "authorizing", batch: phase.sendsWith, progress: null }
      : null
  );
};

const sentOnRequest = <Done, Meta>(
  state: State<Done, Meta>
): State<Done, Meta> =>
  !state.awaiting ||
  state.deciding.length > 0 ||
  state.files.some(({ phase }) => phase.at === "preparing")
    ? state
    : { ...batched(state, among(null, ["idle", "failed"])), awaiting: false };

export const pump = <Done, Meta>(
  state: State<Done, Meta>,
  concurrency: number,
  now: number
): State<Done, Meta> => {
  const sending = state.files.filter(
    ({ phase }) => phase.at === "sending"
  ).length;

  const starting = new Map(
    state.files
      .filter(({ phase }) => phase.at === "ready")
      .slice(0, Math.max(0, concurrency - sending))
      .map((tracked, index) => [tracked, state.issued + index] as const)
  );

  const next = shift(state, (tracked) => {
    const run = starting.get(tracked);

    return run === undefined || tracked.phase.at !== "ready"
      ? null
      : {
          at: "sending",
          attempts: tracked.phase.attempts + 1,
          plan: tracked.phase.plan,
          progress:
            tracked.phase.progress ?? progressOf(0, tracked.view.size, 0, 0),
          run,
          started: now,
        };
  });

  return next === state
    ? state
    : { ...next, issued: state.issued + starting.size };
};

export const dispatch = <Done, Meta>(
  state: State<Done, Meta>
): State<Done, Meta> => sentOnRequest(sentWithGroup(state));

export interface Transfer {
  readonly from: number;
  readonly loaded: number;
}

export const progressed = <Done, Meta>(
  state: State<Done, Meta>,
  transfers: ReadonlyMap<number, Transfer>,
  now: number
): State<Done, Meta> =>
  shift(state, ({ phase, view }) => {
    if (phase.at !== "sending") {
      return null;
    }

    const transfer = transfers.get(phase.run);

    return transfer === undefined || transfer.loaded === phase.progress.loaded
      ? null
      : {
          ...phase,
          progress: progressOf(
            transfer.loaded,
            view.size,
            transfer.loaded - transfer.from,
            now - phase.started
          ),
        };
  });

export const complete = <Done, Meta>(
  state: State<Done, Meta>,
  run: number,
  result: Done
): State<Done, Meta> =>
  shift(state, ({ phase }) =>
    phase.at === "sending" && phase.run === run
      ? { at: "complete", result }
      : null
  );

export const fail = <Done, Meta>(
  state: State<Done, Meta>,
  run: number,
  error: UploadError,
  { attempts, now }: { readonly attempts: number; readonly now: number }
): State<Done, Meta> =>
  shift(state, ({ phase }) => {
    if (phase.at !== "sending" || phase.run !== run) {
      return null;
    }

    return error.retryable && phase.attempts < attempts
      ? {
          at: "backoff",
          attempts: phase.attempts,
          due: now + backoffMillis(phase.attempts),
          plan: phase.plan,
          progress: frozen(phase.progress),
        }
      : { at: "failed", attempts: phase.attempts, error };
  });

export const backedOff = <Done, Meta>(
  state: State<Done, Meta>,
  id: string,
  due: number
): State<Done, Meta> =>
  shift(state, ({ phase, view }) =>
    view.id === id && phase.at === "backoff" && phase.due === due
      ? {
          at: "ready",
          attempts: phase.attempts,
          plan: phase.plan,
          progress: phase.progress,
        }
      : null
  );

export const pause = <Done, Meta>(
  state: State<Done, Meta>,
  ids: ReadonlySet<string> | null
): State<Done, Meta> => {
  const active = underway(state, ids, ["queued", "uploading"]);

  return shift(state, (tracked) => {
    if (!active(tracked)) {
      return null;
    }

    return {
      at: "paused",
      progress:
        tracked.view.status === "uploading"
          ? frozen(tracked.view.progress)
          : null,
    };
  });
};

export const cancel = <Done, Meta>(
  state: State<Done, Meta>,
  ids: ReadonlySet<string> | null
): State<Done, Meta> => {
  const stopping = underway(state, ids, [
    "preparing",
    "queued",
    "uploading",
    "paused",
  ]);

  return shift(state, (tracked) => (stopping(tracked) ? canceled : null));
};

const open = among(null, [
  "idle",
  "preparing",
  "queued",
  "uploading",
  "paused",
]);

export const abandon = <Done, Meta>(
  state: State<Done, Meta>
): State<Done, Meta> => {
  const stopped = shift(state, (tracked) => (open(tracked) ? canceled : null));

  return stopped.awaiting || stopped.deciding.length > 0
    ? { ...stopped, awaiting: false, deciding: [] }
    : stopped;
};

export const remove = <Done, Meta>(
  state: State<Done, Meta>,
  id: string
): State<Done, Meta> =>
  state.files.some(({ view }) => view.id === id)
    ? { ...state, files: state.files.filter(({ view }) => view.id !== id) }
    : state;

export const previewed = <Done, Meta>(
  state: State<Done, Meta>,
  id: string,
  url: string | null
): State<Done, Meta> =>
  edit(
    state,
    ({ previewing, view }) => view.id === id && previewing !== null,
    (tracked) => ({
      ...tracked,
      previewing: null,
      view:
        url === null || tracked.view.preview !== null
          ? tracked.view
          : { ...tracked.view, preview: url },
    })
  );

export const previewsOf = <Done, Meta>(
  state: State<Done, Meta>
): ReadonlySet<string> =>
  new Set(localViews(state).flatMap(({ view }) => view.preview ?? []));

export const setMeta = <Done, Meta>(
  state: State<Done, Meta>,
  id: string,
  meta: Partial<Meta>
): State<Done, Meta> =>
  edit(
    state,
    ({ view }) => view.id === id && view.editable,
    (tracked) => ({
      ...tracked,
      view: { ...tracked.view, meta: { ...tracked.view.meta, ...meta } },
    })
  );

export const dismissRejection = <Done, Meta>(
  state: State<Done, Meta>,
  id?: string
): State<Done, Meta> =>
  state.rejections.some((rejection) => id === undefined || rejection.id === id)
    ? {
        ...state,
        rejections:
          id === undefined
            ? []
            : state.rejections.filter((rejection) => rejection.id !== id),
      }
    : state;

export const reset = <Done, Meta>(
  state: State<Done, Meta>
): State<Done, Meta> =>
  state.files.length === 0 && state.rejections.length === 0
    ? state
    : { ...state, files: [], rejections: [] };

export const worksOf = <Done, Meta>(
  state: State<Done, Meta>
): ReadonlyMap<string, Work<Done>> => {
  const works = new Map<string, Work<Done>>(
    state.deciding.map(({ add, settle }) => [
      `decide:${add}`,
      { kind: "decide", settle },
    ])
  );

  const transforming = new Set<number>();
  let previewing = false;

  for (const { phase, previewing: file, source, view } of state.files) {
    const { id } = view;

    if (file !== null && !previewing) {
      previewing = true;
      works.set(`preview:${id}`, { file, id, kind: "preview" });
    }

    if (
      phase.at === "preparing" &&
      source.kind === "local" &&
      !transforming.has(phase.group)
    ) {
      transforming.add(phase.group);
      works.set(`transform:${id}:${phase.group}`, {
        file: source.file,
        group: phase.group,
        id,
        kind: "transform",
      });
    }

    if (phase.at === "authorizing") {
      works.set(`authorize:${phase.batch}`, {
        batch: phase.batch,
        kind: "authorize",
      });
    }

    if (phase.at === "backoff") {
      works.set(`wake:${id}:${phase.due}`, {
        due: phase.due,
        id,
        kind: "wake",
      });
    }

    if (phase.at === "sending") {
      works.set(`${sendPrefix(id)}${phase.run}`, {
        id,
        kind: "send",
        plan: phase.plan,
        run: phase.run,
      });
    }
  }

  return works;
};

interface Share {
  readonly loaded: number;
  readonly rate: number;
  readonly total: number;
}

const counted = <Done, Meta>(view: View<Done, Meta>): Share => {
  switch (view.status) {
    case "queued": {
      return { loaded: 0, rate: 0, total: view.size };
    }

    case "uploading": {
      return {
        loaded: view.progress.loaded,
        rate: view.progress.bytesPerSecond,
        total: view.size,
      };
    }

    case "paused": {
      return { loaded: view.progress.loaded, rate: 0, total: view.size };
    }

    case "complete": {
      return { loaded: view.size, rate: 0, total: view.size };
    }

    case "idle":
    case "preparing":
    case "failed":
    case "canceled": {
      return { loaded: 0, rate: 0, total: 0 };
    }

    default: {
      return absurd(view);
    }
  }
};

const aggregate = <Done, Meta>(
  views: readonly View<Done, Meta>[]
): Progress => {
  let loaded = 0;
  let total = 0;
  let rate = 0;

  for (const view of views) {
    const part = counted(view);

    loaded += part.loaded;
    total += part.total;
    rate += part.rate;
  }

  return progressAt(loaded, total, rate);
};

const sameProgress = (left: Progress, right: Progress) =>
  left.loaded === right.loaded &&
  left.total === right.total &&
  left.bytesPerSecond === right.bytesPerSecond &&
  left.eta === right.eta;

const statusOf = <Done, Meta>(
  state: State<Done, Meta>
): Snapshot<Done, Meta>["status"] => {
  const { awaiting, deciding, files } = state;
  const kept = files.filter(({ view }) => view.status !== "canceled");

  const sending = (tracked: Tracked<Done, Meta>) =>
    tracked.view.status === "queued" ||
    tracked.view.status === "uploading" ||
    (tracked.phase.at === "preparing" && (tracked.phase.sends || awaiting)) ||
    sendsOnceReady(state, tracked);

  if (kept.some(sending)) {
    return "uploading";
  }

  if (kept.some(({ view }) => view.status === "paused")) {
    return "paused";
  }

  if (
    kept.length === 0 ||
    deciding.length > 0 ||
    kept.some(
      ({ view }) => view.status === "idle" || view.status === "preparing"
    )
  ) {
    return "idle";
  }

  return kept.some(({ view }) => view.status === "failed")
    ? "error"
    : "success";
};

const failedOf = <Done, Meta>(
  views: readonly View<Done, Meta>[],
  previous: Snapshot<Done, Meta> | null
): Snapshot<Done, Meta>["failed"] => {
  const failed = views.flatMap((view) =>
    view.status === "failed" ? [view] : []
  );

  return previous !== null &&
    previous.failed.length === failed.length &&
    previous.failed.every((view, index) => view === failed[index])
    ? previous.failed
    : failed;
};

export const sameView = <Done, Meta>(
  left: State<Done, Meta>,
  right: State<Done, Meta>
) =>
  left.files.length === right.files.length &&
  left.files.every(({ view }, index) => view === right.files[index]?.view) &&
  left.rejections === right.rejections &&
  statusOf(left) === statusOf(right);

export interface Declared {
  readonly accept: readonly string[];
  readonly maxFiles: number | null;
  readonly resumable: boolean;
}

export const snapshotOf = <Done, Meta>(
  state: State<Done, Meta>,
  previous: Snapshot<Done, Meta> | null,
  { accept, maxFiles, resumable }: Declared
): Snapshot<Done, Meta> => {
  const files = state.files.map(({ view }) => view);
  const progress = aggregate(localViews(state).map(({ view }) => view));

  return {
    accept,
    failed: failedOf(files, previous),
    files,
    maxFiles,
    progress:
      previous !== null && sameProgress(previous.progress, progress)
        ? previous.progress
        : progress,
    rejections: state.rejections,
    resumable,
    status: statusOf(state),
  };
};

const extensions = new Map([
  ["application/pdf", ".pdf"],
  ["audio/mpeg", ".mp3"],
  ["audio/wav", ".wav"],
  ["image/avif", ".avif"],
  ["image/gif", ".gif"],
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/svg+xml", ".svg"],
  ["image/webp", ".webp"],
  ["text/plain", ".txt"],
  ["video/mp4", ".mp4"],
]);

export const asFile = (previous: File, output: File | Blob): File => {
  if (output instanceof File) {
    return output;
  }

  const stem = previous.name.replace(/\.[^.]*$/u, "");

  const ext = extensions.get(
    (output.type.split(";", 1)[0] ?? "").trim().toLowerCase()
  );

  return new File(
    [output],
    ext === undefined ? previous.name : `${stem}${ext}`,
    { type: output.type }
  );
};
