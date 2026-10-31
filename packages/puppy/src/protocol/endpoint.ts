import * as Schema from "effect/Schema";

export const objectKey = Schema.NonEmptyString.check(
  Schema.makeFilter((key) =>
    key.split("/").every((segment) => segment !== "." && segment !== "..")
  )
);

const byteCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const fileClaim = Schema.Struct({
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
    operation: Schema.Literals(["putObject", "createMultipartUpload"]),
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

export const endpointRequest = Schema.Union([startRequest, signRequest]);

export const requestType = Schema.Struct({
  type: Schema.Literals(["start", "sign"]),
});

export type EndpointRequest = typeof endpointRequest.Type;

export type StartRequest = typeof startRequest.Type;

export type SignRequest = typeof signRequest.Type;

export const startResponse = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({
      grant,
      key: objectKey,
      partSize: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    })
  ),
});

export type StartResponse = typeof startResponse.Type;

export const signResponse = Schema.Struct({
  headers: Schema.Record(Schema.String, Schema.String),
  url: Schema.String,
});

export type SignResponse = typeof signResponse.Type;

export const refusalCodes = [
  "bad_input",
  "forbidden",
  "invalid_type",
  "too_large",
] as const;

export const refusalBody = Schema.Struct({
  code: Schema.Literals(refusalCodes),
  message: Schema.String,
});

export type RefusalBody = typeof refusalBody.Type;
