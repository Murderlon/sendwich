# Swappable upload transports

Status: accepted. PR 1 (internal seam) landed in `96a3d4d`. Work lands as commits on main, no PRs. Where this note disagrees with the code, the code is right.

## Summary

- One uploader. The handle you pass to `useUploader` decides how files travel. `createClient<Router>().route` is the control-plane handle. `httpUpload({...})` is the standalone handle for any backend. Bindings do not change, except React reading the handle's optional `config` for its server snapshot.
- Inside `puppy/client`, the store calls one private strategy: load the admission policy, prepare a batch, and run one executable plan per file. Puppy's protocol and plain HTTP are two strategies. The byte layer in `transport.ts` stays underneath and stops knowing about tokens.
- Completed files gain a defaulted third type parameter, `Proof`. `"verified"` (the default) keeps `key`, `ref` and `url` as today. `"unverified"` files have `key`, `ref` and `url` null, and their `forbidden`/`bad_input` error data is `unknown` instead of the app's `ErrorData`.
- Direct uploads: the server emits a `direct` target when the route's storage has `presign`. The client PUTs the bytes to the bucket with exactly the presigned headers, then `POST ?route=<name>&action=complete` with the token. The server reuses `resume`/`adopt`/`verifyObject`/`finish` and checks the token's target kind explicitly.

Base: candidate 3 (Codex Sol). Cross-judge (Codex Astra) and the parent agreed on the base. Grafts and cuts are listed at the end.

## Usage

### Standalone

```ts
import { httpUpload } from "puppy/client"

export const photos = httpUpload({
  url: "https://api.example.com/photos",
  headers: async () => ({ authorization: `Bearer ${await auth.token()}` }),
  fields: ({ input, meta }) => ({ albumId: input.albumId, caption: meta.caption ?? "" }),
  accept: ["image/*", ".heic"],
  maxSize: "20MB",
  maxFiles: 10,
  result: async (response) => Photo.parse(await response.json()),
})
```

```tsx
const uploader = useUploader(photos, { input: { albumId }, autoUpload: true })
const zone = useDropzone(uploader)
uploader.files[0]?.status === "complete" && uploader.files[0].result.url
```

One multipart `POST` per file, field `file`, plus the `fields`. No config GET, no authorize POST. Vue `useUploader(photos, ...)`, Svelte `createUploader(photos, ...)`, vanilla `photos.uploader(...)` take the same handle. One-shot: `await photos.upload(files, { input })`.

### Control plane

Unchanged for the client. `useUploader(upload.avatar, { config })`. The server's storage decides between the handler PUT (fs, memory) and a direct bucket PUT (a storage with `presign`).

## Public API

### `httpUpload` options

| Option | Type | Default |
| --- | --- | --- |
| `url` | `string` | required |
| `method` | `"POST" \| "PUT" \| "PATCH"` | `"POST"` |
| `body` | `"multipart" \| "raw"` | `"multipart"` |
| `field` | `string` (multipart only) | `"file"` |
| `fields` | `(ctx) => Record<string, string>` (multipart only) | none |
| `headers` | `Record<string, string> \| (ctx) => MaybePromise<Record<string, string>>` | none |
| `accept`, `maxSize`, `maxFiles` | same vocabulary as `p.route` | no limits: any type, any size, any count |
| `credentials` | `"omit" \| "same-origin" \| "include"` | `"same-origin"` |
| `timeout` | stall timeout in ms: fail `timeout` when no progress for this long | off |
| `result` | `(response: Response) => MaybePromise<Result>` | required for a typed `Result`; without it the result is `unknown` (JSON, else text, else null) |
| `errorMessage` | `(response: Response) => MaybePromise<string \| undefined>` | `json.message`, `json.error`, else a puppy sentence naming the status and URL |
| `messages` | `Partial<Messages>`, as on `createClient` | puppy's wording |

`ctx` is `{ file, input, meta, signal }`. `fields` runs once when the batch is prepared, and its result is frozen for every attempt. `headers` runs on every attempt so a refreshed auth token reaches retries. `body: "raw"` sends the transformed File as the body with its type as `Content-Type`; `field` and `fields` are a type error there. Input and meta are never serialized implicitly.

Options are parsed once with Effect Schema; a bad option throws `TypeError` at module load, as `p.route` does.

### Restrictions

Client-only, and no limits unless declared: the backend is the authority, so these checks only give early feedback. Matched without puppy's MIME registry: exact MIME (parameters stripped), `type/*`, `*/*` and `.ext` (case-insensitive file-name suffix). A file with no MIME type matches only `.ext` or `*/*`. The matcher lives in `puppy/client`, not `#protocol`. It produces the same `RouteConfig` snapshot projection the bindings and dom already read. Size parsing reuses the existing parser.

### Errors

| Reply | Code | Retryable |
| --- | --- | --- |
| Network or CORS failure | `network` | yes |
| Stall timeout, 408 | `timeout` | yes |
| 400, 422 | `bad_input`, `data` = parsed JSON body or null (`unknown`) | no |
| 401, 403 | `forbidden`, `data` as above | no |
| 413 | `too_large`, no hint | no |
| 415 | `invalid_type` | no |
| 429, 5xx | `server` | yes |
| Other non-2xx | `server` | no |
| 2xx but `result` throws | `server` | no |

No new code. No `expired` from a foreign 401, no `PLATFORM_LIMIT` hint on a foreign 413. Messages never include query strings or auth headers.

### Retries

A lost response to a plain POST can mean the backend stored the file. So a standalone uploader defaults to one attempt.

`headers` and `fields` receive `ctx.idempotencyKey`: one random key per file, the same on every automatic and manual retry of that file. puppy never sends it by itself. The app decides how a backend that deduplicates receives it, because a cross-origin backend must allow any custom header in its CORS preflight, or every upload fails. Since puppy cannot tell whether the backend deduplicates, retries stay off until the caller sets `retry: { attempts }`.

`retry: { attempts }` on the uploader always wins, as the caller's explicit decision. Control-plane handles keep today's default of three attempts.

### Types

```ts
type UploadProof = "verified" | "unverified"
type Identity<P> = P extends "verified"
  ? { key: string; ref: string; url: string | null }
  : { key: null; ref: null; url: null }
type CompletedFile<Result, Meta, P extends UploadProof = "verified"> =
  FileBase<Meta> & Identity<P> & { status: "complete"; result: Result }
type UploadError<P extends UploadProof = "verified"> = /* today's union, with forbidden/bad_input data: P extends "verified" ? ErrorData : unknown */
```

`P` threads through `FailedFile`, `UploadFile`, `UploadResult`, `UploaderSnapshot`, `Uploader`, `BoundUploader` and the callback options. Two-argument spellings keep today's meaning. `snapshot.refs` derives from non-null refs, so it is always empty for an unverified uploader. A backend id belongs in `result`, never in `ref`.

### Handle

```ts
interface UploadHandle<Result, Meta, Input, P extends UploadProof> {
  readonly uploader: (...options: UploaderArguments<Result, Meta, Input, P>) => Uploader<Result, Meta, P>
  readonly upload: (files: Iterable<File | DroppedFile>, ...options: UploadArguments<Meta, Input>) => Promise<UploadResult<Result, Meta, P>>
  readonly config?: RouteConfig
}
```

`RouteClient<T>` is the verified specialization. Bindings keep their structural `{ uploader(...) }` input, so wrappers that forward only `uploader` still work. React's server snapshot reads `options.config ?? route.config`. Standalone uploader options have no `config`. Required-input typing keeps today's conditional tuple and required `input` property.

## Internal seam (`client/strategy.ts`, private)

```ts
interface Policy {
  readonly config: RouteConfig
  readonly check: (file: File) => Result.Result<void, FileRejection>
}
interface Plan<Result, P> {
  readonly run: (onLoaded: (loaded: number) => void) => Effect.Effect<Completion<Result, P>, UploadFailure<P>>
}
interface Strategy<Result, Input, Meta, P> {
  readonly known: Option.Option<Policy>
  readonly loadPolicy: Effect.Effect<Policy, UploadFailure<P>>
  readonly prepare: (batch: { input: Input; files: readonly PreparedFile<Meta>[] }) =>
    Effect.Effect<ReadonlyMap<string, Plan<Result, P>>, UploadFailure<P>>
}
```

- `Tracked.grant` becomes `Tracked.plan: Plan | null`. `pump` gates on `plan !== null`. `Started` carries the exact plan object, and the stale-start guard compares it by identity.
- `batch` still reads input once, runs `onBeforeUpload` once and calls `prepare` once, then commits all plans together or runs `refuseBatch`. Standalone `prepare` does no I/O.
- Auto retries run the same `plan.run` under the store's existing policy. Manual retry clears the plan and goes through a new batch. Puppy's `prepare` keeps its authorize retry inside the strategy.
- Admission calls `policy.check`. The puppy policy wraps today's `checkFile`. The standalone policy is the loose matcher.
- `transport.ts` generalizes `put` to `upload({ url, method, headers, body: File | FormData, credentials, onLoaded })` and never adds headers of its own. Multipart progress is clamped to `file.size`. A direct PUT always sends the File as the body (known length), never the counted stream.
- The existing 4000-run model test keeps running against the real puppy strategy over its byte fake.

## Direct path

### Wire (`#protocol`)

```ts
type UploadTarget =
  | { kind: "handler"; method: "PUT"; url: string }
  | { kind: "direct"; method: "PUT"; url: string; headers: Record<string, string> }
```

The schema is a tagged union. The token's `target` kind is derived from it, so a new kind cannot be added in one place only. `actionParam = "action"` and `completeAction = "complete"` sit beside `routeParam`.

### Storage

```ts
readonly presign?: (key: string, options: { size: number; type: string; uploadId: string; expiresIn: number; signal: AbortSignal }) =>
  Promise<{ url: string; method: "PUT"; headers: Record<string, string> }>
```

It must bind exact length, `Content-Type`, the upload id metadata and a create-only precondition. Create-only is required, not optional. `parseStorage` validates the optional member. `StorageOperation` gains `"presign"`. The result is parsed once: absolute http(s) URL without a username or password, method PUT, no `x-puppy-token` or browser-forbidden header. The port calls `presign` with the storage as its receiver, so a class-based storage can use `this`.

### Server

- authorize: per file, `sealToken`, then `presign` when the storage has it, then `claim` (pending manifest). A presign or token failure therefore reserves nothing, and an identical authorize can succeed once the SDK recovers. A direct token lives 60 minutes. `sealToken` returns `{ token, expiresAt }`, and `presign` gets the token's remaining lifetime as `expiresIn`, so the bucket URL stays valid as long as the token. A file that starts late in a big batch, behind the uploader's concurrency limit, still has a valid URL while its token is valid.
- `classify`: `POST ?route=<name>&action=complete` is `complete`. Other extra params stay 404. Origin is required, as for authorize. The body must be empty (small cap).
- Both token actions check `payload.target` before any storage call. A mismatch is `TokenRejected { reason: "wrong_transport" }`, 403 `forbidden`, with a message naming the right request.
- complete runs through the same `uploadAction` and `receipts.upload` as the handler PUT, parameterized by target kind: same `resume`. `replay` returns the stored result. `finish` runs `finish`. For a direct grant, object absent fails `UploadNotPresent`, 400 `bad_input`, "PUT the bytes to the presigned URL first". A present object goes through `adopt`/`verifyObject` as today. Mismatches record a terminal rejected verdict. Nothing is deleted (D1). `onUploaded` stays at-least-once with `file.id` as its idempotency key.

### Client per target

- `handler`: today's PUT with the token header.
- `direct`: the plan owns a checkpoint `Ref<"put" | "complete">`. PUT the File with exactly `target.headers` and `credentials: "omit"`. 2xx or 412 moves to `complete`. Then POST complete with the token and the client's `headers` option and an empty body. An auto retry after a lost complete reply skips the PUT. Bucket 408, 409 and 429 are retryable `server` errors: S3 answers 409 `ConditionalRequestConflict` to a conditional PUT that overlaps one still in flight, and the retry then gets 412 and moves on to complete. Bucket 403 is final `server` with a message naming URL expiry or headers that differ from the signed ones, and saying a retry of the file gets a fresh URL. A CORS refusal reaches script as a network error, so only the network error names bucket CORS. Messages name the bucket by origin and path, never the signed query.

## Delivery

1. **Internal seam** (no public or wire change). `strategy.ts`, store and lifecycle on plans and policies, generalized byte `upload`, puppy strategy in `requests.ts`. Proof: the full gate and the unchanged model test. Planted bugs: start a queued file with a null plan; let an old plan's late completion settle a manual retry.
2. **Standalone uploads** (public: new `httpUpload` export, `Proof` parameter, optional handle `config`). Commit 1 adds the types and the React snapshot read. Commit 2 adds `httpUpload`, the matcher and the status table. Proof: type tests that two-argument spellings keep `key: string` and that unverified files have null identity and `unknown` error data. Request tests against a stubbed fetch and fake XHR for fields, raw body, headers per attempt, the status table, the 204 and parse-failure cases, one request per file, and zero GET/authorize. An SSR test for standalone `accept` and `multiple`. A plain multipart receiver in `test/live` and a `/verify` run in Chromium.
3. **Direct client** (wire: target union and complete action constants; no server emits `direct` yet). Proof: model-test fakes answer authorize with direct targets. The bucket PUT carries exactly the presign headers and no token. 412 proceeds to complete. A lost complete reply retries only the complete.
4. **Direct server** (wire: complete action; public: `Storage.presign`). Proof: a memoryStorage wrapper with a test `presign` and an in-process create-only bucket. `CONCURRENCY.md` schedules 4 (direct half), 7 and 8. Wrong-kind tokens refused both ways before any storage call. Absent object gives `bad_input`. The `upload.test.ts:110` pin moves to an unknown action. A `/verify` run where the handler sees zero PUTs.

Docs and the AGENTS.md restriction rule update land with the PR that changes the behavior.

## Synthesis decision

- **Base: candidate 3.** Honest types without a new error code, executable per-file plans, a lost-complete checkpoint, an explicit retry decision for plain POSTs, and the most concrete direct path. The judge scored it 22/30, against 19 and 16. The parent ranked it first on honesty and direct-path correctness.
- **Graft from candidate 2:** optional `config` on the handle instead of a required `getInitialSnapshot`, so existing `uploader`-only wrappers keep working. Flat `accept`/`maxSize`/`maxFiles` options, matching `p.route`.
- **Graft from candidate 1:** client-before-server delivery for the direct path. A 60-minute direct token, longer than the handler token. The empty-body complete request.
- **Cuts from candidate 3:** the `idempotency` option's construction-time rejection of retries (replaced by `ctx.idempotencyKey`, which the app sends however its backend expects), `urlOf` (the url lives in `result`), the JSON `{}` complete body, and the `automaticRetries` strategy flag (the handle's default attempts covers it).
- **Rejected:** candidate 1's `ref(result)` and its fabricated `ErrorData`. Candidate 2's `Done` migration of the first type parameter, its type-erased grants, its new `refused` code and its retry of the whole PUT plus complete pair.

## Implementation reconciliation

PR 1 (`07baf30`, `96a3d4d`) deviations, accepted by the parent on review:

- `Completion.result` was `Json`. PR 2 made it generic.
- The strategy owns its byte transport. The `Transport` Effect service is gone, so the store needs no services.
- `State.config` is `State.policy`. The snapshot's `config` derives from it. `Started` is `{ id, plan }`.
- The config GET retry moved into the puppy strategy with the authorize retry, through `retrying(attempts)` in `failure.ts`.
- The plan-identity stale-start guard is kept, but no command sequence reaches the state it guards today. A planted bug that drops it fails no test. Revisit when direct plans land in PR 3.

PR 2 deviations and additions:

- The store, lifecycle and strategy are generic in result, meta, input and proof, as the seam above sketches. `Completion<Result, P>` is `Identity<P> & { result }`. `client/handle.ts` holds the one-shot and uploader plumbing both handle factories share. The only assertions left in it name the gap the types cannot bridge: an absent input stands for an `Input` that allows `undefined`.
- `HttpUploadOptions` requires `result` whenever `Result` is declared, so "without `result` the result is `unknown`" is checked rather than trusted. Type parameters are `httpUpload<Result, Meta, Input>`, defaulting to `unknown`, no meta and no input.
- `Upload` gained `credentials`, `stall` and `stream`. Standalone plans send the File or FormData with a known length (`stream: false`). Puppy's handler PUT keeps the counted stream. `Reply.etag` became `Reply.headers`, so `result(response)` sees the response headers, read from `getAllResponseHeaders` on XHR.
- Multipart progress is clamped to `file.size` in the standalone plan's progress callback, because the transport sees a FormData with no file size.
- `credentials: "omit"` takes the fetch path only for a same-origin URL. Cross-origin, XHR without `withCredentials` already omits cookies and keeps progress.
- `timeout` counts the wait for the response as a stall. On the fetch path there are no progress events, so it bounds the whole request.
- A standalone config with no limits projects `accept: []`, `maxFiles: Infinity` and rules with `maxSize: Infinity`, and `inputRequired: false`.
- A network failure message names the endpoint's CORS headers.
- Idempotency keys live in a `WeakMap` from File to file id to key, so two entries of one File get distinct keys. Keys come from `effect/Crypto`'s `randomUUIDv4` over `crypto.getRandomValues`, which, unlike `crypto.randomUUID`, also exists on insecure pages.
- `#protocol` exports the route size codec `sizeBytes` so `maxSize` parses the same way. No wire change.
- `puppy/dom`'s `DropzoneUploader` takes either proof.

PR 3 and PR 4 deviations:

- A token presented through the other transport fails with its own tagged error, `WrongTransport { target }`, instead of a `TokenRejected` reason. `Data.TaggedError` takes one props shape, and the message has to name the request the token's own kind expects, so the kind travels in the error. The public result is the designed 403 `forbidden`.
- `sealToken` returns `{ token, expiresAt }` with the TTL read from a per-kind table in `tickets.ts`. The separate 10-minute presign start window is gone: the uploader authorizes a whole batch at once but starts only `concurrency` files, so a queued file could outlive a 10-minute URL while its 60-minute token stayed valid. authorize presigns for `expiresAt` minus now.
- The simplification pass (2026-10-29) merged the handler PUT and the direct complete into one server path and one client plan, and cut tests to one case per behavior. The pin was a catalog of 31 planted bugs, each still caught.
- `presign` receives `expiresIn` in seconds, the unit `url` already uses, and its `headers` are typed `Readonly<Record<string, string>>`. The port refuses `x-puppy-token`, `content-length` and the other browser-forbidden names, `user-agent` (Chromium replaces it), the method-override headers `x-http-method`, `x-http-method-override` and `x-method-override` (a browser drops them for some values), and header names or values a request cannot carry. It refuses a URL with a username or password, since fetch will not send one.
- A bucket 413 is `too_large` without a hint. A bucket status other than 2xx, 412, 403, 408, 409, 413, 429 or 5xx is a final `server` error that names the presign headers, since a bucket answers those for a signature mismatch.
- The plan-identity half of the stale-start guard in `store.send` stays unreachable with direct plans: a file leaves `uploading` only through `complete`, `fail` (both from the plan's own fiber), `cancel`, `remove` or `reset`, and a new plan is assigned only to a `queued` file with a null plan, which requires `idle` or `failed` first. A `Started` can therefore never observe its file `uploading` under a different plan. The status half is what the guard exercises.
- The unit tests and the live harness share one fake bucket, `test/server/bucket.ts`, which signs size, type, upload id and expiry into the URL, answers 403 when `Content-Length` differs from the signed size, honors `If-None-Match: *` with 412, and lands bytes in the wrapped storage. The client-driven unit tests reach it over loopback HTTP, so a streamed body arrives chunked and fails as it would at a real bucket. The harness loads it through a runtime-built URL, because plain node resolves no `.js` specifier to a `.ts` file.
- The receipt model test adds schedules 4 (direct half), 7 and 8 as named tests over a `direct` route. The generated command model also authorizes `direct` grants and drives them with `bucketPut` and `complete` commands. The model expects the bucket's answer (403 once the URL expired or the length differs from the signed size, 412 once any object sits at the key, else 200) and the complete's answer (401 expired, 500 for a lost reservation or a foreign upload id, 400 for an absent object, 415 for a rejected verdict, a replay of the first result once complete) without reading the server's state. Handler PUTs and races on a direct grant expect 403. The fake bucket runs on the test's context, so its URL expiry follows the TestClock.

## Decisions

1. Public shapes (PR 2): approved by the owner on 2026-10-29.
2. Wire changes (PRs 3, 4): approved by the owner on 2026-10-29.
3. Standalone retries: one attempt unless `retry.attempts` is given. `ctx.idempotencyKey` reaches `headers` and `fields`, and the app sends it. Owner, 2026-10-29.
4. Standalone restriction defaults: no limits. Confirmed by the owner on 2026-10-29.
