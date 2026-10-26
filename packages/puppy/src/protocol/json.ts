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

export type JsonSafe<T> = T extends string | number | boolean | null
  ? T
  : T extends (...args: never[]) => void
    ? never
    : T extends
          | Date
          | Map<unknown, unknown>
          | Set<unknown>
          | PromiseLike<unknown>
      ? never
      : T extends readonly unknown[]
        ? { [K in keyof T]: JsonSafe<T[K]> }
        : T extends object
          ? { [K in keyof T]: JsonSafe<T[K]> }
          : never;

const maxJsonDepth = 64;

const isLeaf = (json: Json): json is null | boolean | number | string =>
  json === null || !Predicate.isObjectOrArray(json);

const isList = (node: JsonList | JsonRecord): node is JsonList =>
  Array.isArray(node);

const holdsPlainData = (node: JsonList | JsonRecord): boolean => {
  const keys = Reflect.ownKeys(node);

  const plainKeys = isList(node)
    ? Object.getPrototypeOf(node) === globalThis.Array.prototype &&
      keys.length === node.length + 1
    : keys.every((key) => Predicate.isString(key) && key !== "__proto__");

  return (
    plainKeys &&
    keys.every((key) =>
      Predicate.hasProperty(Object.getOwnPropertyDescriptor(node, key), "value")
    )
  );
};

const isPlainTree = (json: Json, depth: number): boolean =>
  isLeaf(json) ||
  (depth < maxJsonDepth &&
    holdsPlainData(json) &&
    (isList(json) ? json : Object.values(json)).every((child) =>
      isPlainTree(child, depth + 1)
    ));

export const json = Schema.Json.check(
  Schema.makeFilter((value: Json) => isPlainTree(value, 0), {
    expected: `JSON nested at most ${maxJsonDepth} levels, with no accessors, symbol keys or "__proto__" keys`,
  })
) satisfies Schema.Codec<Json>;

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
