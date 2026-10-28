import * as Array from "effect/Array";
import { absurd } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

import type {
  CompletedResponse,
  FileRejection,
  Json,
  RouteConfig,
} from "#protocol";
import { checkFile, lookupType } from "#protocol";

import type {
  FileBase,
  Messages,
  Progress,
  Rejection,
  DroppedFile,
  UploadError,
  UploadFile,
  UploaderSnapshot,
} from "./types.js";

export type Meta = Readonly<Record<string, Json>>;

export type View = UploadFile<Json, Meta>;

export type Snapshot = UploaderSnapshot<Json, Meta>;

type Status = View["status"];

export interface Grant {
  readonly token: string;
  readonly url: URL;
}

export interface Tracked {
  readonly view: View;
  readonly file: File;
  readonly grant: Grant | null;
  readonly started: number;
}

export interface State {
  readonly config: RouteConfig | null;
  readonly admitting: readonly string[];
  readonly files: readonly Tracked[];
  readonly rejections: readonly Rejection[];
  readonly error: UploadError | null;
}

export interface Added {
  readonly file: File;
  readonly relativePath: string | null;
}

export interface Incoming extends Added {
  readonly id: string;
  readonly meta: Meta;
}

export interface Started {
  readonly id: string;
  readonly file: File;
  readonly grant: Grant;
}

export const initial: State = {
  admitting: [],
  config: null,
  error: null,
  files: [],
  rejections: [],
};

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

const isActive = (view: View) => active.has(view.status);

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

const baseOf = ({
  id,
  meta,
  name,
  preview,
  relativePath,
  size,
  type,
}: View): FileBase<Meta> => ({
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
  { file, id }: Pick<Incoming, "file" | "id">,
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

const edit = (
  state: State,
  matches: (tracked: Tracked) => boolean,
  to: (tracked: Tracked) => Tracked
): State => {
  const files = state.files.map((tracked) =>
    matches(tracked) ? to(tracked) : tracked
  );

  return files.some((tracked, index) => tracked !== state.files[index])
    ? { ...state, files }
    : state;
};

const among =
  (ids: ReadonlySet<string> | null, statuses: readonly Status[]) =>
  ({ view }: Tracked) =>
    (ids === null || ids.has(view.id)) && statuses.includes(view.status);

const moveTo =
  (status: "idle" | "preparing" | "queued" | "canceled") =>
  (tracked: Tracked): Tracked => ({
    ...tracked,
    grant: null,
    view: { ...baseOf(tracked.view), status },
  });

export const pend = (state: State, token: string): State => ({
  ...state,
  admitting: [...state.admitting, token],
});

export const forget = (state: State, token: string): State =>
  state.admitting.includes(token)
    ? {
        ...state,
        admitting: state.admitting.filter((pending) => pending !== token),
      }
    : state;

export const failAdd = (
  state: State,
  token: string,
  error: UploadError
): State =>
  state.admitting.includes(token) ? { ...forget(state, token), error } : state;

export const admit = (
  state: State,
  token: string,
  config: RouteConfig,
  messages: Messages,
  incoming: readonly Incoming[],
  checkNow: boolean
): State => {
  if (!state.admitting.includes(token)) {
    return state;
  }

  const [passed, refused] = checkNow
    ? Array.partition(incoming, (entry) =>
        Result.mapError(checkFile(config, entry.file), (rejection) =>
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
      ...accepted.map(({ file, id, meta, relativePath }): Tracked => ({
        file,
        grant: null,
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
      })),
    ],
    rejections: [...refused, ...overflow],
  };
};

export const prepared = (
  state: State,
  config: RouteConfig,
  messages: Messages,
  id: string,
  file: File
): State =>
  Option.match(
    Array.findFirst(state.files, among(new Set([id]), ["preparing"])),
    {
      onNone: () => state,
      onSome: (target) =>
        Result.match(checkFile(config, file), {
          onFailure: (rejection) => ({
            ...state,
            files: state.files.filter((tracked) => tracked !== target),
            rejections: [
              ...state.rejections,
              rejectionOf(config, messages, { file, id }, rejection),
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

export const queueable = (view: View) =>
  view.status === "idle" ||
  (view.status === "failed" && view.error.code !== "transform");

export const queue = (state: State, ids: ReadonlySet<string>): State => {
  const next = edit(
    state,
    ({ view }) => ids.has(view.id) && queueable(view),
    moveTo("queued")
  );

  return next === state ? state : { ...next, error: null };
};

export const unqueue = (state: State, ids: ReadonlySet<string>): State =>
  edit(
    state,
    (tracked) => among(ids, ["queued"])(tracked) && tracked.grant === null,
    moveTo("idle")
  );

export const refuseBatch = (
  state: State,
  ids: ReadonlySet<string>,
  error: UploadError
): State => ({ ...unqueue(state, ids), error });

export const granted = (
  state: State,
  grants: ReadonlyMap<string, Grant>
): State =>
  edit(
    state,
    (tracked) =>
      among(new Set(grants.keys()), ["queued"])(tracked) &&
      tracked.grant === null,
    (tracked) => ({ ...tracked, grant: grants.get(tracked.view.id) ?? null })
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

export const pump = (
  state: State,
  concurrency: number,
  now: number
): readonly [State, readonly Started[]] => {
  const uploading = state.files.filter(
    ({ view }) => view.status === "uploading"
  ).length;

  const starting = new Set(
    state.files
      .filter(({ grant, view }) => view.status === "queued" && grant !== null)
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
    [...starting].flatMap(({ file, grant, view }) =>
      grant === null ? [] : [{ file, grant, id: view.id }]
    ),
  ];
};

export const progressed = (
  state: State,
  loaded: ReadonlyMap<string, number>,
  now: number
): State =>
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

export const complete = (
  state: State,
  id: string,
  done: CompletedResponse
): State =>
  edit(state, among(new Set([id]), ["uploading"]), (tracked) => ({
    ...tracked,
    grant: null,
    view: {
      ...baseOf(tracked.view),
      key: done.key,
      ref: done.ref,
      result: done.result,
      status: "complete",
      url: done.url,
    },
  }));

export const fail = (
  state: State,
  id: string,
  error: UploadError,
  attempts: number
): State =>
  edit(state, among(new Set([id]), ["preparing", "uploading"]), (tracked) => ({
    ...tracked,
    grant: null,
    view: { ...baseOf(tracked.view), attempts, error, status: "failed" },
  }));

export const cancel = (
  state: State,
  ids: ReadonlySet<string> | null
): State => {
  const next = edit(
    state,
    among(ids, ["preparing", "queued", "uploading"]),
    moveTo("canceled")
  );

  return ids === null && next.admitting.length > 0
    ? { ...next, admitting: [] }
    : next;
};

export const remove = (state: State, id: string): State =>
  state.files.some(({ view }) => view.id === id)
    ? { ...state, files: state.files.filter(({ view }) => view.id !== id) }
    : state;

export const previewed = (state: State, id: string, url: string): State =>
  edit(
    state,
    ({ view }) => view.id === id && view.preview === null,
    (tracked) => ({ ...tracked, view: { ...tracked.view, preview: url } })
  );

export const previewsOf = (state: State): ReadonlySet<string> =>
  new Set(state.files.flatMap(({ view }) => view.preview ?? []));

export const setMeta = (state: State, id: string, meta: Partial<Meta>): State =>
  edit(
    state,
    ({ view }) => view.id === id,
    (tracked) => ({
      ...tracked,
      view: { ...tracked.view, meta: { ...tracked.view.meta, ...meta } },
    })
  );

export const dismissRejection = (state: State, id?: string): State =>
  state.rejections.some((rejection) => id === undefined || rejection.id === id)
    ? {
        ...state,
        rejections:
          id === undefined
            ? []
            : state.rejections.filter((rejection) => rejection.id !== id),
      }
    : state;

export const failBatch = (state: State, error: UploadError): State => ({
  ...state,
  error,
});

export const configured = (state: State, config: RouteConfig): State => ({
  ...state,
  config,
  error: null,
});

export const reset = (state: State): State =>
  state.files.length === 0 &&
  state.rejections.length === 0 &&
  state.error === null &&
  state.admitting.length === 0
    ? state
    : { ...initial, config: state.config };

interface Share {
  readonly loaded: number;
  readonly rate: number;
  readonly total: number;
}

const counted = (view: View): Share => {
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

const aggregate = (views: readonly View[]): Progress => {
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

const statusOf = (views: readonly View[]): Snapshot["status"] => {
  if (views.some(isActive)) {
    return "busy";
  }

  return views.length === 0 || views.some((view) => view.status === "idle")
    ? "idle"
    : "complete";
};

export const sameView = (left: State, right: State) =>
  left.config === right.config &&
  left.files === right.files &&
  left.rejections === right.rejections &&
  left.error === right.error;

const acceptOf = (
  state: State,
  sourceAccept: readonly string[] | null,
  previous: Snapshot | null
): readonly string[] => {
  if (sourceAccept !== null) {
    return sourceAccept;
  }

  if (previous !== null && previous.config === state.config) {
    return previous.accept;
  }

  return state.config?.accept.map(({ pattern }) => pattern) ?? [];
};

export const snapshotOf = (
  state: State,
  previous: Snapshot | null,
  sourceAccept: readonly string[] | null
): Snapshot => {
  const files = state.files.map(({ view }) => view);
  const progress = aggregate(files);

  return {
    accept: acceptOf(state, sourceAccept, previous),
    config: state.config,
    error: state.error,
    files,
    progress:
      previous !== null && sameProgress(previous.progress, progress)
        ? previous.progress
        : progress,
    refs: files.flatMap((view) =>
      view.status === "complete" ? [view.ref] : []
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
