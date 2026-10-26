import type { Effect } from "effect";
import type { Json, TokenPayload, RefPayload } from "#protocol";
import type { BadRequest, InvalidHookResult } from "./errors.js";

declare const brand: unique symbol;
export type StorageId = string & { readonly [brand]: "StorageId" };
export type UploadId = string & { readonly [brand]: "UploadId" };
export type StorageKey = string & { readonly [brand]: "StorageKey" };
export type EpochMillis = number & { readonly [brand]: "EpochMillis" };
export type Grant = Omit<TokenPayload, "id" | "key" | "storageId" | "issuedAt" | "expiresAt"> & {
  readonly id: UploadId;
  readonly key: StorageKey;
  readonly storageId: StorageId;
  readonly issuedAt: EpochMillis;
  readonly expiresAt: EpochMillis;
};
export type TrustedRef = Omit<RefPayload, "id" | "key" | "storageId" | "expiresAt"> & {
  readonly id: UploadId;
  readonly key: StorageKey;
  readonly storageId: StorageId;
  readonly expiresAt: EpochMillis;
};
export type FileIdentity = Pick<Grant, "id" | "key" | "storageId" | "route">;
export type VerifiedBytes = FileIdentity & { readonly size: number; readonly type: string };
export type RejectionCode = "invalid_type" | "too_large" | "bad_input";
export type Rejection = FileIdentity & {
  readonly code: RejectionCode;
  readonly observed: { readonly size: number; readonly type: string };
};
export function parseStorageKey(value: unknown): Effect.Effect<StorageKey, BadRequest> {
  // TODO Schema at entry, reject any '..', leading '/', backslash, NUL/control and reserved .puppy/ prefix.
  // TODO The key hook caller turns BadRequest into an InvalidHookResult defect, since a bad key is the developer's bug, not the client's.
  // TODO No decoding here. HTTP paths decode once before this boundary. Internal receipt keys have a separate private constructor.
  throw new Error("not implemented");
}
export function parseJsonSafe<A>(
  stage: InvalidHookResult["stage"],
  value: A,
): Effect.Effect<Json> {
  // TODO A non-JSON hook result is the developer's bug, so it dies with InvalidHookResult naming the stage; no second JSON validator. Reject nonfinite values and cycles.
  throw new Error("not implemented");
}
