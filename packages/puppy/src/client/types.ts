import type { ErrorData, RouteContract } from "puppy/server";

import type { ErrorHint, RouteConfig, Size } from "#protocol";

export interface Progress {
  readonly loaded: number;
  readonly total: number;
  readonly percent: number;
  readonly bytesPerSecond: number;
  readonly eta: number | null;
}

export type UploadProof = "verified" | "unverified";

type ErrorDataOf<Proof extends UploadProof> = Proof extends "verified"
  ? ErrorData
  : unknown;

export type UploadError<Proof extends UploadProof = "verified"> =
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
      readonly data: ErrorDataOf<Proof>;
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
  readonly status: "idle" | "preparing" | "queued";
}

export interface CanceledFile<Meta> extends FileBase<Meta> {
  readonly status: "canceled";
}

export interface UploadingFile<Meta> extends FileBase<Meta> {
  readonly status: "uploading";
  readonly progress: Progress;
}

export type Identity<Proof extends UploadProof> = Proof extends "verified"
  ? {
      readonly key: string;
      readonly ref: string;
      readonly url: string | null;
    }
  : {
      readonly key: null;
      readonly ref: null;
      readonly url: null;
    };

export type CompletedFile<
  Result,
  Meta,
  Proof extends UploadProof = "verified",
> = FileBase<Meta> &
  Identity<Proof> & {
    readonly status: "complete";
    readonly result: Result;
  };

export interface FailedFile<
  Meta,
  Proof extends UploadProof = "verified",
> extends FileBase<Meta> {
  readonly status: "failed";
  readonly error: UploadError<Proof>;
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

export type UploadFile<Result, Meta, Proof extends UploadProof = "verified"> =
  | WaitingFile<Meta>
  | CanceledFile<Meta>
  | UploadingFile<Meta>
  | CompletedFile<Result, Meta, Proof>
  | FailedFile<Meta, Proof>;

export type Messages = {
  readonly [Reason in Rejection["reason"]]: (
    rejection: Omit<Extract<Rejection, { readonly reason: Reason }>, "message">
  ) => string;
};

export interface UploaderSnapshot<
  Result,
  Meta,
  Proof extends UploadProof = "verified",
> {
  readonly config: RouteConfig | null;
  readonly accept: readonly string[];
  readonly files: readonly UploadFile<Result, Meta, Proof>[];
  readonly rejections: readonly Rejection[];
  readonly error: UploadError<Proof> | null;
  readonly status: "idle" | "busy" | "complete";
  readonly progress: Progress;
  readonly refs: readonly string[];
}

export interface UploadResult<
  Result,
  Meta,
  Proof extends UploadProof = "verified",
> {
  readonly completed: readonly CompletedFile<Result, Meta, Proof>[];
  readonly failed: readonly FailedFile<Meta, Proof>[];
  readonly rejections: readonly Rejection[];
  readonly error: UploadError<Proof> | null;
}

export type MetaOf<T extends RouteContract> = T["metaIn"] extends undefined
  ? Readonly<Record<string, never>>
  : T["metaIn"];

interface BatchOptions<Meta> {
  readonly meta?: (file: File) => Meta;
  readonly onProgress?: (progress: Progress) => void;
  readonly signal?: AbortSignal;
}

type InputField<Input, Value> = undefined extends Input
  ? { readonly input?: Value }
  : { readonly input: Value };

type BatchUploadOptions<Meta, Input> = BatchOptions<Meta> &
  InputField<Input, Input>;

export type UploadOptions<T extends RouteContract> = BatchUploadOptions<
  MetaOf<T>,
  T["inputIn"]
>;

export interface DroppedFile {
  readonly file: File;
  readonly relativePath: string;
}

export type Transform = (
  file: File,
  context: { readonly signal: AbortSignal }
) => File | Blob | Promise<File | Blob>;

export type PreviewOption = boolean | { readonly size: number };

type ConfigField<Proof extends UploadProof> = Proof extends "verified"
  ? { readonly config?: RouteConfig }
  : unknown;

type HandleUploaderOptions<
  Result,
  Meta,
  Input,
  Proof extends UploadProof,
> = InputField<Input, Input | (() => Input)> &
  ConfigField<Proof> & {
    readonly autoUpload?: boolean;
    readonly concurrency?: number;
    readonly retry?: { readonly attempts?: number };
    readonly transform?: Transform | readonly Transform[];
    readonly preview?: PreviewOption;
    readonly sourceAccept?: readonly string[];
    readonly onBeforeAdd?: (file: File) => File | false;
    readonly onBeforeUpload?: (batch: {
      readonly files: readonly UploadFile<Result, Meta, Proof>[];
      readonly input: Input;
      readonly signal: AbortSignal;
    }) => false | undefined | Promise<false | undefined>;
    readonly onFileComplete?: (
      file: CompletedFile<Result, Meta, Proof>
    ) => void;
  };

export type UploaderOptions<T extends RouteContract> = HandleUploaderOptions<
  T["result"],
  MetaOf<T>,
  T["inputIn"],
  "verified"
>;

export interface Uploader<
  Result,
  Meta,
  Proof extends UploadProof = "verified",
> {
  readonly subscribe: (
    listener: (snapshot: UploaderSnapshot<Result, Meta, Proof>) => void
  ) => () => void;
  readonly getSnapshot: () => UploaderSnapshot<Result, Meta, Proof>;
  readonly add: (files: Iterable<File | DroppedFile>) => void;
  readonly setMeta: (id: string, meta: Partial<Meta>) => void;
  readonly remove: (id: string) => void;
  readonly retry: (id?: string) => void;
  readonly cancel: (id?: string) => void;
  readonly dismissRejection: (id?: string) => void;
  readonly upload: () => Promise<UploadResult<Result, Meta, Proof>>;
  readonly reset: () => void;
  readonly destroy: () => void;
}

export type BoundUploader<
  Result,
  Meta,
  Proof extends UploadProof = "verified",
> = UploaderSnapshot<Result, Meta, Proof> &
  Omit<Uploader<Result, Meta, Proof>, "destroy">;

type OptionsTuple<Input, Options> = undefined extends Input
  ? [options?: Options]
  : [options: Options];

export interface UploadHandle<Result, Meta, Input, Proof extends UploadProof> {
  readonly upload: (
    files: Iterable<File | DroppedFile>,
    ...options: OptionsTuple<Input, BatchUploadOptions<Meta, Input>>
  ) => Promise<UploadResult<Result, Meta, Proof>>;
  readonly uploader: (
    ...options: OptionsTuple<
      Input,
      HandleUploaderOptions<Result, Meta, Input, Proof>
    >
  ) => Uploader<Result, Meta, Proof>;
  readonly config?: RouteConfig;
}

export type RouteClient<T extends RouteContract> = UploadHandle<
  T["result"],
  MetaOf<T>,
  T["inputIn"],
  "verified"
>;

export interface RouterTypes {
  readonly $types?: {
    readonly routes: Readonly<Record<string, RouteContract>>;
  };
}

type TypesOf<R extends RouterTypes> = NonNullable<R["$types"]>;

export type Client<R extends RouterTypes> = {
  readonly [K in keyof TypesOf<R>["routes"]]: RouteClient<
    TypesOf<R>["routes"][K]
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

type MaybePromise<T> = T | Promise<T>;

type HeaderRecord = Readonly<Record<string, string>>;

export interface HttpUploadContext<Meta, Input> {
  readonly file: File;
  readonly input: Input;
  readonly meta: Partial<Meta>;
  readonly idempotencyKey: string;
  readonly signal: AbortSignal;
}

interface HttpUploadCommon<Meta, Input> {
  readonly url: string;
  readonly method?: "PATCH" | "POST" | "PUT";
  readonly headers?:
    | HeaderRecord
    | ((context: HttpUploadContext<Meta, Input>) => MaybePromise<HeaderRecord>);
  readonly accept?: readonly string[];
  readonly maxSize?: Size;
  readonly maxFiles?: number;
  readonly credentials?: "include" | "omit" | "same-origin";
  readonly messages?: Partial<Messages>;
  readonly timeout?: number;
  readonly errorMessage?: (
    response: Response
  ) => MaybePromise<string | undefined>;
}

type ResultReader<Result> = (response: Response) => MaybePromise<Result>;

type ResultOption<Result> = unknown extends Result
  ? { readonly result?: ResultReader<Result> }
  : { readonly result: ResultReader<Result> };

interface MultipartBody<Meta, Input> {
  readonly body?: "multipart";
  readonly field?: string;
  readonly fields?: (context: HttpUploadContext<Meta, Input>) => HeaderRecord;
}

interface RawBody {
  readonly body: "raw";
  readonly field?: never;
  readonly fields?: never;
}

export type HttpUploadOptions<Result, Meta, Input> = HttpUploadCommon<
  Meta,
  Input
> &
  ResultOption<Result> &
  (MultipartBody<Meta, Input> | RawBody);
