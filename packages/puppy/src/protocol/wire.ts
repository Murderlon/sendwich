import * as Schema from "effect/Schema";

import { nonNegativeInt } from "./decode.js";
import type {
  DataErrorCode,
  ErrorHint,
  HintErrorCode,
  PlainErrorCode,
} from "./errors.js";
import {
  dataErrorCodes,
  errorHints,
  hintErrorCodes,
  plainErrorCodes,
} from "./errors.js";
import type { Json } from "./json.js";
import { json } from "./json.js";
import type { RouteConfig } from "./restrictions.js";
import { restrictionConfig } from "./restrictions.js";

export const routeParam = "route";

export const actionParam = "action";

export const completeAction = "complete";

export const tokenHeader = "x-puppy-token";

export interface WireFile {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly relativePath: string | null;
  readonly meta: Json;
}

export interface AuthorizeRequest {
  readonly input?: Json;
  readonly files: readonly WireFile[];
}

export type UploadTarget =
  | {
      readonly kind: "handler";
      readonly url: string;
      readonly method: "PUT";
    }
  | {
      readonly kind: "direct";
      readonly url: string;
      readonly method: "PUT";
      readonly headers: Readonly<Record<string, string>>;
    };

export interface AuthorizedFile {
  readonly id: string;
  readonly token: string;
  readonly target: UploadTarget;
}

export interface AuthorizeResponse {
  readonly files: readonly AuthorizedFile[];
}

export interface CompletedResponse<Result = Json> {
  readonly id: string;
  readonly key: string;
  readonly url: string | null;
  readonly ref: string;
  readonly result: Result;
}

export type RouteConfigJson = Readonly<Record<string, RouteConfig>>;

interface WireErrorOf<Code> {
  readonly code: Code;
  readonly message: string;
  readonly retryable: boolean;
}

export type WireError<Data = Json> =
  | (WireErrorOf<DataErrorCode> & { readonly data: Data })
  | (WireErrorOf<HintErrorCode> & { readonly hint?: ErrorHint })
  | WireErrorOf<PlainErrorCode>;

export const wireFileFields = {
  meta: json,
  name: Schema.String,
  relativePath: Schema.NullOr(Schema.String),
  size: nonNegativeInt,
  type: Schema.String,
};

export const wireFile = Schema.Struct(
  wireFileFields
) satisfies Schema.Codec<WireFile>;

export const authorizeRequest = Schema.Struct({
  files: Schema.Array(wireFile).check(Schema.isMinLength(1)),
  input: Schema.optionalKey(json),
}) satisfies Schema.Codec<AuthorizeRequest>;

export const uploadTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("handler"),
    method: Schema.Literal("PUT"),
    url: Schema.String,
  }),
  Schema.Struct({
    headers: Schema.Record(Schema.String, Schema.String),
    kind: Schema.Literal("direct"),
    method: Schema.Literal("PUT"),
    url: Schema.String,
  }),
]).annotate({
  expected: 'an upload target of kind "handler" or "direct"',
}) satisfies Schema.Codec<UploadTarget>;

export const targetKind = Schema.Literals(
  uploadTarget.members.map((member) => member.fields.kind.literal)
) satisfies Schema.Codec<UploadTarget["kind"]>;

export const authorizeResponse = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      target: uploadTarget,
      token: Schema.String,
    })
  ),
}) satisfies Schema.Codec<AuthorizeResponse>;

export const completedResponse = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  ref: Schema.String,
  result: json,
  url: Schema.NullOr(Schema.String),
}) satisfies Schema.Codec<CompletedResponse>;

export const routeConfigJson = Schema.Record(
  Schema.String,
  restrictionConfig
) satisfies Schema.Codec<RouteConfigJson>;

const errorFields = <Code extends string>(code: Code) => ({
  code: Schema.Literal(code),
  message: Schema.String,
  retryable: Schema.Boolean,
});

export const wireError = Schema.Union([
  ...dataErrorCodes.map((code) =>
    Schema.Struct({ ...errorFields(code), data: json })
  ),
  ...hintErrorCodes.map((code) =>
    Schema.Struct({
      ...errorFields(code),
      hint: Schema.optionalKey(Schema.Literals(errorHints)),
    })
  ),
  ...plainErrorCodes.map((code) => Schema.Struct(errorFields(code))),
]).annotate({
  expected: "an error with a puppy error code",
}) satisfies Schema.Codec<WireError>;
