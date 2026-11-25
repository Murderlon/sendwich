import * as Array from "effect/Array";
import { absurd } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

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

export interface Tracked<Done, Meta> {
  readonly view: View<Done, Meta>;
  readonly source: Source;
  readonly transformed: boolean;
  readonly bound: boolean;
  readonly picked: string | null;
  readonly plan: Plan<Done> | null;
  readonly started: number;
  readonly attempts: number;
  readonly due: number;
}

export interface State<Done, Meta> {
  readonly files: readonly Tracked<Done, Meta>[];
  readonly rejections: readonly Rejection[];
  readonly awaiting: number;
  readonly deciding: number;
}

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

export interface Started<Done> {
  readonly id: string;
  readonly plan: Plan<Done>;
}

export const initial = <Done, Meta>(): State<Done, Meta> => ({
  awaiting: 0,
  deciding: 0,
  files: [],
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

const decodePath = Schema.decodeOption(pathInFolder);

const pathOf = (path: string) => Option.getOrNull(decodePath(path));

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
  readonly status: "idle" | "preparing";
  readonly bound: boolean;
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

const among =
  (ids: ReadonlySet<string> | null, statuses: readonly Status[]) =>
  <Done, Meta>({ view }: Tracked<Done, Meta>) =>
    (ids === null || ids.has(view.id)) && statuses.includes(view.status);

const moveTo =
  (status: "idle" | "preparing" | "queued" | "canceled") =>
  <Done, Meta>(tracked: Tracked<Done, Meta>): Tracked<Done, Meta> => ({
    ...tracked,
    attempts: 0,
    bound: false,
    due: 0,
    plan: null,
    view: { ...baseOf(tracked.view), status },
  });

export const admit = <Done, Meta>(
  state: State<Done, Meta>,
  { bound, checks, messages, status, ...admission }: Admission,
  incoming: readonly Incoming<Meta>[],
  saved: readonly CompletedFile<Done, Meta>[],
  duplicates: readonly Pick<Incoming<Meta>, "file" | "id">[]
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

  return {
    ...state,
    files: [
      ...(replace ? [] : state.files),
      ...restored.map((view): Tracked<Done, Meta> => ({
        attempts: 0,
        bound: false,
        due: 0,
        picked: null,
        plan: null,
        source: { kind: "saved" },
        started: 0,
        transformed: true,
        view,
      })),
      ...accepted.map(
        ({ file, id, meta, picked, relativePath }): Tracked<Done, Meta> => ({
          attempts: 0,
          bound,
          due: 0,
          picked,
          plan: null,
          source: { file, kind: "local" },
          started: 0,
          transformed: status === "idle",
          view: {
            id,
            meta,
            name: file.name,
            preview: null,
            relativePath,
            size: file.size,
            status,
            type: file.type,
          },
        })
      ),
    ],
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

export const prepared = <Done, Meta>(
  state: State<Done, Meta>,
  restrictions: Restrictions,
  messages: Messages,
  id: string,
  file: File
): State<Done, Meta> =>
  Option.match(
    Array.findFirst(state.files, among(new Set([id]), ["preparing"])),
    {
      onNone: () => state,
      onSome: (target) =>
        Result.match(checked([restrictions], messages, { file, id }), {
          onFailure: (rejection) => ({
            ...state,
            files: state.files.filter((tracked) => tracked !== target),
            rejections: [...state.rejections, rejection],
          }),
          onSuccess: () =>
            edit(
              state,
              (tracked) => tracked === target,
              (tracked) => ({
                ...tracked,
                source: { file, kind: "local" },
                transformed: true,
                view: {
                  ...baseOf(tracked.view),
                  name: file.name,
                  size: file.size,
                  status: "idle",
                  type: file.type,
                },
              })
            ),
        }),
    }
  );

export const movable =
  (ids: ReadonlySet<string>, from: readonly Status[]) =>
  <Done, Meta>(tracked: Tracked<Done, Meta>) =>
    tracked.transformed && among(ids, from)(tracked);

export const queue = <Done, Meta>(
  state: State<Done, Meta>,
  ids: ReadonlySet<string>,
  from: readonly Status[]
): State<Done, Meta> => edit(state, movable(ids, from), moveTo("queued"));

export const unqueue = <Done, Meta>(
  state: State<Done, Meta>,
  ids: ReadonlySet<string>
): State<Done, Meta> =>
  edit(
    state,
    (tracked) => among(ids, ["queued"])(tracked) && tracked.plan === null,
    moveTo("idle")
  );

export const refuseBatch = <Done, Meta>(
  state: State<Done, Meta>,
  ids: ReadonlySet<string>,
  error: UploadError,
  attempts: number
): State<Done, Meta> =>
  edit(
    state,
    (tracked) => among(ids, ["queued"])(tracked) && tracked.plan === null,
    (tracked) => ({
      ...tracked,
      view: { ...baseOf(tracked.view), attempts, error, status: "failed" },
    })
  );

export const planned = <Done, Meta>(
  state: State<Done, Meta>,
  plans: ReadonlyMap<string, Plan<Done>>
): State<Done, Meta> =>
  edit(
    state,
    (tracked) =>
      among(new Set(plans.keys()), ["queued"])(tracked) &&
      tracked.plan === null,
    (tracked) => ({ ...tracked, plan: plans.get(tracked.view.id) ?? null })
  );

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

const progressOf = (loaded: number, total: number, elapsed: number) =>
  progressAt(
    loaded,
    total,
    elapsed > 0 ? Math.round((loaded * 1000) / elapsed) : 0
  );

export const pump = <Done, Meta>(
  state: State<Done, Meta>,
  concurrency: number,
  now: number
): readonly [State<Done, Meta>, readonly Started<Done>[]] => {
  const uploading = state.files.filter(
    ({ view }) => view.status === "uploading"
  ).length;

  const starting = new Set(
    state.files
      .filter(
        ({ due, plan, view }) =>
          view.status === "queued" && plan !== null && due === 0
      )
      .slice(0, Math.max(0, concurrency - uploading))
  );

  return [
    edit(
      state,
      (tracked) => starting.has(tracked),
      (tracked) => ({
        ...tracked,
        attempts: tracked.attempts + 1,
        started: now,
        view: {
          ...baseOf(tracked.view),
          progress: progressOf(0, tracked.view.size, 0),
          status: "uploading",
        },
      })
    ),
    [...starting].flatMap(({ plan, view }) =>
      plan === null ? [] : [{ id: view.id, plan }]
    ),
  ];
};

export const progressed = <Done, Meta>(
  state: State<Done, Meta>,
  loaded: ReadonlyMap<string, number>,
  now: number
): State<Done, Meta> =>
  edit(
    state,
    ({ view }) =>
      view.status === "uploading" &&
      (loaded.get(view.id) ?? 0) !== view.progress.loaded,
    (tracked) => ({
      ...tracked,
      view: {
        ...baseOf(tracked.view),
        progress: progressOf(
          loaded.get(tracked.view.id) ?? 0,
          tracked.view.size,
          now - tracked.started
        ),
        status: "uploading",
      },
    })
  );

export const complete = <Done, Meta>(
  state: State<Done, Meta>,
  id: string,
  result: Done
): State<Done, Meta> =>
  edit(state, among(new Set([id]), ["uploading"]), (tracked) => ({
    ...tracked,
    plan: null,
    view: { ...baseOf(tracked.view), result, status: "complete" },
  }));

export const fail = <Done, Meta>(
  state: State<Done, Meta>,
  id: string,
  error: UploadError,
  { attempts, now }: { readonly attempts: number; readonly now: number }
): State<Done, Meta> =>
  edit(state, among(new Set([id]), ["preparing", "uploading"]), (tracked) =>
    tracked.view.status === "uploading" &&
    error.retryable &&
    tracked.attempts < attempts
      ? {
          ...tracked,
          due: now + backoffMillis(tracked.attempts),
          view: { ...baseOf(tracked.view), status: "queued" },
        }
      : {
          ...tracked,
          plan: null,
          view: {
            ...baseOf(tracked.view),
            attempts: tracked.attempts,
            error,
            status: "failed",
          },
        }
  );

export const backedOff = <Done, Meta>(
  state: State<Done, Meta>,
  id: string,
  due: number
): State<Done, Meta> =>
  edit(
    state,
    (tracked) =>
      among(new Set([id]), ["queued"])(tracked) && tracked.due === due,
    (tracked) => ({ ...tracked, due: 0 })
  );

export const reprepare = <Done, Meta>(
  state: State<Done, Meta>,
  id: string
): State<Done, Meta> =>
  edit(
    state,
    (tracked) =>
      among(new Set([id]), ["canceled", "failed"])(tracked) &&
      !tracked.transformed,
    (tracked) => ({ ...moveTo("preparing")(tracked), bound: true })
  );

export const awaitUpload = <Done, Meta>(
  state: State<Done, Meta>
): State<Done, Meta> => ({ ...state, awaiting: state.awaiting + 1 });

export const stopAwaiting = <Done, Meta>(
  state: State<Done, Meta>
): State<Done, Meta> => ({ ...state, awaiting: state.awaiting - 1 });

export const awaitDecision = <Done, Meta>(
  state: State<Done, Meta>
): State<Done, Meta> => ({ ...state, deciding: state.deciding + 1 });

export const stopDeciding = <Done, Meta>(
  state: State<Done, Meta>
): State<Done, Meta> => ({ ...state, deciding: state.deciding - 1 });

const pausedProgress = <Done, Meta>(view: View<Done, Meta>): Progress =>
  view.status === "uploading"
    ? { ...view.progress, bytesPerSecond: 0, eta: null }
    : progressAt(0, view.size, 0);

export const pause = <Done, Meta>(
  state: State<Done, Meta>,
  ids: ReadonlySet<string> | null
): State<Done, Meta> =>
  edit(state, among(ids, ["queued", "uploading"]), (tracked) => ({
    ...tracked,
    attempts: 0,
    bound: false,
    due: 0,
    plan: null,
    view: {
      ...baseOf(tracked.view),
      progress: pausedProgress(tracked.view),
      status: "paused",
    },
  }));

export const cancel = <Done, Meta>(
  state: State<Done, Meta>,
  ids: ReadonlySet<string> | null
): State<Done, Meta> =>
  edit(
    state,
    among(ids, ["preparing", "queued", "uploading", "paused"]),
    moveTo("canceled")
  );

export const abandon = <Done, Meta>(
  state: State<Done, Meta>
): State<Done, Meta> =>
  edit(
    state,
    among(null, ["idle", "preparing", "queued", "uploading", "paused"]),
    moveTo("canceled")
  );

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
  url: string
): State<Done, Meta> =>
  edit(
    state,
    ({ source, view }) =>
      source.kind === "local" && view.id === id && view.preview === null,
    (tracked) => ({ ...tracked, view: { ...tracked.view, preview: url } })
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
    ({ view }) =>
      view.id === id && view.status !== "queued" && view.status !== "uploading",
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
    : { ...initial(), awaiting: state.awaiting, deciding: state.deciding };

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

const statusOf = <Done, Meta>({
  awaiting,
  deciding,
  files,
}: State<Done, Meta>): Snapshot<Done, Meta>["status"] => {
  const kept = files.filter(({ view }) => view.status !== "canceled");

  const sending = ({ bound, view }: Tracked<Done, Meta>) =>
    view.status === "queued" ||
    view.status === "uploading" ||
    ((view.status === "preparing" || view.status === "idle") &&
      (bound || awaiting > 0));

  if (kept.some(sending)) {
    return "uploading";
  }

  if (kept.some(({ view }) => view.status === "paused")) {
    return "paused";
  }

  if (
    kept.length === 0 ||
    deciding > 0 ||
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
  left.files === right.files &&
  left.rejections === right.rejections &&
  ((left.awaiting === right.awaiting && left.deciding === right.deciding) ||
    statusOf(left) === statusOf(right));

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
