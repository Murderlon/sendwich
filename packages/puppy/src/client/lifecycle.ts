import * as Array from "effect/Array";
import { absurd } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

import type { FileRejection, RouteConfig } from "#protocol";
import { lookupType } from "#protocol";

import type { Completion, Plan, Policy } from "./strategy.js";
import type {
  FileBase,
  Messages,
  Progress,
  Rejection,
  DroppedFile,
  UploadError,
  UploadFile,
  UploaderSnapshot,
  UploadProof,
} from "./types.js";

export type View<Done, Meta, Proof extends UploadProof> = UploadFile<
  Done,
  Meta,
  Proof
>;

export type Snapshot<Done, Meta, Proof extends UploadProof> = UploaderSnapshot<
  Done,
  Meta,
  Proof
>;

type Status = UploadFile<unknown, unknown>["status"];

export interface Tracked<Done, Meta, Proof extends UploadProof> {
  readonly view: View<Done, Meta, Proof>;
  readonly file: File;
  readonly plan: Plan<Done, Proof> | null;
  readonly started: number;
}

export interface State<Done, Meta, Proof extends UploadProof> {
  readonly policy: Policy | null;
  readonly admitting: readonly string[];
  readonly files: readonly Tracked<Done, Meta, Proof>[];
  readonly rejections: readonly Rejection[];
  readonly error: UploadError<Proof> | null;
}

export interface Added {
  readonly file: File;
  readonly relativePath: string | null;
}

export interface Incoming<Meta> extends Added {
  readonly id: string;
  readonly meta: Partial<Meta>;
}

export interface Started<Done, Proof extends UploadProof> {
  readonly id: string;
  readonly plan: Plan<Done, Proof>;
}

export const initial = <Done, Meta, Proof extends UploadProof>(
  policy: Policy | null
): State<Done, Meta, Proof> => ({
  admitting: [],
  error: null,
  files: [],
  policy,
  rejections: [],
});

export const defaultMessages: Messages = {
  count: ({ file, maxFiles }) =>
    `${file.name} was left out. This upload takes at most ${maxFiles} ${maxFiles === 1 ? "file" : "files"}.`,
  size: ({ file, maxSize, size }) =>
    `${file.name} is ${size} bytes, over the limit of ${maxSize} bytes.`,
  type: ({ accept, file }) =>
    `${file.name} is not an accepted type. Accepted types: ${accept.join(", ")}.`,
};

const active: ReadonlySet<Status> = new Set([
  "preparing",
  "queued",
  "uploading",
]);

const isActive = <Done, Meta, Proof extends UploadProof>(
  view: View<Done, Meta, Proof>
) => active.has(view.status);

const relativePathOf = (file: File): string | null =>
  Predicate.hasProperty(file, "webkitRelativePath") &&
  Predicate.isString(file.webkitRelativePath) &&
  file.webkitRelativePath !== ""
    ? file.webkitRelativePath
    : null;

export const addedOf = (entry: File | DroppedFile): Added =>
  "relativePath" in entry
    ? entry
    : { file: entry, relativePath: relativePathOf(entry) };

const baseOf = <Done, Meta, Proof extends UploadProof>({
  id,
  meta,
  name,
  preview,
  relativePath,
  size,
  type,
}: View<Done, Meta, Proof>): FileBase<Meta> => ({
  id,
  meta,
  name,
  preview,
  relativePath,
  size,
  type,
});

const rejectionOf = (
  config: RouteConfig,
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
    accept: config.accept.map((rule) => rule.pattern),
    file,
    id,
    reason: "type" as const,
  };

  return { ...type, message: messages.type(type) };
};

const edit = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  matches: (tracked: Tracked<Done, Meta, Proof>) => boolean,
  to: (tracked: Tracked<Done, Meta, Proof>) => Tracked<Done, Meta, Proof>
): State<Done, Meta, Proof> => {
  const files = state.files.map((tracked) =>
    matches(tracked) ? to(tracked) : tracked
  );

  return files.some((tracked, index) => tracked !== state.files[index])
    ? { ...state, files }
    : state;
};

const among =
  (ids: ReadonlySet<string> | null, statuses: readonly Status[]) =>
  <Done, Meta, Proof extends UploadProof>({
    view,
  }: Tracked<Done, Meta, Proof>) =>
    (ids === null || ids.has(view.id)) && statuses.includes(view.status);

const moveTo =
  (status: "idle" | "preparing" | "queued" | "canceled") =>
  <Done, Meta, Proof extends UploadProof>(
    tracked: Tracked<Done, Meta, Proof>
  ): Tracked<Done, Meta, Proof> => ({
    ...tracked,
    plan: null,
    view: { ...baseOf(tracked.view), status },
  });

export const pend = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  token: string
): State<Done, Meta, Proof> => ({
  ...state,
  admitting: [...state.admitting, token],
});

export const forget = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  token: string
): State<Done, Meta, Proof> =>
  state.admitting.includes(token)
    ? {
        ...state,
        admitting: state.admitting.filter((pending) => pending !== token),
      }
    : state;

export const failAdd = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  token: string,
  error: UploadError<Proof>
): State<Done, Meta, Proof> =>
  state.admitting.includes(token) ? { ...forget(state, token), error } : state;

export const admit = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  token: string,
  policy: Policy,
  messages: Messages,
  incoming: readonly Incoming<Meta>[],
  checkNow: boolean
): State<Done, Meta, Proof> => {
  if (!state.admitting.includes(token)) {
    return state;
  }

  const { config } = policy;

  const [passed, refused] = checkNow
    ? Array.partition(incoming, (entry) =>
        Result.mapError(policy.check(entry.file), (rejection) =>
          rejectionOf(config, messages, entry, rejection)
        ).pipe(Result.map(() => entry))
      )
    : [incoming, []];

  const slots =
    config.maxFiles === 1
      ? 1
      : Math.max(0, config.maxFiles - state.files.length);

  const accepted = passed.slice(0, slots);

  const overflow = passed.slice(slots).map(({ file, id }): Rejection => {
    const count = {
      file,
      id,
      maxFiles: config.maxFiles,
      reason: "count" as const,
    };

    return { ...count, message: messages.count(count) };
  });

  const replace = config.maxFiles === 1 && accepted.length > 0;

  return {
    ...forget(state, token),
    files: [
      ...(replace ? [] : state.files),
      ...accepted.map(
        ({ file, id, meta, relativePath }): Tracked<Done, Meta, Proof> => ({
          file,
          plan: null,
          started: 0,
          view: {
            id,
            meta,
            name: file.name,
            preview: null,
            relativePath,
            size: file.size,
            status: checkNow ? "idle" : "preparing",
            type: file.type,
          },
        })
      ),
    ],
    rejections: [...refused, ...overflow],
  };
};

export const prepared = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  policy: Policy,
  messages: Messages,
  id: string,
  file: File
): State<Done, Meta, Proof> =>
  Option.match(
    Array.findFirst(state.files, among(new Set([id]), ["preparing"])),
    {
      onNone: () => state,
      onSome: (target) =>
        Result.match(policy.check(file), {
          onFailure: (rejection) => ({
            ...state,
            files: state.files.filter((tracked) => tracked !== target),
            rejections: [
              ...state.rejections,
              rejectionOf(policy.config, messages, { file, id }, rejection),
            ],
          }),
          onSuccess: () =>
            edit(
              state,
              (tracked) => tracked === target,
              (tracked) => ({
                ...tracked,
                file,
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

export const queueable = <Done, Meta, Proof extends UploadProof>(
  view: View<Done, Meta, Proof>
) =>
  view.status === "idle" ||
  (view.status === "failed" && view.error.code !== "transform");

export const queue = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  ids: ReadonlySet<string>
): State<Done, Meta, Proof> => {
  const next = edit(
    state,
    ({ view }) => ids.has(view.id) && queueable(view),
    moveTo("queued")
  );

  return next === state ? state : { ...next, error: null };
};

export const unqueue = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  ids: ReadonlySet<string>
): State<Done, Meta, Proof> =>
  edit(
    state,
    (tracked) => among(ids, ["queued"])(tracked) && tracked.plan === null,
    moveTo("idle")
  );

export const refuseBatch = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  ids: ReadonlySet<string>,
  error: UploadError<Proof>
): State<Done, Meta, Proof> => ({ ...unqueue(state, ids), error });

export const planned = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  plans: ReadonlyMap<string, Plan<Done, Proof>>
): State<Done, Meta, Proof> =>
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

export const pump = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  concurrency: number,
  now: number
): readonly [State<Done, Meta, Proof>, readonly Started<Done, Proof>[]] => {
  const uploading = state.files.filter(
    ({ view }) => view.status === "uploading"
  ).length;

  const starting = new Set(
    state.files
      .filter(({ plan, view }) => view.status === "queued" && plan !== null)
      .slice(0, Math.max(0, concurrency - uploading))
  );

  return [
    edit(
      state,
      (tracked) => starting.has(tracked),
      (tracked) => ({
        ...tracked,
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

export const progressed = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  loaded: ReadonlyMap<string, number>,
  now: number
): State<Done, Meta, Proof> =>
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

export const complete = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  id: string,
  done: Completion<Done, Proof>
): State<Done, Meta, Proof> =>
  edit(state, among(new Set([id]), ["uploading"]), (tracked) => ({
    ...tracked,
    plan: null,
    view: { ...baseOf(tracked.view), ...done, status: "complete" },
  }));

export const fail = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  id: string,
  error: UploadError<Proof>,
  attempts: number
): State<Done, Meta, Proof> =>
  edit(state, among(new Set([id]), ["preparing", "uploading"]), (tracked) => ({
    ...tracked,
    plan: null,
    view: { ...baseOf(tracked.view), attempts, error, status: "failed" },
  }));

export const cancel = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  ids: ReadonlySet<string> | null
): State<Done, Meta, Proof> => {
  const next = edit(
    state,
    among(ids, ["preparing", "queued", "uploading"]),
    moveTo("canceled")
  );

  return ids === null && next.admitting.length > 0
    ? { ...next, admitting: [] }
    : next;
};

export const remove = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  id: string
): State<Done, Meta, Proof> =>
  state.files.some(({ view }) => view.id === id)
    ? { ...state, files: state.files.filter(({ view }) => view.id !== id) }
    : state;

export const previewed = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  id: string,
  url: string
): State<Done, Meta, Proof> =>
  edit(
    state,
    ({ view }) => view.id === id && view.preview === null,
    (tracked) => ({ ...tracked, view: { ...tracked.view, preview: url } })
  );

export const previewsOf = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>
): ReadonlySet<string> =>
  new Set(state.files.flatMap(({ view }) => view.preview ?? []));

export const setMeta = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  id: string,
  meta: Partial<Meta>
): State<Done, Meta, Proof> =>
  edit(
    state,
    ({ view }) => view.id === id,
    (tracked) => ({
      ...tracked,
      view: { ...tracked.view, meta: { ...tracked.view.meta, ...meta } },
    })
  );

export const dismissRejection = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  id?: string
): State<Done, Meta, Proof> =>
  state.rejections.some((rejection) => id === undefined || rejection.id === id)
    ? {
        ...state,
        rejections:
          id === undefined
            ? []
            : state.rejections.filter((rejection) => rejection.id !== id),
      }
    : state;

export const failBatch = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  error: UploadError<Proof>
): State<Done, Meta, Proof> => ({
  ...state,
  error,
});

export const configured = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  policy: Policy
): State<Done, Meta, Proof> => ({
  ...state,
  error: null,
  policy,
});

export const reset = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>
): State<Done, Meta, Proof> =>
  state.files.length === 0 &&
  state.rejections.length === 0 &&
  state.error === null &&
  state.admitting.length === 0
    ? state
    : initial(state.policy);

interface Share {
  readonly loaded: number;
  readonly rate: number;
  readonly total: number;
}

const counted = <Done, Meta, Proof extends UploadProof>(
  view: View<Done, Meta, Proof>
): Share => {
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

const aggregate = <Done, Meta, Proof extends UploadProof>(
  views: readonly View<Done, Meta, Proof>[]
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

const statusOf = <Done, Meta, Proof extends UploadProof>(
  views: readonly View<Done, Meta, Proof>[]
): Snapshot<Done, Meta, Proof>["status"] => {
  if (views.some(isActive)) {
    return "busy";
  }

  return views.length === 0 || views.some((view) => view.status === "idle")
    ? "idle"
    : "complete";
};

const configOf = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>
): RouteConfig | null => state.policy?.config ?? null;

export const sameView = <Done, Meta, Proof extends UploadProof>(
  left: State<Done, Meta, Proof>,
  right: State<Done, Meta, Proof>
) =>
  left.policy === right.policy &&
  left.files === right.files &&
  left.rejections === right.rejections &&
  left.error === right.error;

const acceptOf = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  sourceAccept: readonly string[] | null,
  previous: Snapshot<Done, Meta, Proof> | null
): readonly string[] => {
  if (sourceAccept !== null) {
    return sourceAccept;
  }

  const config = configOf(state);

  if (previous !== null && previous.config === config) {
    return previous.accept;
  }

  return config?.accept.map(({ pattern }) => pattern) ?? [];
};

export const snapshotOf = <Done, Meta, Proof extends UploadProof>(
  state: State<Done, Meta, Proof>,
  previous: Snapshot<Done, Meta, Proof> | null,
  sourceAccept: readonly string[] | null
): Snapshot<Done, Meta, Proof> => {
  const files = state.files.map(({ view }) => view);
  const progress = aggregate(files);

  return {
    accept: acceptOf(state, sourceAccept, previous),
    config: configOf(state),
    error: state.error,
    files,
    progress:
      previous !== null && sameProgress(previous.progress, progress)
        ? previous.progress
        : progress,
    refs: files.flatMap((view) =>
      view.status === "complete" && view.ref !== null ? [view.ref] : []
    ),
    rejections: state.rejections,
    status: statusOf(files),
  };
};

export const asFile = (previous: File, output: File | Blob): File => {
  if (output instanceof File) {
    return output;
  }

  const stem = previous.name.replace(/\.[^.]*$/u, "");

  return new File(
    [output],
    Option.match(lookupType(output.type), {
      onNone: () => previous.name,
      onSome: (known) => `${stem}${known.ext}`,
    }),
    { type: output.type }
  );
};
