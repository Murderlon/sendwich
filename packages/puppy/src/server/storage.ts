import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export interface ObjectHead {
  readonly size: number;
  readonly type: string;
  readonly uploadId: string | null;
}

export interface ObjectBody extends ObjectHead {
  readonly body: ReadableStream<Uint8Array>;
}

export interface ByteRange {
  readonly start: number;
  readonly end?: number;
}

export interface PutOptions {
  readonly size: number;
  readonly type: string;
  readonly signal: AbortSignal;
  readonly ifAbsent: boolean;
  readonly uploadId: string;
}

export type PutOutcome = "written" | "exists";

export interface PresignOptions {
  readonly size: number;
  readonly type: string;
  readonly uploadId: string;
  readonly expiresIn: number;
  readonly signal: AbortSignal;
}

export interface PresignedUpload {
  readonly url: string;
  readonly method: "PUT";
  readonly headers: Readonly<Record<string, string>>;
}

export interface Storage {
  readonly id: string;
  readonly mount?: string | undefined;
  readonly put: (
    key: string,
    body: ReadableStream<Uint8Array>,
    options: PutOptions
  ) => Promise<PutOutcome>;
  readonly get: (
    key: string,
    options?: { readonly range?: ByteRange }
  ) => Promise<ObjectBody | null>;
  readonly head: (key: string) => Promise<ObjectHead | null>;
  readonly delete: (key: string) => Promise<void>;
  readonly url: (
    key: string,
    options?: { readonly expiresIn?: number }
  ) => Promise<string | null>;
  readonly presign?:
    | ((key: string, options: PresignOptions) => Promise<PresignedUpload>)
    | undefined;
}

const method = Schema.declare(Predicate.isFunction, {
  expected: "a function",
});

const mount = Schema.String.check(
  Schema.makeFilter(
    (path: string) =>
      /^\/[^?#]*[^/?#]$/u.test(path) ||
      `mount "${path}" must be a URL path that starts with "/" and has no trailing "/", query or fragment, such as "/files".`
  )
);

const storageContract = Schema.Struct({
  delete: method,
  get: method,
  head: method,
  id: Schema.NonEmptyString,
  mount: Schema.optional(mount),
  presign: Schema.optional(method),
  put: method,
  url: method,
});

const decodeStorage = Schema.decodeUnknownResult(storageContract);

export const parseStorage = <const S extends Storage>(storage: S): S =>
  Result.match(decodeStorage(storage), {
    onFailure: (error) => {
      throw new TypeError(
        `puppy storage is not valid: ${error.message}. Pass an object with id, put, get, head, delete and url, and presign when the bucket takes direct uploads, typed with satisfies Storage.`
      );
    },
    onSuccess: () => storage,
  });
