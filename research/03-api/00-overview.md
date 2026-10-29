# puppy API: overview and core data shapes

Pseudo-code only. Effect v4 runs the internals (handler, storage, retries, upload queue). No Effect type appears in the public API.

## Package map

```
puppy                      one package, subpath exports
  puppy/server             createPuppy, routes, Storage interface, PuppyError, routeConfig
  puppy/storage/fs         filesystem storage
  puppy/storage/memory     in-memory storage (tests)
  puppy/client             createClient, uploader store (framework-free)
  puppy/dom                vanilla DOM bindings (dropzone, file input, paste)
  puppy/image              resizeImage()
  puppy/next               toNextHandler
  puppy/node               toNodeHandler (Express, Next pages, node:http)
  puppy/fastify            puppyFastify plugin
@puppy/react  @puppy/vue  @puppy/svelte
```

Every other framework is fetch-native and calls `uploadRouter.fetch(request, { context })`. The same handler answers the upload endpoint and serves stored files, so an app mounts it at both paths.

## Wire protocol (internal, the user never calls it)

```
GET  /api/upload                          → route config (accept, limits). ETag + Cache-Control
POST /api/upload?route=avatar             → context, input, authorize. Per file: declared type checked against accept,
                                            ext derived from that type, server id minted, key() runs → signed upload token
                                            + upload target: this handler, or storage.presign(...) when the storage has it

Through the handler (fs, memory):
PUT  /api/upload?route=avatar             → header x-puppy-token. First chunk sniffed (mismatch → invalid_type before put),
                                            exact size enforced, bytes published atomically, onUploaded → { id, key, url, ref, result }

Direct (the route's storage has presign):
PUT  <presigned url>                      → the file goes straight to the bucket with exactly the presigned headers, no cookies and
                                            no puppy token. The handler never sees the bytes. 2xx and 412 (already there) both count
POST /api/upload?route=avatar&action=complete
                                          → header x-puppy-token, empty body, same Origin rule as authorize. head(key): size, type and
                                            uploadId must match the token, range-get sniffs the first bytes. A mismatch records a
                                            terminal rejected verdict and keeps the object (06-architecture D1): invalid_type,
                                            too_large or bad_input on every later complete. No object yet → bad_input.
                                            Then onUploaded (request is the complete POST) → { id, key, url, ref, result }

Serving (the route sets read, its storage has a root-relative publicUrl such as "/files"):
GET  /files/<key>                         → the same handler, mounted at the storage's mount. The receipt names the key's
                                            route and claims, and that route's read rule decides. No read, no receipt → 404
```

The client picks the path from the target the POST returns. App code is identical for both.

- The token binds route, storage id, file id, key, exact size, type, claims, input, the target kind and a TTL: 10 minutes for a handler token, 60 for a direct token, whose presigned URL is valid as long as the token. A token or ref whose storage id no longer matches the route's storage fails with `expired`. A token presented through the other transport fails with `forbidden` before any storage call.
- `presign` must bind the exact size, the type, the `uploadId` metadata and a create-only precondition into the signature (for example signed `Content-Length`, `Content-Type`, `x-amz-meta-puppy-upload-id` and `If-None-Match: *`), so the bucket refuses anything else. `complete` checks again in case a storage can't enforce it.

Receipts make retries safe. Core writes them through the route's storage under the reserved `.puppy/receipts/<key>.json` prefix, which `key()` may not use. A receipt holds `{ id, route, claims, status, result }`. The file server reads it to find a key's route and claims. Storage only has to store each object's `uploadId` atomically with its bytes.

```
pending  (written create-only before put or presign)  → stored (bytes published, verified) → complete (onUploaded result recorded)

retry with a receipt "complete"      → replay the recorded result, no write, no hook
retry with "stored"                  → rerun onUploaded (at-least-once), then record "complete"
retry with "pending", key exists     → head(key).uploadId must equal this upload's id before marking "stored".
                                       A different or null uploadId is a collision: fail with "server", no hook, no ref
retry with "pending", key absent     → a handler token retries the create-only put; a direct token fails bad_input until the bytes land
key exists without this upload's receipt → collision: fail with "server", never overwrite
```

`onUploaded` is at-least-once. Use `file.id` as the idempotency key.

## Core data shape: one file's lifecycle

```ts
type UploadFile<Result, Meta> =
  | { status: "idle";      ...Base }
  | { status: "preparing"; ...Base }                       // transform (resize/compress) running
  | { status: "queued";    ...Base }
  | { status: "uploading"; ...Base; progress: Progress }
  | { status: "complete";  ...Base; key: string; url: string | null; ref: FileRef; result: Result }
  | { status: "failed";    ...Base; error: UploadError; attempts: number }
  | { status: "canceled";  ...Base }

type Base<Meta> = {
  id: LocalFileId                    // client-side id. The server mints its own on authorize
  name: string; size: number; type: string
  relativePath: string | null        // from folder drops. Untrusted, never used as a storage key
  meta: Partial<Meta>                // Meta = StandardSchemaV1.InferInput of the route's meta
  preview: string | null
}

type Progress = { loaded: number; total: number; percent: number; bytesPerSecond: number; eta: number | null }
```

Files that fail client checks never enter `files`:

```ts
type Rejection =
  | { id: string; file: File; reason: "type";  accept: string[];             message: string }
  | { id: string; file: File; reason: "size";  maxSize: number; size: number; message: string }
  | { id: string; file: File; reason: "count"; maxFiles: number;             message: string }
// Each add() replaces the previous rejections. dismissRejection(id) removes one, dismissRejection() removes all.
```

Errors (client union, distinct from the server's `PuppyError` class):

```ts
type UploadError =
  | { code: "network" | "timeout";          message: string; retryable: true }
  | { code: "too_large" | "invalid_type";   message: string; retryable: false; hint?: "BODY_SIZE_LIMIT" | "PLATFORM_LIMIT" }
  | { code: "forbidden" | "bad_input";      message: string; retryable: false; data: ErrorData }   // { message } unless the app augments Register
  | { code: "transform";                    message: string; retryable: false }               // resize/encode failed
  | { code: "expired" | "server";           message: string; retryable: boolean }
```

Uploader snapshot (what every framework binding renders):

```ts
interface UploaderSnapshot<Result, Meta> {
  config: RouteConfig | null            // the route's limits, from SSR or the config GET
  accept: readonly string[]             // what the picker offers: sourceAccept, else the config's patterns, else []
  files: readonly UploadFile<Result, Meta>[]
  rejections: readonly Rejection[]
  error: UploadError | null             // batch-level: config fetch or authorize failed
  status: "idle" | "busy" | "complete"  // derived. busy = any file preparing, queued or uploading. Gate form submit on it
  progress: Progress                    // aggregate, emitted at most every 100 ms
  refs: readonly FileRef[]              // refs of completed files, in order
}
```

`upload()` always resolves `{ completed, failed, rejections, error }`, where `error` is the batch-level error or `null`. It rejects only on `AbortError` from your own signal.

**Pros**
- One discriminated union replaces uppy's flag soup (`isPaused`, `isGhost`, `error?`, `uploadComplete?`). `result` exists only when `status === "complete"`.
- Rejections are structured. A UI can render "max 4 MB" in any language without parsing strings.
- Status is derived in one place, unlike uppy's three ad-hoc derivations.
- Server-minted ids, create-only writes and stored receipts make retries safe by construction.
- `url: string | null` makes private storage representable.

**Cons**
- No `paused` state in the MVP. Pause without a resumable transport means restarting from 0 anyway.
- Two ids per file (local and server). The server id appears only after authorize, on the completed file.
- Receipts cost two small writes per file. Custom storages must support create-only `put` and an atomic, durable publish of bytes plus `uploadId` (nothing visible on abort or failure).

**Alternatives**
- uppy-style single `progress` object with booleans. Rejected because illegal states compile.
- Separate `rejections` callback only, no state. Rejected because UIs need to render "3 files skipped" without extra wiring.
- Exactly-once `onUploaded` with a server-side outbox. Rejected because it needs a database, and at-least-once with a stable id is the standard contract.
