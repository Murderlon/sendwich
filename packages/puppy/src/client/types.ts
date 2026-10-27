import type { DefaultErrorData, RouteContract } from "puppy/server";

import type { ErrorHint, RestrictionConfig } from "#protocol";

export interface Progress {
  readonly loaded: number;
  readonly total: number;
  readonly percent: number;
  readonly bytesPerSecond: number;
  readonly eta: number | null;
}

export type UploadError<Data = DefaultErrorData> =
  | {
      readonly code: "network" | "timeout";
      readonly message: string;
      readonly retryable: true;
    }
  | {
      readonly code: "too_large" | "invalid_type";
      readonly message: string;
      readonly retryable: false;
      readonly hint?: ErrorHint;
    }
  | {
      readonly code: "forbidden" | "bad_input";
      readonly message: string;
      readonly retryable: false;
      readonly data: Data;
    }
  | {
      readonly code: "transform";
      readonly message: string;
      readonly retryable: false;
    }
  | {
      readonly code: "expired" | "server";
      readonly message: string;
      readonly retryable: boolean;
    };

export interface FileBase<Meta> {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly relativePath: string | null;
  readonly meta: Partial<Meta>;
  readonly preview: string | null;
}

export interface WaitingFile<Meta> extends FileBase<Meta> {
  readonly status: "idle" | "preparing" | "queued" | "canceled";
}

export interface UploadingFile<Meta> extends FileBase<Meta> {
  readonly status: "uploading";
  readonly progress: Progress;
}

export interface CompletedFile<Result, Meta> extends FileBase<Meta> {
  readonly status: "complete";
  readonly key: string;
  readonly url: string | null;
  readonly ref: string;
  readonly result: Result;
}

export interface FailedFile<Meta, Data> extends FileBase<Meta> {
  readonly status: "failed";
  readonly error: UploadError<Data>;
  readonly attempts: number;
}

export type Rejection =
  | {
      readonly id: string;
      readonly file: File;
      readonly reason: "type";
      readonly accept: readonly string[];
      readonly message: string;
    }
  | {
      readonly id: string;
      readonly file: File;
      readonly reason: "size";
      readonly maxSize: number;
      readonly size: number;
      readonly message: string;
    }
  | {
      readonly id: string;
      readonly file: File;
      readonly reason: "count";
      readonly maxFiles: number;
      readonly message: string;
    };

export type UploadFile<Result, Meta, Data> =
  | WaitingFile<Meta>
  | UploadingFile<Meta>
  | CompletedFile<Result, Meta>
  | FailedFile<Meta, Data>;

export type Messages = {
  readonly [Reason in Rejection["reason"]]: (
    rejection: Omit<Extract<Rejection, { readonly reason: Reason }>, "message">
  ) => string;
};

export interface UploaderSnapshot<Result, Meta, Data> {
  readonly config: RestrictionConfig | null;
  readonly files: readonly UploadFile<Result, Meta, Data>[];
  readonly rejections: readonly Rejection[];
  readonly error: UploadError<Data> | null;
  readonly status: "idle" | "busy" | "done";
  readonly progress: Progress;
  readonly refs: readonly string[];
}

export interface UploadResult<Result, Meta, Data> {
  readonly completed: readonly CompletedFile<Result, Meta>[];
  readonly failed: readonly FailedFile<Meta, Data>[];
  readonly rejections: readonly Rejection[];
  readonly error: UploadError<Data> | null;
}

export type MetaOf<T extends RouteContract> = T["metaIn"] extends undefined
  ? Readonly<Record<string, never>>
  : T["metaIn"];

interface BatchOptions<Meta> {
  readonly meta?: (file: File) => Meta;
  readonly onProgress?: (progress: Progress) => void;
  readonly signal?: AbortSignal;
}

export type UploadOptions<T extends RouteContract> = BatchOptions<MetaOf<T>> &
  (undefined extends T["inputIn"]
    ? { readonly input?: T["inputIn"] }
    : { readonly input: T["inputIn"] });

export type UploadFiles = Iterable<File>;

export interface DroppedFile {
  readonly file: File;
  readonly relativePath: string;
}

export type Transform = (
  file: File,
  context: { readonly signal: AbortSignal }
) => File | Blob | Promise<File | Blob>;

export type PreviewOption = boolean | { readonly size: number };

type InputOption<T extends RouteContract> = undefined extends T["inputIn"]
  ? { readonly input?: T["inputIn"] | (() => T["inputIn"]) }
  : { readonly input: T["inputIn"] | (() => T["inputIn"]) };

export type UploaderOptions<T extends RouteContract, Data> = InputOption<T> & {
  readonly config?: RestrictionConfig;
  readonly autoUpload?: boolean;
  readonly concurrency?: number;
  readonly retry?: {
    readonly attempts?: number;
    readonly backoff?: "exponential";
  };
  readonly transform?: Transform | readonly Transform[];
  readonly preview?: PreviewOption;
  readonly sourceAccept?: readonly string[];
  readonly onBeforeAdd?: (file: File) => File | false;
  readonly onBeforeUpload?: (batch: {
    readonly files: readonly UploadFile<T["result"], MetaOf<T>, Data>[];
    readonly input: T["inputIn"];
    readonly signal: AbortSignal;
  }) => false | undefined | Promise<false | undefined>;
  readonly onFileComplete?: (
    file: CompletedFile<T["result"], MetaOf<T>>
  ) => void;
};

export interface Uploader<Result, Meta, Data> {
  readonly subscribe: (
    listener: (snapshot: UploaderSnapshot<Result, Meta, Data>) => void
  ) => () => void;
  readonly getSnapshot: () => UploaderSnapshot<Result, Meta, Data>;
  readonly sourceAccept: readonly string[] | null;
  readonly add: (files: Iterable<File | DroppedFile>) => void;
  readonly setMeta: (id: string, meta: Partial<Meta>) => void;
  readonly remove: (id: string) => void;
  readonly retry: (id?: string) => void;
  readonly cancel: (id?: string) => void;
  readonly dismissRejection: (id: string) => void;
  readonly clearRejections: () => void;
  readonly upload: () => Promise<UploadResult<Result, Meta, Data>>;
  readonly reset: () => void;
  readonly destroy: () => void;
}

export interface RouteClient<T extends RouteContract, Data> {
  readonly upload: (
    files: UploadFiles,
    ...options: undefined extends T["inputIn"]
      ? [options?: UploadOptions<T>]
      : [options: UploadOptions<T>]
  ) => Promise<UploadResult<T["result"], MetaOf<T>, Data>>;
  readonly uploader: (
    ...options: undefined extends T["inputIn"]
      ? [options?: UploaderOptions<T, Data>]
      : [options: UploaderOptions<T, Data>]
  ) => Uploader<T["result"], MetaOf<T>, Data>;
}

export interface RouterTypes {
  readonly $types?: {
    readonly routes: Readonly<Record<string, RouteContract>>;
    readonly errorData: unknown;
  };
}

type TypesOf<R extends RouterTypes> = NonNullable<R["$types"]>;

export type Client<R extends RouterTypes> = {
  readonly [K in keyof TypesOf<R>["routes"]]: RouteClient<
    TypesOf<R>["routes"][K],
    TypesOf<R>["errorData"]
  >;
};

export interface ClientOptions {
  readonly url?: string;
  readonly messages?: Partial<Messages>;
  readonly headers?:
    | Readonly<Record<string, string>>
    | (() =>
        | Readonly<Record<string, string>>
        | Promise<Readonly<Record<string, string>>>);
}
