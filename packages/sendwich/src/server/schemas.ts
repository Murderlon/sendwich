import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  acceptList,
  objectKey,
  pathInFolder,
  sizeBytes,
  wellFormed,
} from "#protocol";
import type { Issue } from "#protocol/types";

const checkedBy = <A>(check: (value: A) => Result.Result<unknown, Issue>) =>
  Schema.makeFilter((value: A) =>
    Result.match(check(value), {
      onFailure: ({ message, path }) =>
        path.length === 0 ? message : { issue: message, path },
      onSuccess: () => true,
    })
  );

export const keySchema = Schema.String.check(checkedBy(objectKey));

export const acceptSchema = Schema.Array(Schema.String).check(
  checkedBy(acceptList)
);

export const sizeSchema = Schema.Union([Schema.Finite, Schema.String]).pipe(
  Schema.decodeTo(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    SchemaTransformation.transformEffect({
      decode: (size, options) =>
        Effect.fromResult(sizeBytes(size)).pipe(
          Effect.mapError(
            ({ message }) =>
              new SchemaIssue.InvalidValue({ message }, size, options)
          )
        ),
      encode: Effect.succeed,
    })
  )
);

const byteCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const fileClaim = Schema.Struct({
  meta: Schema.optionalKey(Schema.Json),
  name: Schema.String.check(checkedBy(wellFormed("name"))),
  relativePath: Schema.NullOr(Schema.String.check(checkedBy(pathInFolder))),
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
