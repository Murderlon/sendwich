# Architecture: `#protocol` and the server core

This is the synthesized design from the architect arena on `#protocol` and `puppy/server`. The type sketch lives in [`sketch/`](sketch/). [`DEVIATIONS.md`](DEVIATIONS.md) lists every change from `research/03-api/`. [`CONCURRENCY.md`](CONCURRENCY.md) argues the receipt design and lists the schedules the model test must cover. [`FIRST-SLICE.md`](FIRST-SLICE.md) orders the build.

## Problem

puppy needs a private wire protocol and a portable server core behind the reviewed Promise API. Routes must infer claims and Standard Schema outputs through a staged builder. Receipts must survive crashes, concurrent retries, token expiry and objects that someone else wrote. The `Storage` contract gives create-only `put` and atomic publication of bytes plus `uploadId`. It gives no compare-and-swap, no transactions and no conditional delete. Effect v4 runs the internals, and no Effect type may reach a public export. The repository's Effect diagnostics fail `tsc` on `Date`, `Math.random`, async functions and Node built-ins, so clock, randomness and crypto reach the core as Effect services. Server code runs on Node, Bun, Deno and Workers through `router.fetch`, and `tsconfig.base.json` has no DOM lib.

## Usage (caller's view)

The full caller's view is [`sketch/src/server/usage.example.ts`](sketch/src/server/usage.example.ts). It mirrors `research/03-api/01-server-router.md` and `03-storage-and-files.md`. Three call sites show what changed for the caller.

```ts
const p = createPuppy<Context>()({
  storage: fsStorage({ directory: "./uploads", publicUrl: "/files" }),
  secret: process.env.PUPPY_SECRET,
  formatError: ({ error }) => ({ message: error.message, field: error.field ?? null }),
})

p.route({ accept: { "image/*": { maxSize: "8MB" } }, input: Schema.toStandardSchemaV1(TicketInput) })

uploadRouter.serve(request, {
  context: () => ({ user }),
  authorize: { avatar: publicAccess, attachments: ({ ctx, claims }) => claims.userId === ctx.user?.id },
})
```

`publicUrl: "/files"` is the one place the mount is written. `fsStorage` derives both `url(key)` and the serve mount from it, so `serve` keeps the research call shape with no `basePath`. Effect Schema users call `Schema.toStandardSchemaV1`, which is the real v4 name. `p.route` throws at startup when an accepted type is not in the registry. The test's view is [`sketch/test/receipts.test.ts`](sketch/test/receipts.test.ts), which runs each named adversarial schedule from [`sketch/test/receipt-model.ts`](sketch/test/receipt-model.ts) under `@effect/vitest`.

## Shape

Data comes first.

- **Grant.** One signed token payload, parsed once into branded `UploadId`, `StorageKey` and `StorageId` values (`server/domain.ts`). It binds route, storage, key, exact size, declared type, claims, input, expiry and the transport kind, which is `handler` in the MVP (D6).
- **Receipt facts.** Each upload has at most three immutable storage objects. The pending manifest at `.puppy/receipts/<key>.json` reserves the key for one grant. The verdict witness at `.puppy/receipt-states/<id>/verdict.json` is either `stored` with verified byte facts or `rejected` with the rejection code. The complete witness at `.puppy/receipt-states/<id>/complete.json` holds the hook result and byte facts, never a ref or URL. Every write is create-only, and the first writer of each object wins. `read` joins the facts into the `Receipt` union `pending | stored | rejected | complete` (`server/receipts.ts`). Per **Separate Before Serializing Shared State**, no writer ever updates a shared status object. Stored and rejected are two values of one object, so the two terminal verdicts exclude each other by construction (**Type System Discipline**).
- **Known types.** One table in `protocol/mime.ts` lists every type puppy can verify, with its extension, media class and magic signature. A signature is a list of alternatives, and each alternative is a conjunction of byte patterns. WebP needs both RIFF and WEBP. GIF accepts either header. The sniff window, accept wildcards, extension derivation and the serve inline allowlist all derive from this table (**Model the Domain**).
- **Restrictions.** `protocol/restrictions.ts` normalizes `accept` once at `p.route`, resolving each pattern against the table. `checkFile` is the one rule the client and the server both run.
- **Action.** `server/http.ts` classifies a request from method and query alone into `config | preflight | authorize | upload | reject`, then one exhaustive switch dispatches. A later transport adds its own action.
- **Failures.** Internal Effects fail with tagged classes from `server/errors.ts`, so each signature lists what can go wrong. Bugs and broken contracts are tagged defects instead, raised with `Effect.die`. `toPublic` is the one exhaustive table from a `CoreError` to the public `PuppyError` or `RefError`, and only the edge calls it (D7).

The PUT flow reads in one direction. `http.classify` picks `upload`. `tickets.verifyGrant` authenticates the token, checks expiry, the route query and `target === "handler"`. `receipts.resume` checks full grant identity before any state branch, then replays, finishes, refuses or asks for a publish. `content.publishHandler` streams through `checkedBody`, which sniffs before `put`, counts every byte and records its own fault so a storage that wraps the stream error cannot change the code. `receipts.recordVerdict` writes the verdict. `receipts.finish` runs `onUploaded` and writes the complete witness. `receipts.respond` signs a fresh ref and resolves the URL. `edge.toPromise` runs the Effect once, maps the `CoreError` through `toPublic`, and turns defects into a redacted `server` error. A later direct `complete` path is the same with `content.verifyObject` in place of `publishHandler`.

Load-bearing decisions follow.

- Recovery converges from any crash point because each step either finds its fact already written or writes it create-only (**Make Operations Idempotent**). A losing writer reads and returns the winner. Two concurrent hooks that return different JSON both answer with the first durable result.
- Nothing in the core deletes an object it did not just fail to publish.
- Every response is built by `respond`, so a replay late in the token TTL still carries a ref with its full lifetime. Nothing time-bound is persisted.
- Parsing happens where data enters (**Boundary Discipline**). `services.storageLayer` parses every storage result and turns `AlreadyExists` into the `exists` outcome value. Tokens are authenticated before their payload is parsed. Hook results are JSON-checked inside the closure the route compiler builds.
- The staged builder makes `authorize` structural. A route without it is not assignable to `p.router`, and claims, results and schema outputs must be `JsonSafe` (**Type System Discipline**). The planted-bug checks in the verification note prove both.

Interface depth. The route author writes policy in five stages and never coordinates receipt steps. The storage author implements five Promise methods and an optional `mount`. `fetch`, `serve`, `files` and `routeConfig` hide transport choice, reservation, byte verification, recovery, hook execution, replay, ref signing and cache headers. The public index exports no envelope, receipt, service or Effect type. The one addition to the public surface is `Storage.mount` (D2), and it removes a hand-synced path option.

The design deliberately does not delete rejected or orphaned bytes, run hooks exactly once, sweep expired reservations, serve SDK writes, or accept types it cannot sniff.

### Module map

Every path is under `packages/puppy/src/`.

- `protocol/index.ts` is the private `#protocol` entry.
- `protocol/json.ts` owns `Json`, `JsonSafe` and the one JSON validator.
- `protocol/errors.ts` owns error codes and their retry and HTTP policy.
- `protocol/mime.ts` owns the known-type registry, the sniff window, `sniff` and `servesInline`.
- `protocol/restrictions.ts` owns sizes, accept normalization against the registry, and `checkFile`.
- `protocol/wire.ts` owns query and header names and the request, target, config and completed envelopes.
- `protocol/tickets.ts` owns versioned token and ref payload shapes.
- `server/index.ts` owns the public entry and synchronous construction.
- `server/types.ts` owns staged inference, hook arguments and router and serve contracts.
- `server/standard-schema.ts` owns the copied Standard Schema V1 types.
- `server/errors.ts` owns the public `PuppyError`, `RefError` and `AlreadyExists`, the internal tagged errors, and the `toPublic` table.
- `server/storage.ts` owns the public `Storage` contract and `defineStorage`.
- `server/domain.ts` owns branded identities, grants, byte facts and rejections.
- `server/services.ts` owns the storage port with its `written | exists` outcome, crypto services and hook invocation.
- `server/route.ts` owns route compilation and batch authorization.
- `server/tickets.ts` owns token and ref signing, rotation and expiry.
- `server/receipts.ts` owns receipt facts, resume, verdicts, completion and the one response builder.
- `server/content.ts` owns the checked body with its own fault, handler publication and object verification.
- `server/http.ts` owns `Action`, `classify` and the dispatch switch, with Origin, CORS and cache rules.
- `server/serve.ts` owns mount matching from storages, receipt-based access, safe headers, ranges and ETags.
- `server/files.ts` owns the files API, ref verification and SDK put.
- `server/edge.ts` owns the single Effect-to-Promise runner.

## Synthesis decision

Three candidates entered. The cross-judge, codex gpt-6-astra, scored candidate A (codex) 24 of 30, B (opus) 14 and C (fable) 11 (verdict at `/tmp/arena-puppy-core/judge-astra.md`). A is the base. Its immutable receipt facts are the only design of the three where a late stored write cannot downgrade a complete receipt and where concurrent hooks with different results converge. It also changed the fewest public shapes. A's receipt representation, full-grant binding, signed transport binding, first-writer completion and reinspection of owned pending bytes are kept unchanged.

Grafts, each folded into A's own module rather than added beside it:

- **Fresh ref and URL per response.** A's complete witness embedded the whole response, so a replay after the ref TTL returned an expired ref. The witness now stores the result and byte facts only, and `receipts.respond` signs and resolves at response time, as B's `describe` does (`candidate-opus/src/server/receipts.ts`).
- **MIME registry.** B's alternatives-of-conjunctions table and derived sniff window (`candidate-opus/src/protocol/mime.ts`) now back A's protocol restriction ownership. B's text heuristic is not adopted as policy. The `text` signature kind fails closed until the owner decides (open question 1).
- **Independent body verdict.** B's guard records its own `too_large` or short-body fault (`candidate-opus/src/server/bytes.ts`). It is now the `fault` field of A's `CheckedBody` in `content.ts`, and it also covers a storage that publishes despite a broken body.
- **Action union.** C's request classification (`candidate-fable/src/server/handle.ts`) is now `classify` in A's `http.ts`, with A's stricter method and query rules, the required matching Origin and the signed transport checks kept.
- **`written | exists` outcome.** C's `wrapStorage` (`candidate-fable/src/server/storage.ts`) turns `AlreadyExists` into an outcome value in A's `StoragePort`. The public Promise `Storage` contract and A's result parsing are unchanged.
- **Public-edge defect handling.** B's first-slice unit 10 (`candidate-opus/FIRST-SLICE.md`) found that v4 `runPromise` rejects with the raw defect. `edge.toPromise` now maps defects to a `server` `PuppyError` with the cause kept, and the first slice tests it.
- **Schema adapter name.** B found `Schema.toStandardSchemaV1` in `packages/effect/src/Schema.ts`. The usage example calls it, and it typechecks against the sketch's Standard Schema shape.

Rejected:

- The unconditional `delete(key)` after a failed direct inspection, present in all three candidates. The judge showed it deletes a later valid upload or a foreign object. D1 replaces it.
- A's required `basePath` and optional `storage` on `serve`. They duplicate the path the storage already declares. D2 replaces them with C's storage mount.
- B's and C's mutable receipts, which allow the complete-to-stored downgrade.
- C's receipt read that skips the id comparison, and C's unbound transport, which let direct bytes complete without inspection.
- B's public `RouterState` symbol, which leaked `ManagedRuntime` into the declaration graph.
- B's and C's required SDK claims, C's changed `onError` arguments, and B's optional Origin.
- A's hand-rolled Standard Schema interface. It rejected `Schema.toStandardSchemaV1` output under `exactOptionalPropertyTypes`, so the sketch now mirrors the spec's optional `types` and `path` fields exactly.

## Tradeoffs accepted

- We accept up to three small receipt objects and extra reads per upload in exchange for monotone recovery across processes without a stronger Storage API.
- We accept duplicate concurrent hooks in exchange for the documented at-least-once contract. Every response converges on the first durable result.
- We accept keys that stay reserved after deletion or rejection in exchange for collision safety. A sweeper is post-MVP.
- We accept a signing operation and a `url` call on every replay in exchange for refs that never arrive expired.
- We accept that SVG and plain text are recognized by a bounded text check rather than a full XML parse, in exchange for never passing an unsniffed type. Both are served as attachments (P02 reconciliation).
- We accept buffering unknown-length SDK bodies under the route cap in exchange for keeping `Storage.put`'s exact-size argument. Handler uploads stay streamed.

## Alternatives considered

- **One mutable receipt object.** It is smaller, but without conditional replacement a delayed writer can downgrade `complete` to `stored`, and the judge's schedule against candidate B shows the hook then reruns after a successful completion. It exposes no less to callers and hides less.
- **Conditional delete on mismatch.** Deleting only the inspected generation needs a version-conditional delete in `Storage`. That widens the public contract for every custom storage and still gives no security, because an attacker who uploads bad bytes never calls `complete`.
- **A `basePath` option on `serve`.** It is explicit, but it makes the mount a second copy of `publicUrl` that the caller must keep in sync, and it needs an extra `storage` option for route overrides. The storage mount hides both.
- **Process-local locks or a database outbox.** A mutex protects one worker only. An outbox needs infrastructure the MVP rules out and still cannot make user side effects exactly once.

## Implementation reconciliation

PR owners record accepted deviations from this design here, with the acceptance source.

### P02: `#protocol`

Accepted by the P02 owner on 2026-10-26 under the program's autonomy grant. The protocol was rebuilt on Effect the same day under the operator's rule that every internal module is written with Effect. Each item has a row in `research/decisions.tsv`.

- **Effect in `#protocol`.** Effect Schema parses every boundary: wire envelopes, token and ref payloads, route options, sizes and the JSON check. Fallible functions return `Result` or `Option`. A decode failure is a `DecodeError` (`Data.TaggedError`) with `field` and `message`. Protocol shapes stay plain TypeScript interfaces, and each schema is checked against its interface with `satisfies Schema.Codec<…>`, so P03 and P07 can reuse the shapes in public types without putting Effect in their declaration graph. The entry bundled and minified with esbuild 0.25 is 90,979 bytes, 30,875 bytes gzip. A bare `Schema.decodeUnknownResult` of a three-field struct is already 24,661 bytes gzip, and puppy's own protocol code is 4,109 bytes gzip. The Schema modules are 49.8% of the minified bundle, the rest of Effect 41.9% and puppy 8.4%. The 12 KB rule predates the Effect rule, and the root re-baselines it from these numbers.
- **SVG and text (open question 1).** A `text` signature carries an `xmlRoot`. `text/plain` (`xmlRoot: null`) needs a window with none of the WHATWG mimesniff binary data bytes (0x00 to 0x08, 0x0B, 0x0E to 0x1A, 0x1C to 0x1F) that decodes under `new TextDecoder("utf-8", { fatal: true })`. Tab, LF, FF, CR and ESC pass. DEL and the C1 controls also pass, because mimesniff does not count them as binary. The decoder streams when the file is longer than the window, so a character cut by the window passes and a character cut at the true end of the file fails. `image/svg+xml` (`xmlRoot: "svg"`) needs the same text check, then an optional XML declaration, any whitespace, comments and doctype (with an internal subset), then an `<svg` root followed by whitespace, `>` or `/`. The decoder strips a BOM first. A processing instruction, an upper-case root or UTF-16 does not match. Both classes serve as attachments. `image/*` still never matches SVG.
- **Sniff windows.** `sniffWindow` is the largest magic offset plus length in the table, 12 bytes, with no 512-byte floor. Text checks read their own `textSniffWindow` of 4,096 bytes. `sniffLength(known)` tells the server how many leading bytes a declared type needs, so a PNG upload still buffers 12 bytes.
- **`sniff` identifies.** `sniff(head, size)` returns `Option<KnownType>`, the one type the bytes are. It replaces the sketch's `sniff(known, head): boolean`. Magic rows win over the SVG root, and the SVG root wins over plain text, because `%PDF-` and `GIF89a` are also valid text and every SVG is also text. The server's byte check compares the sniffed type with `grant.type`. `size` is the declared size, which the text check needs to tell a cut character from a truncated file. Sniffing establishes the container type, not inert content. `<!--ftypavif--><script>` sniffs as an inline AVIF, so P09 must send `X-Content-Type-Options: nosniff` and the sandbox CSP on every file response.
- **JSON check.** `json` is a `Schema.declare` over one guard that reads property descriptors before any value. It accepts only finite numbers, strings, booleans, null, arrays with `Array.prototype` and index keys, and objects whose prototype is `Object.prototype` or null, nested at most 64 levels. `Schema.Json` was dropped because it runs getters before any filter, so a throwing getter escaped the `Result`, and it accepted an object whose prototype chain carries a `toJSON` that rewrites the data at serialization. `isJson` is `Schema.is(json)`. Envelope fields typed as JSON (`meta`, `input`, `claims`, `result`, `data`) carry the check, so a bad subtree fails at its own field, such as `input`.
- **Decoding JSON text.** `decodeJson(schema)` returns a decoder from body text to `Result<A, DecodeError>`. `field` is a JavaScript path built from the Schema issue path, such as `files[0].size` or `accept["font/*"].maxSize`, and `message` is the Schema message prefixed with the field. A body that is not JSON fails with `field: null`.
- **Registry.** `video/mp4` joins the table, matched by `ftyp` at offset 4 plus a major brand at offset 8, because the P02 live lane sniffs a real MP4. The brands are `isom`, `iso2` to `iso6`, `mp41`, `mp42`, `avc1`, `dash`, `mmp4`, `M4V `, `XAVC` and `qt  `, so QuickTime and iPhone recordings pass as `video/mp4`. `mif1` stays out of AVIF because HEIC files carry it too. `audio/wav` is `RIFF` at 0 plus `WAVE` at 8, which never collides with WebP's `WEBP` at 8. `audio/mpeg` is an ID3v2 header (`ID3` plus major version 2, 3 or 4), with no bare frame-sync signature because two bytes collide too easily. Magic bytes drop the unused `null` wildcard. `MediaClass` drops the unused `archive`. `classPolicy` holds the inline and wildcard rules per class, so a wildcard `top/*` matches the rows under `top/` whose class allows wildcards, and only `vector` (SVG) opts out.
- **Error table.** `errorPolicy` holds `status`, `retryable` and `carries` (`data`, `hint` or `none`) per code. Client-only codes (`network`, `transform`) have a `null` status instead of `0`. `ServerErrorCode`, `DataErrorCode`, `HintErrorCode` and `PlainErrorCode` derive from the table, so no second list of codes exists. `WireError` is a union that carries `data` only for `forbidden` and `bad_input`, and an optional `hint` only for `too_large` and `invalid_type`. Its schema has one member per server code, because Effect discriminates a union only on a single literal per member. An unknown code fails with `field: null`. A `bad_input` envelope requires `data`, so P05 decides what 404 and 405 bodies carry.
- **Restrictions.** `normalizeRestrictions` decodes the route options through Schema and returns `Result<RestrictionConfig, DecodeError>`. It fails on a route `maxSize` beside an accept record, on a pattern listed twice after case normalization, on an empty accept, on an unverifiable pattern and on a `maxFiles` below 1. A bad route `maxSize` fails on the field `maxSize`. The returned config, its accept array and each rule are frozen, so a caller cannot raise a limit after startup. `parseSize` returns `Result<number, DecodeError>`. It parses through `effect/ByteSize` after a unit check that admits `B`, `KB`, `MB`, `GB`, `KiB`, `MiB` and `GiB`, and it rejects any size that is not a whole number of bytes, such as `"1.1MiB"`. `checkFile` returns `Result<AcceptedFile, FileRejection>`, where `FileRejection` is `{ reason: "type" }` or `{ reason: "size", maxSize }`, the `reason` fields of the client rejection in `research/03-api/00-overview.md`.
- **Wire narrowing.** The route config JSON decodes `maxFiles` as a positive whole number, matching the normalizer. `TokenFile.type` is `KnownTypeName`, decoded as a literal of the registry types, so the token signs the normalized type. `UploadTarget.kind` decodes as the literal `"handler"` (D6), and the token's `target` reuses that literal. A kind table returns when a second kind lands.
- **Optional input.** `AuthorizeRequest.input` and `TokenPayload.input` are optional keys. They are absent when the route takes no input or the client sends none, so a Standard Schema that accepts `undefined` sees `undefined`, not `null`.

### P03: route builder and storage contract

Accepted by the P03 owner on 2026-10-26 under the program's autonomy grant. Each item has a row in `research/decisions.tsv`.

- **Public and internal errors split.** `server/errors.ts` holds only the plain `PuppyError`, `RefError` and `AlreadyExists`. The internal `Data.TaggedError` classes, the `CoreError` union, `toPublic` and `fromHook` live in `server/failures.ts`. With both in one module, `errors.d.ts` imported `effect/Data` and `effect/Match`, and `puppy/server`'s declarations reached Effect. The walk from `dist/server/index.d.ts` and `dist/storage/memory/index.d.ts` now finds no `effect` import in any server or storage file. It still reaches `dist/protocol/*.d.ts`, which import Effect for the protocol's schemas while exporting the plain interfaces the server uses (the P02 design).
- **Only P03's failures.** `CoreError` is `HookRejected | HookFailed`, and the one defect is `InvalidHookResult`. P04 to P06 add their tags with their `toPublic` rows, which `Match.typeTags` forces. A thrown non-`PuppyError` becomes a `server` error with the default message and the thrown value as `cause`.
- **Router surface grows by phase.** `Router` carries the phantom `$types` (now with `context`) and nothing else until P05 adds `fetch` and P06 adds `files` and `serve`. `p.router` returns a frozen handle, and the compiled router sits in a private `WeakMap` in `route.ts`. `PuppyCore` holds the parsed secrets and the default storage. `formatError` and `cors` are typed options that P05 reads.
- **Key safety ships now, wired in P05.** `domain.ts` owns the branded `StorageKey` schema. A key is rejected when it is empty, starts with `/`, holds a backslash or a Unicode `Cc` control character, has a `.` or `..` segment, or sits under `.puppy/`. The compiled `CoreRoute.key` runs the hook (or the default `${file.id}${file.ext}`), maps a throw through `fromHook`, and dies with `InvalidHookResult` on an unsafe key. P05 calls it before any receipt or `put`.
- **Route names.** `p.router` rejects an empty name, `then`, and names starting with `$`. It also rejects a route with no `authorize` stage at runtime, for JavaScript callers the types cannot stop, and two different storage objects that share an id or a mount.
- **Standard Schema check.** `p.route` accepts any value with a `~standard` object holding `version: 1`, a `vendor` string and a `validate` function. Effect schemas are functions, so a plain-object check rejected `Schema.toStandardSchemaV1` output. `inputRequired` is true when the route declares `input`.
- **`JsonSafe` (in `#protocol`).** An optional key keeps its explicit `| undefined`, because Effect's `Schema.optional` and valibot's `v.optional` produce `caption?: string | undefined`, and the research's `attachments` route failed under `exactOptionalPropertyTypes`. A required key whose value may be `undefined` is still rejected, matching the runtime JSON check. A rejected value maps to the named `NotJsonSafe` type instead of `never`, so a `Date` in claims reports `Type 'Date' is not assignable to type 'Date & NotJsonSafe'` with the rule in the message.
- **Empty claims and meta.** `publicAccess` claims and the default `meta` are `Readonly<Record<string, never>>` instead of `Record<never, never>`, which Oxlint's `no-generated-empty-object-type` rejects.
- **Public type re-exports.** `puppy/server` re-exports `Accept`, `AcceptRule`, `DefaultErrorData`, `RestrictionConfig`, `ServerErrorCode`, `Size` and `SizeUnit` from `#protocol`. Without them a consumer's `tsc --declaration` on `routeConfig(router)` failed with TS2883, because the private `#protocol` path cannot be named.
- **Storage shape.** `Storage` members are property signatures (Oxlint `method-signature-style`), and `mount` is `string | undefined` so a derived mount can be passed through under `exactOptionalPropertyTypes`. `createPuppy` and a route `storage` both go through `defineStorage`, so every storage is checked once at startup.
- **memoryStorage.** It takes `{ id?, mount? }`, with `id` defaulting to `"memory"`, so two memory storages can coexist in one router. Its methods are Effects turned into the Promise contract with `flow(effect, Effect.runPromise)`. `put` buffers the stream, races it against the abort signal, and commits bytes plus `uploadId` in one synchronous `Map` check-and-set. `url` is `${mount}/<encoded key>` when a mount is set, else `null`. Range reads are not implemented, which the contract allows.

### P04: tokens and refs

Accepted by the P04 owner on 2026-10-26 under the program's autonomy grant. Each item has a row in `research/decisions.tsv`.

- **Sealed format.** A token or ref is `<purpose>.<payload>.<mac>`. `purpose` is `upload` or `ref`, `payload` is the base64url JSON of the `#protocol` payload, and `mac` is the base64url HMAC-SHA-256 of `<purpose>.<payload>` under the current secret. The purpose is both in the MAC input and in the payload. Opening checks the shape and the prefix, then the MAC under every configured secret, then decodes the payload with `tokenPayload` or `refPayload`. A ref presented as a token therefore fails on its purpose before any crypto runs, and a forged prefix fails the MAC.
- **Opened types.** `openToken` and `openRef` return the `#protocol` `TokenPayload` and `RefPayload`. The sketch's branded `Grant` and `TrustedRef` wait for their first consumer in receipts. `tickets.ts` exports `Grant` as the seal input, which is the payload without `version`, `purpose`, `issuedAt` and `expiresAt`.
- **Rejection reasons.** `TokenRejected` carries `invalid`, `purpose` or `expired`. The sketch's `malformed` and `signature` merge into `invalid`, because both map to the same `forbidden` and a split only tells an attacker which check failed. There is no `wrong_transport` reason. The payload schema decodes `target` as the literal `handler`, so a token for another transport fails as `invalid` until a second transport lands. There is no `wrong_route` reason. P05 compares the PUT's `?route=` with the opened payload's `route`. `RefRejected` carries `invalid` or `expired`, and a token presented as a ref is `invalid`. A changed storage id or a removed route is `expired`, as designed.
- **Expiry rule.** A token is valid while the opening server's `Clock` reads at most `expiresAt`, so it opens at exactly `issuedAt + 10 min` and fails one millisecond later. The sketch wrote `>=`. `issuedAt` is informational. Only the opening clock decides, so a sealing clock that runs ahead lengthens a token by its skew.
- **Header budget.** A token longer than 6,000 bytes (6 KB in the repo's decimal units) fails at seal time with `BadRequest`, which `toPublic` maps to `bad_input`. Opening rejects any longer string as `invalid` before any crypto. Base64url JSON is ASCII, so string length is byte length.
- **Crypto services.** `webCryptoLayer(host)` provides only `Hmac`, over `host.subtle`, importing the key per call. A rejected `subtle` call dies with `CryptoFailure` (`sign` or `verify`). Effect's `Crypto.Crypto` joins the layer in P05 with `newUploadId`, its first consumer.
- **New failures.** `failures.ts` gains `BadRequest`, `TokenRejected`, `RefRejected` and the `CryptoFailure` defect, with `toPublic` rows. An expired token is `PuppyError("expired")` with the default message. Every other token rejection is `forbidden` with "The upload token is not valid for this upload. Start the upload again."

### P05: upload through the handler with receipts

Accepted by the P05 owner on 2026-10-26 under the program's autonomy grant. Each item has a row in `research/decisions.tsv`.

- **404 and 405 bodies.** `classify` turns an unknown query or route into `Unroutable` with status 404, and an unknown method into status 405 with an `Allow: GET, HEAD, POST, PUT, OPTIONS` header. Both reach the client as a `bad_input` wire error, because the error table has no 404 or 405 code. Its `data` comes from `formatError` like every other `bad_input` and `forbidden` body, so the client's typed `data` never sees a second shape. Neither runs `context`.
- **One public error mapper.** `toPublic` has one caller, `publicError` in `edge.ts`. `toPromise` uses it to reject with a `PuppyError` or `RefError`. `fetchEffect` uses it, through `puppyError`, to build every error `Response` and to give `onError` its `PuppyError`. A defect becomes `PuppyError("server")` with the defect as `cause` and the default message. `fetch` therefore never rejects on a failure or defect; it resolves to an error response.
- **Error bodies.** Codes that carry `data` (`forbidden`, `bad_input`) run `formatError` once. A `formatError` that throws or returns non-JSON turns the response into a redacted 500 `server` body. `createPuppy` compiles `formatError` into an Effect at startup, so the default data is `{ message }`.
- **Token TTL at PUT start.** The PUT opens its token before it reads any receipt or byte. A token valid when the PUT starts stays valid while that PUT streams, even past `expiresAt`. A retry after `expiresAt` gets 401 `expired`, which is final (CONCURRENCY.md).
- **Checked body.** The guard reads `min(sniffLength(type), size)` bytes before `put` (12 for a PNG, 4,096 for text), and sniffs them. It then counts every byte. It holds the latest chunk back until the next chunk or the end arrives, so a storage that reads exactly `size` bytes never receives the last byte of an oversized body. Its fault sits in a `Ref` that `publishHandler` reads when `put` fails, so `too_large` wins over a storage's wrapped stream error. A body that ends early, or whose stream errors, is `ShortBody`, which the client sees as 400 `bad_input`. `Content-Length` is never trusted.
- **Receipt objects.** The manifest is `{ version: 1, grant }`, where `grant` is the token payload without `version`, `purpose`, `issuedAt` and `expiresAt`. The verdict is `{ version: 1, status: "stored", bytes: { size, type } }` or `{ version: 1, status: "rejected", code }`. The complete witness is `{ version: 1, bytes, result }`. The rejected verdict drops the sketch's observed size and type, which nothing reads. Grants stay the unbranded `tickets.Grant`; the key was parsed with `storageKey` at authorize, before it was signed.
- **Claim.** Authorize heads the key first, so a key held by any object fails before anything is written. It then creates the manifest. An `exists` outcome reads the manifest and compares the full grant, which a fresh id never matches. Either collision returns 500 `server` with a message that tells the developer to include `file.id` in the key.
- **No head after publish.** A `written` publish without a fault records `stored` from the grant's size and type, without a `head` to confirm the storage's `uploadId`. The storage contract and its conformance kit own that guarantee. A `written` publish with a fault records `rejected`, as designed.
- **Authorize.** The body is read through a 1,000,000-byte cap. The server re-checks the batch: more files than `maxFiles` is `bad_input` on `files`, an unaccepted type is 415 `invalid_type` on `files[i].type`, and an oversize file is 413 `too_large` on `files[i].size`. Input and meta run through the route's Standard Schema; an issue is `bad_input` on a path such as `input.ticketId`. Without a schema, input is dropped and meta is `{}`. `context` runs after all of that, once, then `authorize` once. Each file gets 16 random bytes as a base64url id from Effect's `Crypto.Crypto`, which `webCryptoLayer` now provides. The target URL is the request path plus `?route=<name>`.
- **Origin and CORS.** `cors.origins` are normalized to URL origins at `createPuppy`, which throws on a value that is not a URL. The authorize POST and an OPTIONS preflight need an `Origin` equal to the request's own origin or a listed one. A PUT checks `Origin` only when one is present. Responses to a listed origin carry `Access-Control-Allow-Origin`, and `Vary: Origin` whenever `cors` is set. A preflight answers 204 with the allowed methods, `content-type, x-puppy-token`, and a 600-second max age.
- **Config.** `GET` with no query returns the route config JSON with `Cache-Control: no-cache` and an ETag of the config's Effect `Hash.string`, quoted. A matching `If-None-Match` gets 304. `HEAD` returns the headers only. Any query on `GET` is a 404.
- **Hooks.** `onError` runs best effort for every failed PUT after the token opens, with the same `PuppyError` the client receives, and `file.url` set to `null`. `fetch` hands `context` to the core as a lazy Effect, so only authorize runs it.
- **Cancellation.** `fetch` does not pass `request.signal` to the runner yet. A client that disconnects errors the body stream, which the guard records as `ShortBody`, and `put` sees the failed stream. The adapters in P08 own the signal.
- **Generated model.** The model test uses plain fast-check arbitraries (C6). `fc.asyncProperty` hands each command sequence to a queue that a worker fiber inside `it.effect` drains, so every command runs under the test's `TestClock` and no test calls `Effect.runPromise`. Schedules 7, 8 and the direct half of 4 wait for direct uploads (D6). Schedule 6 stopped at the replay; P06 added its `verify` step.
- **Live harness.** `node packages/puppy/test/live/server.ts` runs under Node 26 type stripping with no flag and imports the built `dist`, so run `pnpm build` first. It takes `--storage memory|null|fs`, `--dir`, `--port`, `--allowed-origin` (repeatable), `--clock-offset-ms` (it shifts `Date.now`, which Effect's live `Clock` reads), and `--stall-after-publish` (the storage never answers after an object publishes, for the kill -9 lane). The routes are `avatar`, `attachments` (PDF up to 500 MB, for the streaming check), `collide` (a fixed key) and `private` (needs a `session` cookie).

### P06: refs and the files API

Accepted by the P06 owner on 2026-10-26 under the program's autonomy grant. Each item has a row in `research/decisions.tsv`.

- **Public types.** `FilesApi`, `VerifiedFile`, `StoredFile`, `UploadBody`, `FormValue` and `UrlExpiry` live in `types.ts`, and `Router` gains `files`. `server/files.ts` holds only the Effect implementation, so the `puppy/server` declarations still import no Effect.
- **Verify.** An empty or absent value is `missing`, and a `File` is `invalid`. `openRef` then checks the MAC, the purpose and expiry. A storage id that changed is `expired`. The route check comes next, so an expired ref from another route reads `expired`. Verify then reads the complete witness by the ref's id and heads the key. The head's `uploadId`, size and type must equal the witness's byte facts, or the ref is `invalid`. The manifest is not read, because the signed ref already binds id and key. This finishes schedule 6: the replayed ref of a deleted upload fails as `invalid`.
- **Ref errors.** `RefRejected` carries `missing`, `invalid`, `expired` and `wrong_route`, each with a fixed message that says how to fix it. `count` has its own `RefCount` tag with `min`, `max` and `received`, so its message can name the bound. `verifyAll` keeps the sketch's required options object, where `min` defaults to 0 and `max` to unbounded. It checks the count before it verifies any ref, then verifies in order, and the first failure rejects.
- **SDK put (D3).** The key is parsed with `storageKey`, so a bad key is `bad_input` on `key`. A type the route does not accept is `invalid_type` on `type`. A `Blob` or `Uint8Array` streams with its known size. A `Response` or `ReadableStream` is buffered to its end under the route's cap for that type, and past the cap it is `too_large` on `body`. A key that holds a receipt manifest or any object rejects with the public `AlreadyExists` (internal `KeyTaken`), so the write is create-only. The bytes go through `publishHandler` and its `checkedBody` under a fresh random `uploadId`, which no ref or witness ever names. SDK objects therefore never verify, and serve will 404 them.
- **URL expiry.** `files.url` takes `expiresIn` as whole seconds or a `UrlExpiry` string such as `"30s"`, `"5m"`, `"1h"` or `"7d"`, and parses it once to seconds for `Storage.url`. Effect durations do not parse `"5m"`.
- **Live harness.** `POST /form/verify/<route>`, `/form/verify-all/<route>` (with `max: 10`) and `/form/delete/<route>` read an urlencoded body into a `FormData` and call the files API. P08 replaces the test-only disk storage with `--storage fs`. A foreign file is raw bytes at `<dir>/<key>`; it has no puppy metadata and `head` reports `uploadId: null`. The avatar route now signs `{ userId: "live-user" }`.


### P08: filesystem storage

Accepted by the P08 owner on 2026-10-26 under the assigned phase brief. Each item has a row in `research/decisions.tsv`.

- **Disk format.** `fsStorage({ directory, publicUrl?, id? })` uses `defineStorage` alone. The default id keeps the documented `fs:<directory>` form, with `directory` resolved to an absolute path before constructing the id. Thus `./uploads` and `uploads` in the same working directory share an identity. An explicit stable `id`, such as `"uploads"`, keeps the server path out of tokens and refs. Changing an existing storage id invalidates its tokens and refs. One file at `<directory>/<key>` holds the eight ASCII bytes `PUPPYFS1`, a four-byte unsigned big-endian metadata length, UTF-8 JSON `{ type, uploadId }`, then the raw body. Metadata is bounded to 64 KiB and parsed with Effect Schema. `head` subtracts the header from the stat size; `get` streams from the body offset. A raw file written outside puppy reports its stat size, `application/octet-stream` and `uploadId: null`. This envelope makes metadata and bytes one publication, which a sidecar cannot do. Files are read through the adapter, never served directly as static files.
- **Publication and recovery (D5).** Each writer streams with backpressure to an exclusive `.puppy-tmp-<random>` file beside the final path, syncs it, hard-links it to the key create-only, syncs the parent, and closes and unlinks its temp file. `AlreadyExists` preserves the existing bytes and their `uploadId`. Explicit `ifAbsent: false` uses atomic rename. A body error or abort cleans up without publication. A process killed before linking leaves an unreachable temp file and no object at the key; a fresh retry succeeds. Crash leftovers are not swept by the MVP. Successful publication and an `AlreadyExists` winner are immediately visible through any new adapter instance, as the conformance kit requires.
- **Paths and errors.** Core and the disk boundary reject empty path segments, including repeated and trailing slashes. The disk boundary also rejects empty, absolute, traversal, control-character and backslash keys, while allowing core's reserved `.puppy/` keys. Parent symlinks are refused and reads open the leaf without following symlinks. `head` and `get` return `null` for missing keys, file parents and directory leaves. The storage directory is trusted server configuration and must not be writable by untrusted local processes that could replace parents concurrently. Failures retain their cause and reject the adapter Promise with `PuppyError("server")`. Directory I/O failures name the resolved directory and permissions fix. Invalid keys, unsafe paths, corrupt metadata, body failures and aborts have separate short messages. Core logs causes through `Effect.logError` before returning redacted server errors over HTTP or rejecting the files API Promise. Temp removal runs even if close fails.
- **URLs (D2).** A root-relative `publicUrl` supplies the serve mount and URL prefix. Trailing slashes are removed and key segments are encoded separately. An absolute public URL supplies URLs without a mount; omitting it gives private URLs of `null`. Range reads remain optional and are not implemented.
- **Harness and proof.** `--storage fs --dir <dir>` replaces the buffering test-only `disk` implementation. The attachments PDF cap becomes 500 MB for the requested streaming check. A client-style curl upload against built `dist` leaves the object, receipt witnesses and no temp files. The conformance kit, a real pre-link `SIGKILL`, foreign pending-key rejection and generated create/delete/head sequences run in `test/storage/fs.test.ts`. The crash fixture installs source resolution hooks so this test never reads stale `dist`. Evidence lives in `~/.claude/orchestrate/puppy-mvp/evidence/p08/`.

### P07: the one-shot client

Accepted by the P07 owner on 2026-10-26 under the program's autonomy grant. Each item has a row in `research/decisions.tsv`.

- **Result shape.** `upload()` resolves `{ completed, failed, rejections, error }`. `completed` and `failed` hold the `complete` and `failed` members of `UploadFile`. Files that fail the client check never enter `files`, so the one-shot reports them in `rejections`, the same `Rejection` union the uploader snapshot carries. `research/03-api/` names only `{ completed, failed, error }`; `rejections` is an addition the operator may revisit. A batch error leaves `completed` and `failed` empty and keeps the rejections already found. A config failure has no rejections, because the limits are unknown.
- **Injected fetch.** `createClient({ url, fetch })` takes an optional `fetch(request) => Promise<Response>`, which tests point at `router.fetch`. uploadthing's client takes the same option. With a `fetch` injected, every request goes through it.
- **Transport.** The internals run on Effect behind a `Transport` service with `send` and `put`. GET and POST use fetch. The PUT uses `XMLHttpRequest` when the platform has one and no `fetch` was injected, because fetch reports no upload progress and a browser fetch with a streamed body needs HTTP/2. Elsewhere the PUT sends a `ReadableStream` that counts each chunk as fetch pulls it, so Node reports progress as bytes leave. The platform `fetch` is read when an upload starts, through one `globalFetch` override with its reason, so an SSR import touches no global.
- **DOM types.** The repo keeps no DOM lib. `File`, `Request`, `Response` and `AbortSignal` come from `@types/node`, which consumers in a browser get from their DOM lib. The client declares the `XMLHttpRequest` subset it calls as a structural interface and reads `globalThis.XMLHttpRequest` inside the function. A `/// <reference lib="dom" />` would have leaked DOM types into server code in the same program.
- **Origin.** The authorize POST sets `origin` to the endpoint's origin. A browser drops the header as forbidden and sends its own. Node sends it, which satisfies P05's rule that the POST carry a matching Origin. The Origin check is a browser CSRF defense, so this grants a Node caller nothing it could not forge.
- **Config.** Each client caches the route config with its ETag and revalidates with `If-None-Match`; a 304 reuses the cache. The GET runs before the client check, so a too-large file costs one GET and no POST or PUT.
- **Client check.** `checkFile` from `#protocol` runs on each file's declared type and size. Files past `maxFiles` among those that pass are rejected with `count`. Default messages name the file and the limit in bytes. The `messages` option from `04-client-vanilla.md` waits for the uploader in P11.
- **Errors.** A wire error body decodes through `wireError` and keeps its code, message, data or hint. A non-puppy 413 is `too_large` with hint `PLATFORM_LIMIT`. Any other non-puppy body, an unreadable 200 body (including an authorized upload target that is not a URL), a missing route and an unresolvable url are batch `server` errors with a message that says how to fix it; only a non-puppy status of 500 or more is retryable. A failed connection is `network`.
- **Abort.** The caller's signal races the upload. On abort the promise rejects with `signal.reason`, the platform's `AbortError` unless the caller passed a reason, as fetch does. Interruption aborts every in-flight request through `tryPromise`'s signal or `xhr.abort()`, and cancels a response body still arriving, because the body is read as an Effect stream whose reader is cancelled when the read is interrupted. The fetch signal alone does not cover the body: undici links a `Request`'s signal to the caller's weakly, so once the `Request` is collected after the headers arrive, the abort no longer reaches the connection.
- **One-shot limits.** PUTs run three at a time. The one-shot does not retry, so `attempts` is 1; retries belong to the uploader.
- **Size.** The client entry bundled and minified with esbuild 0.25 for the browser is 119,230 bytes, 40,674 bytes gzip, recorded only (the 10 KB budget is dropped). It contains no `createPuppy`.

## Open questions and risks

1. Resolved 2026-10-26 in P02 on the recommendation. SVG is recognized by an XML-root check and `text/plain` by a strict UTF-8 check of a bounded text window, both served as attachments. See the P02 entry under Implementation reconciliation.
2. Resolved 2026-10-26. SDK `files.<route>.put` stays unservable for the MVP, with no claims, receipt or ref (D3).
3. Deferred with direct uploads (D6): is a 10-minute token TTL long enough when `complete` arrives after a slow multi-gigabyte PUT?
4. Resolved 2026-10-26. Tests that pass `async` hooks to the public Promise API carry a per-line `// @effect-diagnostics-next-line asyncFunction:off -- <reason>`. No tsconfig override.
5. Resolved 2026-10-26. `puppy/server` takes no runtime or type dependency on `@standard-schema/spec`. The spec invites libraries to copy its types. `server/standard-schema.ts` holds them flattened, because `typescript(no-namespace)` rejects the spec's namespaces. A type test in P03 proves they equal the spec's, with the package as a devDependency only. Effect vendors the same types (`packages/effect/src/StandardSchema.ts`); uploadthing depends on the package instead.
6. Resolved 2026-10-26. `research/03-api/01-server-router.md` now names `Schema.toStandardSchemaV1`.
7. Resolved 2026-10-26. The serve example in `research/03-api/02-server-adapters.md` passes options inline per framework and says why. No `serveOptions` helper.
8. Deferred with direct uploads (D6): a bucket that does not enforce `If-None-Match` on presigned PUTs lets bytes be replaced after a `stored` verdict. Serve and `verify` compare `uploadId`, size and type, but not content. Is that acceptable for a storage that breaks the presign contract?
9. Resolved 2026-10-26. A replay after a deliberate `files.delete` within the token TTL returns a fresh ref for missing bytes, and `verify` rejects it as `invalid`. Accepted; `respond` does not head the key.

## Next implementation step

Build unit 1 of [`FIRST-SLICE.md`](FIRST-SLICE.md): `defineStorage` with mount validation and `memoryStorage` with create-only atomic publication, proven by the storage conformance tests.

## Verification

The sketch was copied to `/tmp/arena-puppy-core/synthesis-check/` with a `tsconfig.json` that extends the repository's own `tsconfig.base.json`, so every Effect diagnostic the repo enforces applied. It reused the install in `/tmp/arena-puppy-core/candidate-opus/` (`effect@4.0.0`, `@effect/vitest@4.0.0`, `typescript@7.0.2` patched by `@effect/tsgo@0.55.0`). `fast-check` is not installed there, so the generated model test stays typed pseudocode in `receipt-model.ts`. The thirteen named adversarial schedules are real typed data, and `receipts.test.ts` registers one `it.effect` per schedule.

`/tmp/arena-puppy-core/synthesis-check/verify.sh` runs `tsc --noEmit -p tsconfig.json` and the checks below. Every line passed on 2026-10-25, and again on 2026-10-26 after D6 and D7.

- The sketch typechecks with zero errors.
- A probe file with `Date.now()` fails with `effect(globalDate)`, which proves the diagnostics were active.
- A planted caller bug where `authorize` returns `{ at: Date }` fails with TS2322.
- A planted caller bug that passes a route without `authorize` to `p.router` fails with TS2741 on the missing `[authorized]` marker.
- Removing the `JsonSafe` constraint from `authorize`, and separately removing the `[authorized]` marker, each make an existing `@ts-expect-error` unused (TS2578), so the type contracts catch both regressions.
- Adding a tagged error to `CoreError` without a `toPublic` row fails to compile in `errors.ts`.

The first run surfaced four real problems that the sketch now fixes. `FormDataEntryValue` and `globalThis.Crypto` do not exist without the DOM lib. A's Standard Schema interface rejected Effect's schema. Example code with `async` hooks and `new Date()` tripped `asyncFunction` and `globalDate`.
