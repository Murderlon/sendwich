import type { DefaultErrorData, RouteContract } from "puppy/server";

import type { ErrorHint } from "#protocol";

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

export interface RouteClient<T extends RouteContract, Data> {
  readonly upload: (
    files: UploadFiles,
    ...options: undefined extends T["inputIn"]
      ? [options?: UploadOptions<T>]
      : [options: UploadOptions<T>]
  ) => Promise<UploadResult<T["result"], MetaOf<T>, Data>>;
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
  readonly fetch?: (request: Request) => Promise<Response>;
}
