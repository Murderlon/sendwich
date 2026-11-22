import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const isWellFormed = (text: string) => !/\p{Surrogate}/u.test(text);

const wellFormed = (field: string) =>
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

const byteCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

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

const fileClaim = Schema.Struct({
  meta: Schema.optionalKey(Schema.Json),
  name: Schema.String.check(wellFormed("name")),
  relativePath: Schema.NullOr(pathInFolder),
  size: byteCount,
  type: Schema.String,
});

const grant = Schema.NonEmptyString;

const uploadId = Schema.NonEmptyString;

export const startRequest = Schema.Struct({
  files: Schema.NonEmptyArray(fileClaim),
  input: Schema.optionalKey(Schema.Json),
  type: Schema.Literal("start"),
});

export const signRequest = Schema.Union([
  Schema.Struct({
    grant,
    operation: Schema.Literal("putObject"),
    type: Schema.Literal("sign"),
  }),
  Schema.Struct({
    grant,
    operation: Schema.Literal("uploadPart"),
    partNumber: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    type: Schema.Literal("sign"),
    uploadId,
  }),
  Schema.Struct({
    grant,
    operation: Schema.Literals([
      "completeMultipartUpload",
      "abortMultipartUpload",
    ]),
    type: Schema.Literal("sign"),
    uploadId,
  }),
]);

export const openRequest = Schema.Struct({
  grant,
  type: Schema.Literal("open"),
});

export const completeRequest = Schema.Struct({
  grant,
  type: Schema.Literal("complete"),
});

export const requestType = Schema.Struct({
  type: Schema.Literals(["start", "open", "sign", "complete"]),
});

export type OpenRequest = typeof openRequest.Type;

export type CompleteRequest = typeof completeRequest.Type;

export type EndpointRequest =
  | StartRequest
  | OpenRequest
  | SignRequest
  | CompleteRequest;

export type StartRequest = typeof startRequest.Type;

export type SignRequest = typeof signRequest.Type;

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

export interface RouteTypes<Input, Data, Meta = never> {
  readonly "~puppy"?: {
    readonly input: Input;
    readonly data: Data;
    readonly meta: Meta;
  };
}

const refusalCodes = [
  "bad_input",
  "forbidden",
  "invalid_type",
  "not_stored",
  "too_large",
] as const;

export const refusalIssue = Schema.Struct({
  file: Schema.NullOr(Schema.String),
  message: Schema.String,
  path: Schema.Array(Schema.Union([Schema.String, Schema.Number])),
});

export type RefusalIssue = typeof refusalIssue.Type;

export const refusalBody = Schema.Struct({
  code: Schema.Literals(refusalCodes),
  detail: Schema.String,
  issues: Schema.optionalKey(Schema.Array(refusalIssue)),
  message: Schema.String,
});

export type RefusalBody = typeof refusalBody.Type;
