// oxlint-disable max-classes-per-file -- D7 keeps the internal tagged errors beside the toPublic table that maps every one of them
import * as Data from "effect/Data";
import * as Match from "effect/Match";

import type { ServerErrorCode, UploadTarget } from "#protocol";
import {
  actionParam,
  completeAction,
  routeParam,
  tokenHeader,
} from "#protocol";

import type { RefErrorCode } from "./errors.js";
import { PuppyError, RefError } from "./errors.js";

export type HookStage =
  | "context"
  | "authorize"
  | "input"
  | "meta"
  | "key"
  | "onUploaded"
  | "onError"
  | "formatError"
  | "read";

class HookRejected extends Data.TaggedError("HookRejected")<{
  readonly stage: HookStage;
  readonly code: ServerErrorCode;
  readonly message: string;
  readonly field: string | undefined;
}> {}

class HookFailed extends Data.TaggedError("HookFailed")<{
  readonly stage: HookStage;
  readonly cause: unknown;
}> {}

export class InvalidHookResult extends Data.TaggedError("InvalidHookResult")<{
  readonly stage: HookStage;
  readonly reason: string;
}> {}

export class CryptoFailure extends Data.TaggedError("CryptoFailure")<{
  readonly operation: "sign" | "verify" | "digest";
  readonly cause: unknown;
}> {}

export type StorageOperation =
  | "put"
  | "get"
  | "head"
  | "url"
  | "delete"
  | "presign";

export class InvalidStorageResult extends Data.TaggedError(
  "InvalidStorageResult"
)<{
  readonly storageId: string;
  readonly operation: StorageOperation;
  readonly key: string;
  readonly reason: string;
}> {}

export class StorageFailure extends Data.TaggedError("StorageFailure")<{
  readonly storageId: string;
  readonly operation: StorageOperation;
  readonly key: string;
  readonly cause: unknown;
}> {}

export class Unroutable extends Data.TaggedError("Unroutable")<{
  readonly status: 404 | 405;
  readonly reason: string;
}> {}

export class OriginRejected extends Data.TaggedError("OriginRejected")<{
  readonly origin: string | null;
}> {}

export class BodyTooLarge extends Data.TaggedError("BodyTooLarge")<{
  readonly limit: number;
}> {}

export class ShortBody extends Data.TaggedError("ShortBody")<{
  readonly expected: number;
  readonly received: number;
}> {}

export class HostRefusedBody extends Data.TaggedError("HostRefusedBody")<{
  readonly reason: string;
}> {}

export type BodyFault = BodyTooLarge | ShortBody | HostRefusedBody;

export class TypeMismatch extends Data.TaggedError("TypeMismatch")<{
  readonly declared: string;
}> {}

export class FileRefused extends Data.TaggedError("FileRefused")<{
  readonly code: "invalid_type" | "too_large";
  readonly reason: string;
  readonly field: string;
}> {}

export class ReceiptCollision extends Data.TaggedError("ReceiptCollision")<{
  readonly key: string;
}> {}

export type RejectionCode = "invalid_type" | "too_large" | "bad_input";

export class UploadRejected extends Data.TaggedError("UploadRejected")<{
  readonly code: RejectionCode;
}> {}

export class BadRequest extends Data.TaggedError("BadRequest")<{
  readonly reason: string;
  readonly field: string | undefined;
}> {}

export class TokenRejected extends Data.TaggedError("TokenRejected")<{
  readonly reason: "invalid" | "purpose" | "expired";
}> {}

export class WrongTransport extends Data.TaggedError("WrongTransport")<{
  readonly target: UploadTarget["kind"];
}> {}

export class UploadNotPresent extends Data.TaggedError("UploadNotPresent")<{
  readonly key: string;
}> {}

export class RefRejected extends Data.TaggedError("RefRejected")<{
  readonly code: Exclude<RefErrorCode, "count">;
}> {}

export class RefCount extends Data.TaggedError("RefCount")<{
  readonly min: number;
  readonly max: number;
  readonly received: number;
}> {}

export class KeyTaken extends Data.TaggedError("KeyTaken")<{
  readonly key: string;
}> {}

export type HookError = HookRejected | HookFailed;

export type UploadFailure =
  | HookError
  | BadRequest
  | TokenRejected
  | WrongTransport
  | Unroutable
  | OriginRejected
  | BodyTooLarge
  | ShortBody
  | HostRefusedBody
  | TypeMismatch
  | FileRefused
  | StorageFailure
  | ReceiptCollision
  | UploadRejected
  | UploadNotPresent;

export type CoreError = UploadFailure | RefRejected | RefCount | KeyTaken;

export type PublicError = PuppyError | RefError;

const refMessages: Readonly<Record<RefRejected["code"], string>> = {
  expired: "The upload ref expired. Upload the file again.",
  invalid: "The upload ref is not valid. Post the ref the upload returned.",
  missing:
    "No upload ref was posted. Upload the file, then post the ref the upload returned.",
  wrong_route:
    "The upload ref belongs to another route. Verify it with the files API of the route that uploaded it.",
};

const completeQuery = `?${routeParam}=<name>&${actionParam}=${completeAction}`;

const transportMessages: Readonly<Record<UploadTarget["kind"], string>> = {
  direct: `The upload token is for a direct upload. PUT the bytes to the presigned URL the authorize response returned, then POST ${completeQuery} with this token.`,
  handler: `The upload token is for an upload through the upload endpoint. PUT the bytes to the upload endpoint with this token in the ${tokenHeader} header instead of posting complete.`,
};

const rejectionMessages: Readonly<Record<RejectionCode, string>> = {
  bad_input:
    "The file ended before its declared size. Upload the whole file again.",
  invalid_type:
    "The file content does not match its declared type. Upload a file of an accepted type.",
  too_large:
    "The file is larger than its declared size. Upload the file again with its real size.",
};

export const toPublic: (error: CoreError) => PublicError = Match.typeTags<
  CoreError,
  PublicError
>()({
  BadRequest: (error) =>
    new PuppyError("bad_input", error.reason, { field: error.field }),
  BodyTooLarge: (error) =>
    new PuppyError(
      "too_large",
      `The body is larger than the declared ${error.limit} bytes. Send exactly the bytes of the file you declared.`
    ),
  FileRefused: (error) =>
    new PuppyError(error.code, error.reason, { field: error.field }),
  HookFailed: (error) =>
    new PuppyError("server", undefined, { cause: error.cause }),
  HookRejected: (error) =>
    new PuppyError(error.code, error.message, { field: error.field }),
  HostRefusedBody: (error) =>
    new PuppyError(
      "too_large",
      `The server framework stopped the upload body at its size limit: ${error.reason} Raise the framework's body size limit, such as BODY_SIZE_LIMIT for SvelteKit's adapter-node, which defaults to 512K.`
    ),
  KeyTaken: (error) =>
    new PuppyError(
      "bad_input",
      `An object already exists at "${error.key}". Choose another key.`,
      { field: "key" }
    ),
  OriginRejected: (error) =>
    new PuppyError(
      "forbidden",
      `The request origin ${error.origin ?? "(none)"} is not allowed. Send uploads from the page's own origin, or list the origin in cors.origins.`
    ),
  ReceiptCollision: (error) =>
    new PuppyError(
      "server",
      `The key "${error.key}" already belongs to another upload or object. Include file.id in the key that the route's key() returns, so every upload gets its own key.`
    ),
  RefCount: (error) =>
    new RefError(
      "count",
      error.received < error.min
        ? `Post at least ${error.min} upload refs, and ${error.received} were posted.`
        : `Post at most ${error.max} upload refs, and ${error.received} were posted.`
    ),
  RefRejected: (error) => new RefError(error.code, refMessages[error.code]),
  ShortBody: (error) =>
    new PuppyError(
      "bad_input",
      `The body ended after ${error.received} of the declared ${error.expected} bytes. Upload the whole file again.`
    ),
  StorageFailure: (error) =>
    new PuppyError("server", undefined, { cause: error }),
  TokenRejected: (error) =>
    error.reason === "expired"
      ? new PuppyError("expired")
      : new PuppyError(
          "forbidden",
          "The upload token is not valid for this upload. Start the upload again."
        ),
  TypeMismatch: (error) =>
    new PuppyError(
      "invalid_type",
      `The file content is not ${error.declared}. Upload a real ${error.declared} file.`
    ),
  Unroutable: (error) => new PuppyError("bad_input", error.reason),
  UploadNotPresent: () =>
    new PuppyError(
      "bad_input",
      "Nothing has reached the presigned URL for this upload yet. PUT the bytes to the presigned URL first, then post complete again."
    ),
  UploadRejected: (error) =>
    new PuppyError(error.code, rejectionMessages[error.code]),
  WrongTransport: (error) =>
    new PuppyError("forbidden", transportMessages[error.target]),
});

export const fromHook =
  (stage: HookStage) =>
  (cause: unknown): HookError =>
    cause instanceof PuppyError
      ? new HookRejected({
          code: cause.code,
          field: cause.field,
          message: cause.message,
          stage,
        })
      : new HookFailed({ cause, stage });
