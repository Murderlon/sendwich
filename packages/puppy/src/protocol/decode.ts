import * as Array from "effect/Array";
import * as Data from "effect/Data";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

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
