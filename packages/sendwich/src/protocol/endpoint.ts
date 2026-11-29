import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const isWellFormed = (text: string) => !/\p{Surrogate}/u.test(text);

export const wellFormed = (field: string) =>
  Schema.makeFilter(
    (text: string) =>
      isWellFormed(text) ||
      `${field} ${JSON.stringify(text.slice(0, 80))} holds a lone UTF-16 surrogate, which no URL can carry. Send the ${field} as well-formed Unicode text.`
  );

export const objectKey = Schema.NonEmptyString.check(
  wellFormed("key"),
  Schema.makeFilter((key: string) =>
    key.split("/").every((segment) => segment !== "." && segment !== "..")
  )
);

const maxPathLength = 1024;

export const pathInFolder = Schema.String.check(
  wellFormed("relativePath"),
  Schema.isMaxCodePoints(maxPathLength, {
    message: `relativePath is longer than ${maxPathLength} characters, counting each Unicode code point once. Add the file with a relativePath of at most ${maxPathLength} characters, such as "trip/day-1/photo.jpg".`,
  }),
  Schema.makeFilter(
    (path: string) =>
      path
        .split("/")
        .every(
          (segment) => segment !== "" && segment !== "." && segment !== ".."
        ) ||
      `relativePath ${JSON.stringify(path.slice(0, 80))} is not a path inside the dropped folder. Add the file with a relativePath of at most ${maxPathLength} characters such as "trip/day-1/photo.jpg", without a leading "/" and without empty, "." or ".." segments.`
  )
);

interface Labeled {
  readonly name: string;
  readonly relativePath: string | null;
}

export const labelOf = ({ name, relativePath }: Labeled) =>
  relativePath ?? name;

export const keyClash = (
  named: readonly (readonly [file: Labeled, key: string])[],
  namer: string
): Option.Option<string> => {
  const firstByKey = new Map<string, Labeled>();

  for (const [file, key] of named) {
    const first = firstByKey.get(key);

    if (first !== undefined) {
      return Option.some(
        `${labelOf(first)} and ${labelOf(file)} would both upload to the key "${key}", so one would overwrite the other. Return a key from ${namer} that includes the file's relativePath or a random id, so each file in a batch gets its own key.`
      );
    }

    firstByKey.set(key, file);
  }

  return Option.none();
};

const grant = Schema.NonEmptyString;

const uploadId = Schema.NonEmptyString;

export const startResponse = Schema.Struct({
  complete: Schema.Boolean,
  files: Schema.NonEmptyArray(
    Schema.Struct({
      grant,
      key: objectKey,
      partSize: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    })
  ),
});

export const openResponse = Schema.Struct({
  grant,
  uploadId,
});

export const signResponse = Schema.Struct({
  headers: Schema.Record(Schema.String, Schema.String),
  url: Schema.URLFromString,
});

export const completeResponse = Schema.Struct({
  data: Schema.optionalKey(Schema.Unknown),
});

const refusalIssue = Schema.Struct({
  file: Schema.NullOr(Schema.String),
  message: Schema.String,
  path: Schema.Array(Schema.Union([Schema.String, Schema.Number])),
});

export const refusalBody = Schema.Struct({
  code: Schema.Literals([
    "bad_input",
    "forbidden",
    "invalid_type",
    "not_stored",
    "too_large",
  ]),
  detail: Schema.String,
  issues: Schema.optionalKey(Schema.Array(refusalIssue)),
  message: Schema.String,
});
