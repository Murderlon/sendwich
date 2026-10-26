import * as Array from "effect/Array";
import * as Data from "effect/Data";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

type JsonList = readonly Json[];

interface JsonRecord {
  readonly [key: string]: Json;
}

export type Json = null | boolean | number | string | JsonList | JsonRecord;

type UndefinedWhenOptional<T, K extends keyof T> =
  Partial<Pick<T, K>> extends Pick<T, K> ? Extract<T[K], undefined> : never;

export interface NotJsonSafe {
  readonly "puppy: claims, input, meta and results must be JSON: strings, finite numbers, booleans, null, arrays and plain objects": never;
}

export type JsonSafe<T> = T extends string | number | boolean | null
  ? T
  : T extends (...args: never[]) => void
    ? NotJsonSafe
    : T extends
          | Date
          | Map<unknown, unknown>
          | Set<unknown>
          | PromiseLike<unknown>
      ? NotJsonSafe
      : T extends readonly unknown[]
        ? { [K in keyof T]: JsonSafe<T[K]> }
        : T extends object
          ? {
              [K in keyof T]:
                | JsonSafe<Exclude<T[K], undefined>>
                | UndefinedWhenOptional<T, K>;
            }
          : NotJsonSafe;

const maxJsonDepth = 64;

const isLeaf = (value: unknown): value is null | boolean | number | string =>
  value === null ||
  Predicate.isString(value) ||
  Predicate.isBoolean(value) ||
  (Predicate.isNumber(value) && Number.isFinite(value));

const plainPrototypes: ReadonlySet<unknown> = new Set([
  Object.prototype,
  globalThis.Array.prototype,
  null,
]);

const isListKey = (list: readonly unknown[], key: string): boolean =>
  key === "length" ||
  (String(Number(key)) === key && Number(key) < list.length);

const isPlainNode = (value: unknown, depth: number): value is Json => {
  if (isLeaf(value)) {
    return true;
  }

  if (!Predicate.isObjectOrArray(value) || depth >= maxJsonDepth) {
    return false;
  }

  const prototype: unknown = Object.getPrototypeOf(value);

  if (
    !plainPrototypes.has(prototype) ||
    Array.isArray(value) !== (prototype === globalThis.Array.prototype)
  ) {
    return false;
  }

  const keys = Reflect.ownKeys(value);

  if (Array.isArray(value) && keys.length !== value.length + 1) {
    return false;
  }

  return keys.every((key) => {
    if (!Predicate.isString(key) || key === "__proto__") {
      return false;
    }

    if (Array.isArray(value) && !isListKey(value, key)) {
      return false;
    }

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    return (
      Predicate.hasProperty(descriptor, "value") &&
      (key === "length" || isPlainNode(descriptor.value, depth + 1))
    );
  });
};

const isPlainJson = (value: unknown): value is Json => isPlainNode(value, 0);

export const json = Schema.declare(isPlainJson, {
  expected: `JSON nested at most ${maxJsonDepth} levels, with plain objects and arrays and no accessors, symbol keys or "__proto__" keys`,
}) satisfies Schema.Codec<Json>;

export const isJson = Schema.is(json);

export const nonNegativeInt = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0)
);

export class DecodeError extends Data.TaggedError("DecodeError")<{
  readonly field: string | null;
  readonly message: string;
}> {}

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1();

const identifier = /^[A-Za-z_$][\w$]*$/u;

const pathSegment = (
  segment: PropertyKey | { readonly key: PropertyKey }
): string => {
  const key = Predicate.isPropertyKey(segment) ? segment : segment.key;

  if (Predicate.isNumber(key)) {
    return `[${key}]`;
  }

  const name = String(key);

  return identifier.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
};

const toDecodeError = (error: Schema.SchemaError): DecodeError =>
  Option.match(Array.head(formatIssue(error.issue).issues), {
    onNone: () => new DecodeError({ field: null, message: error.message }),
    onSome: ({ message, path = [] }) => {
      const field = Array.isReadonlyArrayNonEmpty(path)
        ? path.map(pathSegment).join("").replace(/^\./u, "")
        : null;

      return new DecodeError({
        field,
        message: field === null ? message : `${field}: ${message}`,
      });
    },
  });

export const decodeWith = <A, I>(schema: Schema.Codec<A, I>) => {
  const decode = Schema.decodeUnknownResult(schema);

  return (input: I): Result.Result<A, DecodeError> =>
    Result.mapError(decode(input), toDecodeError);
};

export const decodeJson = <A, I>(
  schema: Schema.Codec<A, I>
): ((body: string) => Result.Result<A, DecodeError>) =>
  decodeWith(Schema.fromJsonString(schema));
