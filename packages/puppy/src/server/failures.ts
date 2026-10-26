// oxlint-disable max-classes-per-file -- D7 keeps the internal tagged errors beside the toPublic table that maps every one of them
import * as Data from "effect/Data";
import * as Match from "effect/Match";

import type { ServerErrorCode } from "#protocol";

import type { RefError } from "./errors.js";
import { PuppyError } from "./errors.js";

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

export type HookError = HookRejected | HookFailed;

export type CoreError = HookError;

export type PublicError = PuppyError | RefError;

export const toPublic: (error: CoreError) => PublicError = Match.typeTags<
  CoreError,
  PublicError
>()({
  HookFailed: (error) =>
    new PuppyError("server", undefined, { cause: error.cause }),
  HookRejected: (error) =>
    new PuppyError(error.code, error.message, { field: error.field }),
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
