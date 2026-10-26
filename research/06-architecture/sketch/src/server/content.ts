import type { Effect, Scope } from "effect";
import type { Grant } from "./domain.js";
import type { CoreServices, StoragePort, StoreError } from "./services.js";
import type { BodyTooLarge, ShortBody, TypeMismatch } from "./errors.js";
import type { CoreRoute } from "./route.js";
import type { VerdictWitness } from "./receipts.js";

export type BodyFault = BodyTooLarge | ShortBody;

export interface CheckedBody {
  readonly body: ReadableStream<Uint8Array>;
  readonly fault: Effect.Effect<BodyFault | null>;
}

export function checkedBody(
  grant: Grant,
  body: ReadableStream<Uint8Array> | null,
): Effect.Effect<CheckedBody, TypeMismatch | ShortBody, Scope.Scope> {
  // TODO Acquire reader with scoped cancellation. Read min(size, sniffWindow) bytes across chunks, or to EOF.
  // TODO sniff(lookupType(grant.file.type)) before storage.put is called. Mismatch fails TypeMismatch, a prefix cut short by EOF fails ShortBody.
  // TODO Re-emit prefix exactly once, then pull with backpressure through a TransformStream counting every byte.
  // TODO Crossing signed exact size records BodyTooLarge; EOF short records ShortBody.
  // TODO The guard RECORDS its own fault before erroring the stream, so a storage that wraps or swallows the stream
  // TODO error cannot change the code the client sees. Do not tee or buffer the whole upload.
  throw new Error("not implemented");
}

export function publishHandler(
  route: CoreRoute,
  grant: Grant,
  request: Request,
): Effect.Effect<
  VerdictWitness | "exists",
  TypeMismatch | ShortBody | StoreError,
  CoreServices
> {
  // TODO Effect.scoped around checkedBody plus storage.put(..., ifAbsent:true, uploadId:id).
  // TODO No Content-Length trust. Validate it if present, but count actual bytes independently to EOF.
  // TODO put failed: Effect.catchTag("StorageFailure") yields fault ?? the StorageFailure. The guard's fault wins, so too_large stays too_large behind any storage.
  // TODO put "written" and fault null: head must show our uploadId/size/type, then return a stored verdict.
  // TODO put "written" but fault set: the storage published a broken body, violating atomic publish. Return a
  // TODO rejected verdict with the fault code. Never delete. The storage conformance kit exists to prevent this.
  // TODO put "exists": return "exists"; the caller re-enters receipts.resume, which inspects the owner.
  throw new Error("not implemented");
}

export function verifyObject(
  storage: StoragePort,
  grant: Grant,
): Effect.Effect<VerdictWitness, StoreError, CoreServices> {
  // TODO Used by handler recovery of owned pending bytes after a crash, and later by direct-upload complete. Never deletes.
  // TODO head null: caller's problem (resume handles absence). head.uploadId !== grant.id: server collision, untouched.
  // TODO Exact head size and normalized type must match grant. Oversize: rejected too_large. Undersize: rejected bad_input.
  // TODO Type mismatch: rejected invalid_type. Then get({range:{start:0,end:min(size,sniffWindow)-1}}) and sniff;
  // TODO a storage that ignores range: read the prefix and cancel. Failed sniff: rejected invalid_type.
  // TODO All checks pass: stored verdict with VerifiedBytes. The caller records the verdict create-only.
  throw new Error("not implemented");
}
