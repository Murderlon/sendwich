import * as Schema from "effect/Schema";

export const objectKey = Schema.NonEmptyString.check(
  Schema.makeFilter((key) =>
    key.split("/").every((segment) => segment !== "." && segment !== "..")
  )
);

const byteCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const fileClaim = Schema.Struct({
  name: Schema.String,
  size: byteCount,
  type: Schema.String,
});

const grant = Schema.NonEmptyString;

const uploadId = Schema.NonEmptyString;

export const startRequest = Schema.Struct({
  files: Schema.NonEmptyArray(fileClaim),
  input: Schema.optionalKey(Schema.Unknown),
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

export interface RouteTypes<Input, Data> {
  readonly "~puppy"?: { readonly input: Input; readonly data: Data };
}

const refusalCodes = [
  "bad_input",
  "forbidden",
  "invalid_type",
  "not_stored",
  "too_large",
] as const;

export const refusalBody = Schema.Struct({
  code: Schema.Literals(refusalCodes),
  message: Schema.String,
});

export type RefusalBody = typeof refusalBody.Type;
