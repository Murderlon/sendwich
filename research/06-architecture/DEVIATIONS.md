# Deviations from `research/03-api/`

Each entry is marked **needs owner sign-off** when it changes a documented public shape or behavior, or **fills a gap** when the research left the detail open. When the owner accepts or declines an entry, record it in `research/decisions.tsv` and update the matching research file.

## Status on 2026-10-26

The owner moved direct-to-bucket uploads (`presign` and the `complete` action) after the MVP, so D1 is deferred with them. The owner asked for a recommendation on D2 to D4, and the design takes each one as written. D6 and D7 record the two changes from that review.

| Entry | Status |
| --- | --- |
| D1 | Deferred with presign. Revisit in the direct-upload design. |
| D2 | Taken on recommendation. |
| D3 | Taken on recommendation for the MVP. |
| D4 | Taken on recommendation. Loosening later is additive. |
| D5 | Fills a gap. |
| D6 | Owner decision. |
| D7 | Owner direction. |

## D1. No delete on direct-upload mismatch

**Shipped with the direct path on 2026-10-29** (`transports.md`, deliveries 3 and 4). `receipts.completeDirect` records a terminal rejected verdict and deletes nothing. The argument below stands.

**Needs owner sign-off.** `research/03-api/00-overview.md` says a failed `complete` inspection ends with "Mismatch → object deleted".

The judge showed that an unconditional `delete(key)` after inspection can delete the wrong object. Two `complete` requests inspect the same bad object X. One deletes it. The client re-PUTs valid bytes Y to the still-valid presigned URL, and a third request completes Y. The second request then resumes and deletes Y, leaving a complete receipt with no bytes. If a foreign object lands at the key instead, the stale delete removes foreign bytes. A head check before the delete cannot close the window, and comparing `uploadId` cannot tell X from Y because both carry the grant's id. The `Storage` contract has no generation-conditional delete.

Deleting also gives no security. An attacker who PUTs bad bytes to a presigned URL never calls `complete`, so the bytes stay in the bucket either way.

The design replaces the delete with a terminal `rejected` verdict, written create-only to the same verdict object that would otherwise hold `stored`.

- A rejected grant never completes, never runs `onUploaded`, never mints a ref and is never served.
- Every later `complete` or retry with that token returns the recorded code (`invalid_type`, `too_large` or `bad_input`).
- Its key stays reserved by the pending manifest, so no later grant can claim it.
- The bytes stay until a post-MVP sweeper removes rejected and orphaned keys.

The real mitigations are these:

- `presign` binds `Content-Type`, exact `Content-Length`, the `uploadId` metadata and `If-None-Match: *`, so a conforming bucket refuses other bytes.
- Every served file gets `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and `attachment` unless its registry class is raster, audio or video.
- Public buckets should take direct uploads under a non-public prefix, so a rejected object is never reachable by URL. The docs for `presign` must say so.

The research's con "an oversized object can exist briefly before it's deleted" becomes "an oversized or mistyped object stays, unreachable through puppy, until a sweeper removes it".

## D2. The serve mount comes from the storage

**Needs owner sign-off.** This adds an optional `mount` to the object `defineStorage` accepts.

`research/03-api/02-server-adapters.md` shows `router.serve(request, { context, authorize })`. A raw `Request` carries the full pathname, such as `/files/avatars/42.png`, and core cannot tell where the mount prefix ends. Candidate A proposed a required `basePath` and an optional `storage` on `serve`. That makes the mount a hand-synced copy of `fsStorage({ publicUrl: "/files" })`, which already says where the files are mounted.

The design takes candidate C's approach instead.

- `Storage` gains `readonly mount?: string`. `defineStorage` checks it starts with `/` and has no trailing `/`, query or fragment.
- `fsStorage` derives `mount` from a root-relative `publicUrl`, and derives `url(key)` from the same value. An absolute `publicUrl` such as a CDN gives no mount.
- `serve(request, { context, authorize })` keeps the research call shape. It picks the listed route storage whose mount is the longest segment-boundary prefix of the pathname.
- Every route in the `authorize` map must use a storage with a mount. Otherwise the first `serve` call with that map throws, naming the route, the storage and the fix. The check is memoized per options object.
- `p.router` throws when two distinct storages declare the same mount.

## D3. SDK `files.<route>.put` keeps the research call shape

**Needs owner sign-off (product question).** `files.avatar.put(key, body, { type })` takes no claims. The design gives SDK writes no receipt, no ref and no hooks, and `serve` returns 404 for them. The write still runs the route's key rules, exact size counting and the type sniff, through the same `checkedBody` as uploads. It refuses a key that already has a receipt.

The open question is whether imported files should be servable or verifiable like uploads. That would need claims on the SDK call, which changes its documented shape.

## D4. Accepted types must be in the registry

**Needs owner sign-off.** The research lets `accept` name any MIME type. The design requires every exact type to be a row in `protocol/mime.ts`, and every wildcard to match at least one row. Otherwise `p.route` throws at startup with a message that names the type and the fix.

The server cannot sniff, or derive a safe extension for, a type it does not know. Accepting it would either skip the magic-byte check the MVP scope promised or invent an extension from client input.

`"image/*"` resolves to rows of class `raster`, matching the research rule that SVG must be listed by its exact type.

## D5. Storage contract gains read-after-write consistency

**Fills a gap.** The research contract promises create-only `put` and atomic, durable publication. The receipt argument also needs visibility. A successful create, and the object that caused an `AlreadyExists`, must be visible to every later `head` or `get` from any worker. S3, R2 and GCS provide this today. The storage conformance kit tests it, and the `defineStorage` docs state it.

Without it, a retry on another worker can miss a complete witness, rerun the hook, lose its create-only write and then fail to read the winner.

## D6. Direct uploads move after the MVP

**Owner decision, 2026-10-26.** The MVP ships one uploader, the handler PUT, closest to Uppy's XHR uploader. The MVP scope listed `presign` and `complete`. Both move after it. They shipped on 2026-10-29 through the seam described here (`transports.md`).

The design keeps the seam so a direct, multipart or tus uploader adds code rather than reshaping it.

- `AuthorizeResponse` gives each file a `target` with a `kind` discriminant. The MVP has one kind, `handler`. The client picks its transport by `kind` in one exhaustive switch.
- The token signs `target`, so the server refuses a token used through another transport with `TokenRejected wrong_transport`.
- `http.classify` returns an `Action` union. A later transport adds an action, such as `complete`, without touching the others.
- `receipts.resume` already models bytes that arrive outside the handler. `content.verifyObject` stays in the sketch for crash recovery and for the later direct path.
- `Storage` leaves out `presign`. Adding an optional member later is additive for every custom storage.

Model-test schedules 7 and 8 and the direct half of schedule 4 in `CONCURRENCY.md` wait for the direct transport.

## D7. Internal failures are tagged Effect errors

**Owner direction, 2026-10-26. Fills a gap.** The research names the public classes and is silent on internals. Inside `puppy/server`, every Effect fails with a `Data.TaggedError` class from `server/errors.ts`, such as `TokenRejected`, `BodyTooLarge`, `TypeMismatch`, `StorageFailure`, `ReceiptCollision` or `HookRejected`. Each signature names exactly the failures it can produce, and recovery uses `Effect.catchTag`.

Only failures a caller can act on are typed. A bug or a broken contract is a defect, raised with `Effect.die`: `CryptoFailure` (WebCrypto itself failed), `InvalidStorageResult` (a storage returned something its contract forbids) and `InvalidHookResult` (a hook returned non-JSON, or `key` returned an unsafe key). They are still tagged classes, so the defect names the storage, operation, key or hook stage. `edge.toPromise` turns any defect into a redacted `server` `PuppyError` with the payload as its `cause`. `receipts.finish` attaches `onError` with `Effect.onError`, which sees defects too, so a bad hook result still runs it.

`PuppyError`, `RefError` and `AlreadyExists` stay plain `Error` subclasses because users construct, throw or catch them. A `Data.TaggedError` in a public export would put Effect's `YieldableError` and `Pipeable` types into the `puppy/server` declarations, which `AGENTS.md` forbids. `fromHook` turns a thrown `PuppyError` into `HookRejected` on the way in. `toPublic`, built with `Match.typeTags`, is the one table that turns a `CoreError` into a public error on the way out. `edge.toPromise` is its only caller. A new tagged error without a row fails to compile.

Sources, read on 2026-10-26:

- `.agent_sources/github.com/Effect-TS/effect/packages/effect/src`. Effect's own code uses `Data.TaggedError` 146 times and `Schema.TaggedError` 27 times, the latter where errors are serialized, as in RPC. puppy's internal errors are never serialized as they are, so `Data.TaggedError` fits. The installed 4.0.0 exports `Schema.TaggedError`, not `Schema.TaggedErrorClass`.
- `.agent_sources/github.com/kitlangton/effect-solutions/packages/website/docs/06-error-handling.md`. It types the failures a caller can handle and makes bugs and invariant violations defects, caught once at the system boundary. That rule picked the three defects above. Its `Schema.TaggedErrorClass` name is v3-era and does not exist in 4.0.0.
- `.agent_sources/github.com/pingdotgg/uploadthing/packages/shared/src/tagged-errors.ts` and `error.ts`. uploadthing pairs internal tagged errors (`InvalidFileType`, `InvalidFileSize`, `UnknownFileType`, `InvalidJson`) with one public `UploadThingError` carrying a code, data and a wire serializer, the same split as `CoreError` and `PuppyError`. puppy departs in one place. `UploadThingError` extends `Micro.Error`, which puts an Effect type in uploadthing's public API. puppy keeps its public classes plain so its declarations do not depend on Effect's version, and so a user's own copy of Effect never meets puppy's.

## Receipt persistence

**Fills a gap.** The research describes one receipt at `.puppy/receipts/<key>.json` whose `status` changes. The design keeps that object as an immutable pending manifest holding route, claims and the full grant. It adds two create-only witnesses under `.puppy/receipt-states/<id>/`: `verdict.json` (`stored` or `rejected`) and `complete.json` (result and byte facts). The logical receipt read still yields `pending`, `stored` or `complete`, plus the new terminal `rejected` from D1. These are private storage keys under the reserved prefix, not new public methods or wire fields.

A mutable status object can regress under concurrent writes, because `Storage` has no conditional replacement. See [`CONCURRENCY.md`](CONCURRENCY.md).

## Fresh ref and URL on every response

**Fills a gap.** The research says a retry of a complete upload replays "the recorded result". The design records only the hook result and verified byte facts. Every response, first or replayed, gets a ref signed at response time and a URL resolved at response time. A replay late in the token TTL therefore never returns an already-expired ref or a stale signed URL.

## Wire and protocol details made concrete

**Fills a gap.** The research leaves these open. None replaces a documented field or error code.

- The authorize response returns `target.kind`, which is `handler` in the MVP (D6). The token signs the same value, and the handler refuses a token for another transport with `forbidden` before any storage call.
- Tokens and refs are purpose-separated, versioned payloads signed with HMAC SHA-256 over the exact encoded bytes. Verification tries every configured secret, newest first.
- The token TTL is 10 minutes and the ref TTL is 1 hour.
- Query and header names (`route`, `x-puppy-token`) live in `#protocol` so the client and server share them.
- `classify` rejects unknown or ambiguous queries with 404 and unknown methods with 405, before `context` runs. The PUT's `?route=` must equal the token's route.
- The authorize POST requires a matching `Origin`. The PUT checks `Origin` against CORS when one is present.
- An exact accept pattern takes precedence over a wildcard, so a PNG cap under `"image/*"` applies.
- `serve` and `verify` require the object's `uploadId`, size and type to equal the recorded byte facts.

## Documentation corrections

**Fills a gap.** These are corrections to research text, not design changes.

- `research/03-api/01-server-router.md` says Effect Schema works "via `Schema.standardSchemaV1`". The v4 export is `Schema.toStandardSchemaV1` (`packages/effect/src/Schema.ts`, and `dist/Schema.d.ts` line 1046 in the installed 4.0.0).
- The research serve example builds `const files = {...}` before passing it, which loses contextual typing and fails under strict mode with TS7031. The sketch passes the options inline.
- `tsconfig.base.json` has no DOM lib, so server code cannot name `FormDataEntryValue`. The files API takes `Exclude<ReturnType<FormData["get"]>, null>`, which is the same type from the web-standard globals Node's types provide. The public signature reads the same to a caller.

No other changes are made to `authorize`, `key`, `onUploaded`, `onError`, `formatError`, upload target semantics, the `Storage` methods, completed fields, ref verification inputs or documented error codes.
