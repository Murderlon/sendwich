import type { RouteTypes, S3Request, Size } from "#protocol/types";

export interface Progress {
  readonly loaded: number;
  readonly total: number;
  readonly percent: number;
  readonly bytesPerSecond: number;
  readonly eta: number | null;
}

export type UploadError =
  | {
      readonly code: "network" | "timeout";
      readonly message: string;
      readonly detail: string;
      readonly retryable: true;
    }
  | {
      readonly code: "too_large" | "invalid_type" | "transform";
      readonly message: string;
      readonly detail: string;
      readonly retryable: false;
    }
  | {
      readonly code: "forbidden" | "bad_input";
      readonly message: string;
      readonly detail: string;
      readonly retryable: false;
      readonly data: unknown;
    }
  | {
      readonly code: "server";
      readonly message: string;
      readonly detail: string;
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
  readonly editable: boolean;
}

export interface CanceledFile<Meta> extends FileBase<Meta> {
  readonly status: "canceled";
  readonly editable: true;
}

export interface UploadingFile<Meta> extends FileBase<Meta> {
  readonly status: "uploading";
  readonly editable: false;
  readonly progress: Progress;
}

export interface PausedFile<Meta> extends FileBase<Meta> {
  readonly status: "paused";
  readonly editable: true;
  readonly progress: Progress;
}

export interface CompletedFile<Result, Meta> extends FileBase<Meta> {
  readonly status: "complete";
  readonly editable: true;
  readonly result: Result;
}

export interface FailedFile<Meta> extends FileBase<Meta> {
  readonly status: "failed";
  readonly editable: true;
  readonly error: UploadError;
  readonly attempts: number;
}

export interface SavedFile<Result, Meta> {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly result: Result;
  readonly meta?: Partial<Meta>;
  readonly relativePath?: string | null;
  readonly preview?: string | null;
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
    }
  | {
      readonly id: string;
      readonly file: File;
      readonly reason: "duplicate";
      readonly message: string;
    };

export type UploadFile<Result, Meta> =
  | WaitingFile<Meta>
  | CanceledFile<Meta>
  | UploadingFile<Meta>
  | PausedFile<Meta>
  | CompletedFile<Result, Meta>
  | FailedFile<Meta>;

export type Messages = {
  readonly [Reason in Rejection["reason"]]: (
    rejection: Omit<Extract<Rejection, { readonly reason: Reason }>, "message">
  ) => string;
};

export interface UploaderSnapshot<Result, Meta> {
  readonly accept: readonly string[];
  readonly maxFiles: number | null;
  readonly files: readonly UploadFile<Result, Meta>[];
  readonly rejections: readonly Rejection[];
  readonly status: "idle" | "uploading" | "paused" | "success" | "error";
  readonly resumable: boolean;
  readonly failed: readonly FailedFile<Meta>[];
  readonly progress: Progress;
}

type WithInput<Entry> = Entry & { readonly file: File };

export interface BatchUploadResult<Result, Meta> {
  readonly completed: readonly WithInput<CompletedFile<Result, Meta>>[];
  readonly failed: readonly WithInput<FailedFile<Meta>>[];
  readonly canceled: readonly WithInput<CanceledFile<Meta>>[];
  readonly rejections: readonly Rejection[];
}

export interface UploadResult<Result, Meta> {
  readonly completed: readonly CompletedFile<Result, Meta>[];
  readonly failed: readonly FailedFile<Meta>[];
  readonly canceled: readonly CanceledFile<Meta>[];
  readonly rejections: readonly Rejection[];
}

export interface BatchOptions<Meta> {
  readonly concurrency?: number;
  readonly retry?: { readonly attempts?: number };
  readonly meta?: (file: File) => Meta;
  readonly onProgress?: (progress: Progress) => void;
  readonly signal?: AbortSignal;
}

type InputField<Input, Value> = undefined extends Input
  ? { readonly input?: Value }
  : { readonly input: Value };

export type BatchUploadOptions<Meta, Input> = BatchOptions<Meta> &
  InputField<Input, Input>;

export interface DroppedFile {
  readonly file: File;
  readonly relativePath: string;
}

export type Transform = (
  file: File,
  context: { readonly signal: AbortSignal }
) => File | Blob | Promise<File | Blob>;

export type PreviewOption = boolean | { readonly size: number };

export interface UploaderFields<Result, Meta, Input> {
  readonly autoUpload?: boolean;
  readonly concurrency?: number;
  readonly retry?: { readonly attempts?: number };
  readonly transform?: Transform | readonly Transform[];
  readonly preview?: PreviewOption;
  readonly source?: {
    readonly accept?: readonly string[];
    readonly maxSize?: Size;
  };
  readonly meta?: (file: File) => Meta;
  readonly onBeforeAdd?: (
    file: File,
    options: { readonly signal: AbortSignal }
  ) => File | false | Promise<File | false>;
  readonly onBeforeUpload?: (batch: {
    readonly files: readonly UploadFile<Result, Meta>[];
    readonly input: Input;
    readonly signal: AbortSignal;
  }) => false | undefined | Promise<false | undefined>;
  readonly onFileComplete?: (file: CompletedFile<Result, Meta>) => void;
  readonly files?: readonly SavedFile<Result, Meta>[];
}

export type UploaderOptions<Result, Meta, Input> = InputField<
  Input,
  Input | (() => Input)
> &
  UploaderFields<Result, Meta, Input>;

export interface Uploader<Result, Meta> {
  readonly subscribe: (
    listener: (snapshot: UploaderSnapshot<Result, Meta>) => void
  ) => () => void;
  readonly getSnapshot: () => UploaderSnapshot<Result, Meta>;
  readonly add: (
    files: Iterable<File | DroppedFile | SavedFile<Result, Meta>>
  ) => void;
  readonly setMeta: (id: string, meta: Partial<Meta>) => void;
  readonly remove: (id: string) => void;
  readonly retry: (id?: string) => void;
  readonly cancel: (id?: string) => void;
  readonly pause: (id?: string) => void;
  readonly resume: (id?: string) => void;
  readonly dismissRejection: (id?: string) => void;
  readonly upload: () => Promise<UploadResult<Result, Meta>>;
  readonly reset: () => void;
  readonly destroy: () => void;
}

export type BoundUploader<Result, Meta> = UploaderSnapshot<Result, Meta> &
  Omit<Uploader<Result, Meta>, "destroy">;

type OptionsTuple<Input, Options> = undefined extends Input
  ? [options?: Options]
  : [options: Options];

export interface UploadHandle<Result, Meta, Input> {
  readonly upload: (
    files: Iterable<File | DroppedFile>,
    ...options: OptionsTuple<Input, BatchUploadOptions<Meta, Input>>
  ) => Promise<BatchUploadResult<Result, Meta>>;
  readonly uploader: (
    ...options: OptionsTuple<
      Input,
      | UploaderOptions<Result, Meta, Input>
      | (() => UploaderOptions<Result, Meta, Input>)
    >
  ) => Uploader<Result, Meta>;
}

export type SavedFileOf<Handle> =
  Handle extends UploadHandle<infer Result, infer Meta, infer _Input>
    ? SavedFile<Result, Meta>
    : never;

type MaybePromise<T> = T | Promise<T>;

type HeaderRecord = Readonly<Record<string, string>>;

type FieldRecord = Readonly<Record<string, string>>;

export interface HttpUploadContext<Meta, Input> {
  readonly file: File;
  readonly relativePath: string | null;
  readonly input: Input;
  readonly meta: Partial<Meta>;
  readonly idempotencyKey: string;
  readonly signal: AbortSignal;
}

interface RestrictionOptions {
  readonly accept?: readonly string[];
  readonly maxSize?: Size;
  readonly maxFiles?: number;
  readonly messages?: Partial<Messages>;
  readonly timeout?: number;
}

interface HttpUploadCommon<Meta, Input> extends RestrictionOptions {
  readonly url:
    | string
    | ((context: HttpUploadContext<Meta, Input>) => MaybePromise<string>);
  readonly method?: "PATCH" | "POST" | "PUT";
  readonly headers?:
    | HeaderRecord
    | ((context: HttpUploadContext<Meta, Input>) => MaybePromise<HeaderRecord>);
  readonly credentials?: "include" | "same-origin";
  readonly errorMessage?: (
    response: Response
  ) => MaybePromise<string | undefined>;
}

interface MultipartBody<Meta, Input> {
  readonly body?: "multipart";
  readonly field?: string;
  readonly fields?: (
    context: HttpUploadContext<Meta, Input>
  ) => MaybePromise<FieldRecord>;
}

interface RawBody {
  readonly body: "raw";
  readonly field?: never;
  readonly fields?: never;
}

export type HttpUploadOptions<Meta, Input> = HttpUploadCommon<Meta, Input> &
  (MultipartBody<Meta, Input> | RawBody);

export interface S3Object {
  readonly key: string;
}

export interface S3EndpointObject extends S3Object {
  readonly token: string | null;
}

export interface S3Route<
  Input = unknown,
  Data = unknown,
  Meta = unknown,
> extends RouteTypes<Input, Data, Meta> {
  readonly url: (key: string) => Promise<string>;
  readonly verify: (
    token: string,
    check: { readonly owner: string }
  ) => Promise<S3Object>;
}

type Unsent = symbol | undefined | ((...args: never) => void);

type JsonItem<Value> = Value extends Unsent ? null : JsonOf<Value>;

type JsonOf<Value> = Value extends { readonly toJSON: () => infer Sent }
  ? JsonOf<Sent>
  : Value extends Unsent
    ? undefined
    : Value extends readonly unknown[]
      ? { [Index in keyof Value]: JsonItem<Value[Index]> }
      : Value extends object
        ? {
            [
              Key in keyof Value as Exclude<
                Value[Key],
                undefined
              > extends Unsent
                ? never
                : Key
            ]: JsonOf<Value[Key]>;
          }
        : Value;

export type S3RouteResult<Route extends S3Route> =
  Route extends RouteTypes<unknown, infer Data, unknown>
    ? [Data] extends [never]
      ? S3EndpointObject
      : JsonOf<Data>
    : S3EndpointObject;

export type S3RouteInput<Route extends S3Route> =
  Route extends RouteTypes<infer Input, unknown, unknown> ? Input : undefined;

export type NoMeta = Readonly<Record<string, never>>;

export type S3RouteMeta<Route extends S3Route> =
  Route extends RouteTypes<unknown, unknown, infer Meta>
    ? [Meta] extends [never]
      ? NoMeta
      : Meta
    : NoMeta;

export interface S3SignedRequest {
  readonly url: string;
  readonly headers?: HeaderRecord;
}

export interface S3UploadContext<Meta, Input> {
  readonly file: File;
  readonly relativePath: string | null;
  readonly input: Input;
  readonly meta: Partial<Meta>;
  readonly signal: AbortSignal;
}

interface S3UploadCommon extends RestrictionOptions {
  readonly multipart?: boolean | ((file: File) => boolean);
}

export interface S3SignOptions<Meta, Input> extends S3UploadCommon {
  readonly sign: (
    request: S3Request,
    context: S3UploadContext<Meta, Input>
  ) => MaybePromise<S3SignedRequest | { readonly deny: string }>;
  readonly key?: (
    context: Omit<S3UploadContext<Meta, Input>, "signal">
  ) => string;
  readonly endpoint?: "endpoint goes without sign and key, and its one type argument is typeof your s3Handler route";
  readonly headers?: "headers go to an s3Handler route through endpoint. With sign, return each S3 request's headers from sign";
  readonly credentials?: "credentials go to an s3Handler route through endpoint. With sign, each S3 request is authorized by its signature";
}

export interface S3EndpointOptions extends S3UploadCommon {
  readonly endpoint: string;
  readonly headers?:
    | HeaderRecord
    | ((context: {
        readonly signal: AbortSignal;
      }) => MaybePromise<HeaderRecord>);
  readonly credentials?: "include" | "same-origin";
  readonly sign?: never;
  readonly key?: never;
}

export interface TusUploadContext<Meta, Input> {
  readonly file: File;
  readonly relativePath: string | null;
  readonly input: Input;
  readonly meta: Partial<Meta>;
  readonly signal: AbortSignal;
}

export interface TusUploadOptions<Meta, Input> extends Omit<
  RestrictionOptions,
  "timeout"
> {
  readonly endpoint: string;
  readonly headers?:
    | HeaderRecord
    | ((context: TusUploadContext<Meta, Input>) => MaybePromise<HeaderRecord>);
  readonly metadata?: (
    context: TusUploadContext<Meta, Input>
  ) => MaybePromise<Readonly<Record<string, string>>>;
  readonly chunkSize?: number;
}

export interface TusResult {
  readonly url: string;
}
