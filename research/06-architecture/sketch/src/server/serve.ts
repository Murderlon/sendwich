import type { Effect } from "effect";
import type { Json } from "#protocol";
import type { StorageId } from "./domain.js";
import type { CoreRouter } from "./route.js";
import type { CoreServices } from "./services.js";

export interface CoreServeOptions {
  readonly context: () => unknown | Promise<unknown>;
  readonly mounts: readonly { readonly path: string; readonly storageId: StorageId }[];
  readonly authorize: ReadonlyMap<
    string,
    (ctx: unknown, claims: Json) => boolean | Promise<boolean>
  >;
}

export function compileServeOptions(
  router: CoreRouter,
  options: unknown,
): CoreServeOptions {
  // TODO Memoized per options object identity in a private WeakMap, so adapters and module-level maps compile once.
  // TODO D2: each listed route's storage must have a mount; otherwise throw "Route X uses storage Y, which has no
  // TODO mount. Set publicUrl on fsStorage, or mount on defineStorage". Mounts are the distinct mounts of listed routes.
  throw new Error("not implemented");
}

export function serveEffect(
  router: CoreRouter,
  request: Request,
  options: CoreServeOptions,
): Effect.Effect<Response, never, CoreServices> {
  // TODO GET or HEAD only. Pick the mount that is the longest segment-boundary prefix of the pathname; none is 404.
  // TODO Strip it, decode once, parse the key, reject reserved keys and traversal before any storage read.
  // TODO Read the receipt in that mount's storage. Absent, pending or rejected is 404. Route unlisted is 404.
  // TODO Require stored or complete evidence, and head uploadId, size and type equal to its byte facts. Foreign or deleted is 404.
  // TODO Lazy serve context resolves only after an allowed route is found. Denied authorization is 404.
  // TODO publicAccess compiles to true only here; normal callback must resolve boolean.
  // TODO ETag derives from uploadId immutable bytes. Implement If-None-Match, HEAD, bounded single range, 206/416, Content-Range.
  // TODO If adapter lacks range support, slice a cancelable get stream without buffering. Parse Range only after authorization.
  // TODO nosniff plus CSP default-src 'none'; sandbox. Inline only when #protocol servesInline(lookupType(type)), else attachment.
  // TODO Safe Content-Disposition encoding prevents CRLF and quote injection. Set Content-Length to actual range length.
  throw new Error("not implemented");
}
