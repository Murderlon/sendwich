import type { Effect } from "effect";
import type { Grant, TrustedRef } from "./domain.js";
import type { CoreRouter } from "./route.js";
import type { CoreServices } from "./services.js";
import type { RefRejected, TokenRejected } from "./errors.js";

export function signGrant(
  router: CoreRouter,
  grant: Grant,
): Effect.Effect<string, never, CoreServices> {
  // TODO Encode versioned purpose-separated payload; HMAC SHA-256 over exact encoded bytes with current key.
  throw new Error("not implemented");
}
export function verifyGrant(
  router: CoreRouter,
  encoded: string,
  expectedRoute?: string,
): Effect.Effect<Grant, TokenRejected, CoreServices> {
  // TODO Bound encoded length, decode envelope, verify all eligible rotating secrets with Hmac.verify.
  // TODO Authenticate original bytes before parsing claims. Parse TokenPayload then Schema-refine branded fields.
  // TODO purpose/version, Clock time >= expiresAt, known route, expected query route, storage id, and key all checked once.
  // TODO Storage mismatch or removed route is TokenRejected expired; malformed signature/payload is TokenRejected signature.
  // TODO Never run hooks on either. A handler token presented with another transport is TokenRejected wrong_transport.
  // TODO Validate grant against immutable receipt identity before any content or receipt mutation.
  throw new Error("not implemented");
}
export function signRef(
  router: CoreRouter,
  grant: Grant,
): Effect.Effect<string, never, CoreServices> {
  // TODO Use Clock now plus router.refTtlMillis, signed at every response by receipts.respond. Never persisted.
  // TODO Ref includes route/storage/id/key/claims; domain-separate purpose from upload tokens.
  throw new Error("not implemented");
}
export function verifyRefTicket(
  router: CoreRouter,
  encoded: string,
): Effect.Effect<TrustedRef, RefRejected, CoreServices> {
  // TODO Same authenticated envelope decoder, separate purpose schema, TTL and storage-id rules.
  throw new Error("not implemented");
}
