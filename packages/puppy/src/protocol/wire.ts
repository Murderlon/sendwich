import type {
  DataErrorCode,
  ErrorHint,
  HintErrorCode,
  ServerErrorCode,
} from "./errors.js";
import {
  errorHints,
  errorPolicy,
  isDataErrorCode,
  isHintErrorCode,
  isServerErrorCode,
} from "./errors.js";
import type { Decoder, Json } from "./json.js";
import {
  anyJson,
  count,
  dictionary,
  fail,
  fields,
  flag,
  hasKey,
  list,
  literal,
  nullable,
  optional,
  text,
} from "./json.js";
import type { AcceptRule, RestrictionConfig } from "./restrictions.js";

export const routeParam = "route";

export const tokenHeader = "x-puppy-token";

export interface WireFile {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly relativePath: string | null;
  readonly meta: Json;
}

export interface AuthorizeRequest {
  readonly input?: Json | undefined;
  readonly files: readonly WireFile[];
}

export interface UploadTarget {
  readonly kind: "handler";
  readonly url: string;
  readonly method: "PUT";
}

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

export type RouteConfigJson = Readonly<Record<string, RestrictionConfig>>;

interface WireErrorOf<Code extends ServerErrorCode> {
  readonly code: Code;
  readonly message: string;
  readonly retryable: boolean;
}

export type WireError<Data = Json> =
  | (WireErrorOf<Extract<ServerErrorCode, DataErrorCode>> & {
      readonly data: Data;
    })
  | (WireErrorOf<Extract<ServerErrorCode, HintErrorCode>> & {
      readonly hint?: ErrorHint | undefined;
    })
  | WireErrorOf<Exclude<ServerErrorCode, DataErrorCode | HintErrorCode>>;

export const wireFile: Decoder<WireFile> = fields((read) => ({
  meta: read("meta", anyJson),
  name: read("name", text),
  relativePath: read("relativePath", nullable(text)),
  size: read("size", count),
  type: read("type", text),
}));

export const authorizeRequest: Decoder<AuthorizeRequest> = fields((read) => ({
  files: read("files", list(wireFile, 1)),
  input: read("input", optional(anyJson)),
}));

const uploadTargets = {
  handler: fields((read) => ({
    kind: "handler",
    method: read("method", literal("PUT")),
    url: read("url", text),
  })),
} satisfies {
  readonly [Kind in UploadTarget["kind"]]: Decoder<
    Extract<UploadTarget, { readonly kind: Kind }>
  >;
};

export const uploadTargetKind: Decoder<UploadTarget["kind"]> = (
  value,
  field
) => {
  const kind = text(value, field);

  return hasKey(uploadTargets, kind)
    ? kind
    : fail(field, `one of ${Object.keys(uploadTargets).join(", ")}`);
};

export const uploadTarget: Decoder<UploadTarget> = (value, field) =>
  uploadTargets[fields((read) => read("kind", uploadTargetKind))(value, field)](
    value,
    field
  );

export const authorizeResponse: Decoder<AuthorizeResponse> = fields((read) => ({
  files: read(
    "files",
    list(
      fields((file) => ({
        id: file("id", text),
        target: file("target", uploadTarget),
        token: file("token", text),
      }))
    )
  ),
}));

export const completedResponse: Decoder<CompletedResponse> = fields((read) => ({
  id: read("id", text),
  key: read("key", text),
  ref: read("ref", text),
  result: read("result", anyJson),
  url: read("url", nullable(text)),
}));

const acceptRule: Decoder<AcceptRule> = fields((read) => ({
  maxSize: read("maxSize", count),
  pattern: read("pattern", text),
}));

export const routeConfigJson: Decoder<RouteConfigJson> = dictionary(
  fields((read) => ({
    accept: read("accept", list(acceptRule, 1)),
    inputRequired: read("inputRequired", flag),
    maxFiles: read("maxFiles", count),
  }))
);

const serverErrorCode: Decoder<ServerErrorCode> = (value, field) => {
  const code = text(value, field);

  return hasKey(errorPolicy, code) && isServerErrorCode(code)
    ? code
    : fail(field, "a puppy error code");
};

export const wireError: Decoder<WireError> = fields((read): WireError => {
  const code = read("code", serverErrorCode);
  const message = read("message", text);
  const retryable = read("retryable", flag);

  if (isDataErrorCode(code)) {
    return { code, data: read("data", anyJson), message, retryable };
  }

  if (isHintErrorCode(code)) {
    return {
      code,
      hint: read("hint", optional(literal(...errorHints))),
      message,
      retryable,
    };
  }

  return { code, message, retryable };
});
