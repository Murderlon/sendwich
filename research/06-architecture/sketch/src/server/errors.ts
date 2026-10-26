import { Data, Match } from "effect";
import type { ServerErrorCode } from "#protocol";

// TODO Public boundary classes. Users throw PuppyError from hooks, throw AlreadyExists from their storage, and catch
// TODO RefError from files.verify. They stay plain Error subclasses: a Data.TaggedError in a public export would put
// TODO Effect's YieldableError and Pipeable in puppy/server's .d.ts, which AGENTS.md forbids.
export class PuppyError extends Error {
  readonly code: ServerErrorCode;
  readonly field: string | undefined;
  constructor(
    code: ServerErrorCode,
    message?: string,
    options?: { readonly field?: string | undefined; readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = "PuppyError";
    this.code = code;
    this.field = options?.field;
    // TODO Choose an actionable per-code default message when omitted. Retain cause, never serialize it.
  }
}
export class AlreadyExists extends Error {
  readonly key: string;
  constructor(key: string, options?: ErrorOptions) {
    super(`Object already exists at ${key}. Choose another key.`, options);
    this.name = "AlreadyExists";
    this.key = key;
  }
}
export type RefErrorCode = "missing" | "invalid" | "expired" | "wrong_route" | "count";
export class RefError extends Error {
  readonly code: RefErrorCode;
  constructor(code: RefErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RefError";
    this.code = code;
  }
}

// TODO Internal failures. Every Effect inside puppy/server fails with these, never with the public classes, so each
// TODO signature names exactly what can go wrong and recovery is Effect.catchTag, not code inspection.
export class BadRequest extends Data.TaggedError("BadRequest")<{
  readonly reason: string;
  readonly field?: string;
}> {}
export class OriginRejected extends Data.TaggedError("OriginRejected")<{
  readonly origin: string | null;
}> {}
export class TokenRejected extends Data.TaggedError("TokenRejected")<{
  readonly reason: "malformed" | "signature" | "expired" | "wrong_route" | "wrong_transport";
}> {}
export class BodyTooLarge extends Data.TaggedError("BodyTooLarge")<{
  readonly limit: number;
  readonly received: number;
}> {}
export class ShortBody extends Data.TaggedError("ShortBody")<{
  readonly expected: number;
  readonly received: number;
}> {}
export class TypeMismatch extends Data.TaggedError("TypeMismatch")<{
  readonly declared: string;
  readonly sniffed: string | null;
}> {}
export class HookRejected extends Data.TaggedError("HookRejected")<{
  readonly stage: "authorize" | "key" | "onUploaded" | "onError" | "formatError" | "serve";
  readonly code: ServerErrorCode;
  readonly message: string;
  readonly field?: string;
}> {}
export class HookFailed extends Data.TaggedError("HookFailed")<{
  readonly stage: HookRejected["stage"];
  readonly cause: unknown;
}> {}
export class StorageFailure extends Data.TaggedError("StorageFailure")<{
  readonly storageId: string;
  readonly operation: "put" | "get" | "head" | "delete" | "url";
  readonly key: string;
  readonly cause: unknown;
}> {}
export class ReceiptCollision extends Data.TaggedError("ReceiptCollision")<{
  readonly key: string;
  readonly reason: "foreign_object" | "foreign_receipt" | "missing_receipt";
}> {}
export class UploadRejected extends Data.TaggedError("UploadRejected")<{
  readonly key: string;
  readonly code: ServerErrorCode;
}> {}
export class RefRejected extends Data.TaggedError("RefRejected")<{
  readonly code: RefErrorCode;
}> {}

// TODO Defect payloads. These are bugs or broken contracts that no caller recovers from, so they never appear in an
// TODO error channel. Code raises them with Effect.die, and edge.toPromise turns any defect into a redacted server
// TODO PuppyError with the payload as its cause, so the developer still sees which storage, hook or crypto call broke.
export class InvalidHookResult extends Data.TaggedError("InvalidHookResult")<{
  readonly stage: HookRejected["stage"];
  readonly reason: string;
}> {}
export class InvalidStorageResult extends Data.TaggedError("InvalidStorageResult")<{
  readonly storageId: string;
  readonly operation: StorageFailure["operation"];
  readonly key: string;
  readonly reason: string;
}> {}
export class CryptoFailure extends Data.TaggedError("CryptoFailure")<{
  readonly operation: "sign" | "verify" | "random";
  readonly cause: unknown;
}> {}

export type CoreError =
  | BadRequest
  | OriginRejected
  | TokenRejected
  | BodyTooLarge
  | ShortBody
  | TypeMismatch
  | HookRejected
  | HookFailed
  | StorageFailure
  | ReceiptCollision
  | UploadRejected
  | RefRejected;

export type PublicError = PuppyError | RefError;

export const toPublic: (error: CoreError) => PublicError = Match.typeTags<CoreError, PublicError>()({
  // TODO One exhaustive table is the only place a CoreError becomes a public error. Adding a tag without a row is a
  // TODO type error. Messages say how to fix; storage causes are kept on the PuppyError but never serialized.
  BadRequest: (error) => new PuppyError("bad_input", error.reason, { field: error.field }),
  OriginRejected: () => new PuppyError("forbidden", "Request origin does not match the upload endpoint"),
  TokenRejected: (error) =>
    error.reason === "expired"
      ? new PuppyError("expired", "Upload token expired. Request a new one.")
      : new PuppyError("forbidden", "Upload token is not valid for this request"),
  BodyTooLarge: (error) => new PuppyError("too_large", `File exceeds ${error.limit} bytes`),
  ShortBody: (error) =>
    new PuppyError("bad_input", `Expected ${error.expected} bytes, received ${error.received}`),
  TypeMismatch: (error) =>
    new PuppyError("invalid_type", `File content does not match ${error.declared}`),
  HookRejected: (error) => new PuppyError(error.code, error.message, { field: error.field }),
  HookFailed: (error) =>
    new PuppyError("server", `${error.stage} failed`, { cause: error.cause }),
  StorageFailure: (error) =>
    new PuppyError("server", `Storage ${error.storageId} ${error.operation} failed`, {
      cause: error,
    }),
  ReceiptCollision: (error) =>
    new PuppyError("server", `Key ${error.key} is already taken. Make the route's key unique.`),
  UploadRejected: (error) => new PuppyError(error.code, "This upload was rejected. Upload again."),
  RefRejected: (error) => new RefError(error.code, "Ref is not valid for this route"),
});

export function fromHook(stage: HookRejected["stage"]): (thrown: unknown) => HookRejected | HookFailed {
  // TODO A thrown PuppyError becomes HookRejected with its code and message, so the user's intent reaches the wire.
  // TODO Anything else becomes HookFailed with the cause kept, and reaches the client as a redacted server error.
  throw new Error("not implemented");
}
