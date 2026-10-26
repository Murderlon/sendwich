import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export interface ObjectHead {
  readonly size: number;
  readonly type: string;
  readonly uploadId: string | null;
}

export interface ObjectBody {
  readonly body: ReadableStream<Uint8Array>;
  readonly size: number;
  readonly type: string;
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

export interface Storage {
  readonly id: string;
  readonly mount?: string | undefined;
  readonly put: (
    key: string,
    body: ReadableStream<Uint8Array>,
    options: PutOptions
  ) => Promise<void>;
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
  put: method,
  url: method,
});

const decodeStorage = Schema.decodeUnknownResult(storageContract);

const storageProblem = (storage: Storage): Option.Option<string> =>
  Result.match(decodeStorage(storage), {
    onFailure: (error) =>
      Option.some(
        `puppy storage is not valid: ${error.message}. Build it with defineStorage({ id, put, get, head, delete, url }).`
      ),
    onSuccess: () => Option.none(),
  });

export const defineStorage = <const S extends Storage>(storage: S): S =>
  Option.match(storageProblem(storage), {
    onNone: () => storage,
    onSome: (problem) => {
      throw new TypeError(problem);
    },
  });
