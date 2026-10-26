import type { ObjectHead } from "./storage.js";
import type { CoreRoute, CoreRouter } from "./route.js";
import type { Effect } from "effect";
import type { CoreError, RefRejected } from "./errors.js";
import type { CoreServices } from "./services.js";

export type UploadBody = ReadableStream<Uint8Array> | Blob | Uint8Array | Response;
export type FormValue = Exclude<ReturnType<FormData["get"]>, null>;
export type VerifiedFile<Claims> = {
  readonly id: string;
  readonly key: string;
  readonly url: string | null;
  readonly size: number;
  readonly type: string;
  readonly claims: Claims;
  delete(): Promise<void>;
};
export interface FilesApi<Claims> {
  put(
    key: string,
    body: UploadBody,
    options: { type: string },
  ): Promise<{ key: string; url: string | null; size: number; type: string }>;
  url(key: string, options?: { expiresIn?: string | number }): Promise<string | null>;
  head(key: string): Promise<Pick<ObjectHead, "size" | "type"> | null>;
  delete(key: string): Promise<void>;
  verify(value: FormValue | null): Promise<VerifiedFile<Claims>>;
  verifyAll(
    values: readonly FormValue[],
    options: { min?: number; max?: number },
  ): Promise<readonly VerifiedFile<Claims>[]>;
}
// TODO FilesApi above is the entire public contract. All definitions below remain private to this entry.
// TODO Every method parses keys and rejects the reserved prefix. Public URL durations parse once to numeric seconds.
// TODO delete retains receipt reservations and witnesses so stale grants can never claim a replacement object.
// TODO verifyAll enforces min/max first, verifies every value, preserves order, and throws the first typed RefError.
export function verifyRef(
  router: CoreRouter,
  route: CoreRoute,
  value: FormValue | null,
): Effect.Effect<
  {
    readonly id: string;
    readonly key: string;
    readonly url: string | null;
    readonly size: number;
    readonly type: string;
    readonly claims: import("#protocol").Json;
  },
  RefRejected | CoreError,
  CoreServices
> {
  // TODO Null or empty is missing, File is invalid. Authenticate purpose=ref, parse, expiry, route, storage id in that order.
  // TODO The files factory closes over CoreRouter, passing its signing keyring here without exposing secrets publicly.
  // TODO Storage id mismatch fails RefRejected expired. Require complete receipt and matching id, then head uploadId and size/type.
  // TODO A rejected receipt is invalid. A deleted or replaced object is invalid even when the receipt is complete.
  // TODO Return fresh URL and validated claims; unknown/missing bytes are invalid. Never trust an unverified raw key.
  throw new Error("not implemented");
}
export function sdkPut(
  route: CoreRoute,
  key: string,
  body: UploadBody,
  type: string,
): Effect.Effect<
  { key: string; url: string | null; size: number; type: string },
  CoreError,
  CoreServices
> {
  // TODO Parse key, reject any prior receipt reservation, normalize body, count/sniff with content, enforce route limits, publish create-only.
  // TODO D3: SDK writes have no authorize claims, no ref, and no upload hook. They have no user-upload receipt and serve returns 404.
  // TODO Same key rules, exact size, and sniff as uploads, through content.checkedBody, so the guard fault wins here too.
  // TODO Unknown-length streams count to EOF under the route cap; spool privately if the adapter requires size before put.
  throw new Error("not implemented");
}
