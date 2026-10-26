import { Clock, Context, Crypto, Effect, Layer } from "effect";
import type { HookFailed, HookRejected, StorageFailure } from "./errors.js";
import type { HookError } from "./route.js";
import type { Storage, ObjectHead, ObjectBody, PutOptions } from "./storage.js";
import type { StorageId, UploadId } from "./domain.js";

export type PutOutcome = "written" | "exists";
export type StoreError = StorageFailure;
export interface StoragePort {
  readonly id: StorageId;
  readonly mount: string | null;
  put(
    key: string,
    body: ReadableStream<Uint8Array>,
    options: Omit<PutOptions, "signal">,
  ): Effect.Effect<PutOutcome, StoreError>;
  get(
    key: string,
    range?: { start: number; end?: number },
  ): Effect.Effect<ObjectBody | null, StoreError>;
  head(key: string): Effect.Effect<ObjectHead | null, StoreError>;
  delete(key: string): Effect.Effect<void, StoreError>;
  url(key: string, expiresIn?: number): Effect.Effect<string | null, StoreError>;
}
export class Storages extends Context.Service<
  Storages,
  {
    readonly byId: ReadonlyMap<StorageId, StoragePort>;
  }
>()("puppy/server/Storages") {}

export class Hmac extends Context.Service<
  Hmac,
  {
    sign(secret: string, message: Uint8Array): Effect.Effect<Uint8Array>;
    verify(
      secret: string,
      message: Uint8Array,
      signature: Uint8Array,
    ): Effect.Effect<boolean>;
  }
>()("puppy/server/Hmac") {}

export type CoreServices = Storages | Hmac | Crypto.Crypto;
export const nowMillis = Clock.currentTimeMillis;

export function webCryptoLayer(host: typeof globalThis.crypto): Layer.Layer<Hmac | Crypto.Crypto> {
  // TODO Only host boundary touches crypto.getRandomValues and crypto.subtle.
  // TODO Crypto.make supplies secure random bytes and SHA digest. Hmac uses subtle.importKey, sign, and verify with SHA-256.
  // TODO A rejected subtle call dies with CryptoFailure; no caller can recover from broken WebCrypto. No async functions or ambient randomUUID.
  // TODO Layer.succeed avoids resource lifetime that would require adding a public router.dispose method.
  throw new Error("not implemented");
}
export function storageLayer(storages: readonly Storage[]): Layer.Layer<Storages> {
  // TODO Compile once, reject same id with different implementations, and two storages sharing one mount.
  // TODO put: Effect.tryPromise({ try: (signal) => storage.put(key, body, { ...options, signal }), catch }) where the
  // TODO AlreadyExists rejection becomes the "exists" outcome value, not an error: a collision is a normal receipt branch.
  // TODO Parse every get/head/url result using Schema. A result that breaks the contract dies with InvalidStorageResult. Every other rejection becomes
  // TODO StorageFailure with storage id, operation, key and the original cause.
  // TODO Never head-then-put as an ifAbsent implementation. Parse size, type, uploadId and ranged response sizes at this boundary.
  throw new Error("not implemented");
}
export function newUploadId(): Effect.Effect<UploadId, never, Crypto.Crypto> {
  // TODO Crypto.Crypto.randomBytes(24), encode base64url, refine branded UploadId through its schema.
  // TODO Do not use Random.nextInt for bearer-grant identities. Random is not a cryptographic RNG.
  throw new Error("not implemented");
}
export function invokeUser<A>(
  stage: HookError["stage"],
  callback: () => A | Promise<A>,
): Effect.Effect<A, HookRejected | HookFailed> {
  // TODO Effect.tryPromise({ try: () => Promise.resolve(callback()), catch: fromHook(stage) }).
  // TODO The callback executes inside the thunk so synchronous throws retain their cause as well as Promise rejections.
  throw new Error("not implemented");
}
export function coreLayer(
  storages: readonly Storage[],
  host: typeof globalThis.crypto,
): Layer.Layer<CoreServices> {
  return Layer.mergeAll(storageLayer(storages), webCryptoLayer(host));
}
