// oxlint-disable max-classes-per-file -- D7 keeps the internal tagged errors beside the toPublic table that maps every one of them
import * as Data from "effect/Data";
import * as Match from "effect/Match";

import type { ServerErrorCode } from "#protocol";

import type { RefErrorCode } from "./errors.js";
import { PuppyError, RefError } from "./errors.js";

export type HookStage =
  | "authorize"
  | "key"
  | "onUploaded"
  | "onError"
  | "formatError";

export class HookRejected extends Data.TaggedError("HookRejected")<{
  readonly stage: HookStage;
  readonly code: ServerErrorCode;
  readonly message: string;
  readonly field: string | undefined;
}> {}

export class HookFailed extends Data.TaggedError("HookFailed")<{
  readonly stage: HookStage;
  readonly cause: unknown;
}> {}

export class InvalidHookResult extends Data.TaggedError("InvalidHookResult")<{
  readonly stage: HookStage;
  readonly reason: string;
}> {}

export class CryptoFailure extends Data.TaggedError("CryptoFailure")<{
  readonly operation: "sign" | "verify";
  readonly cause: unknown;
}> {}

export class BadRequest extends Data.TaggedError("BadRequest")<{
  readonly reason: string;
  readonly field: string | undefined;
}> {}

export class TokenRejected extends Data.TaggedError("TokenRejected")<{
  readonly reason: "invalid" | "purpose" | "expired";
}> {}

export class RefRejected extends Data.TaggedError("RefRejected")<{
  readonly code: Extract<RefErrorCode, "invalid" | "expired">;
}> {}

export type HookError = HookRejected | HookFailed;

export type CoreError = HookError | BadRequest | TokenRejected | RefRejected;

export type PublicError = PuppyError | RefError;

const refMessages: Readonly<Record<RefRejected["code"], string>> = {
  expired: "The upload ref expired. Upload the file again.",
  invalid: "The upload ref is not valid. Post the ref the upload returned.",
};

export const toPublic: (error: CoreError) => PublicError = Match.typeTags<
  CoreError,
  PublicError
>()({
  BadRequest: (error) =>
    new PuppyError("bad_input", error.reason, { field: error.field }),
  HookFailed: (error) =>
    new PuppyError("server", undefined, { cause: error.cause }),
  HookRejected: (error) =>
    new PuppyError(error.code, error.message, { field: error.field }),
  RefRejected: (error) => new RefError(error.code, refMessages[error.code]),
  TokenRejected: (error) =>
    error.reason === "expired"
      ? new PuppyError("expired")
      : new PuppyError(
          "forbidden",
          "The upload token is not valid for this upload. Start the upload again."
        ),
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
