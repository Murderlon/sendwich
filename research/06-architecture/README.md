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

Accepted by the P02 owner on 2026-10-26 under the program's autonomy grant. Each item has a row in `research/decisions.tsv`.

- **SVG and text (open question 1).** A `text` signature carries an `xmlRoot`. `text/plain` (`xmlRoot: null`) needs strict UTF-8 with no C0 control except tab, LF, FF and CR, and no DEL. A UTF-8 sequence cut by the end of the window passes only when the file is longer than the window. `image/svg+xml` (`xmlRoot: "svg"`) needs the same text check, then an optional BOM, an optional XML declaration, any whitespace, comments and doctype (with an internal subset), then an `<svg` root followed by whitespace, `>` or `/`. A processing instruction, an upper-case root or UTF-16 does not match. Both classes serve as attachments. `image/*` still never matches SVG.
- **Sniff windows.** `sniffWindow` is the largest magic offset plus length in the table, 12 bytes, with no 512-byte floor. Text checks read their own `textSniffWindow` of 4,096 bytes. `sniffLength(known)` tells the server how many leading bytes a declared type needs, so a PNG upload still buffers 12 bytes.
- **`sniff` identifies.** `sniff(head, size)` returns the one `KnownType` the bytes are, or `null`. It replaces the sketch's `sniff(known, head): boolean`. Magic rows win over the SVG root, and the SVG root wins over plain text, because `%PDF-` and `GIF89a` are also valid text and every SVG is also text. The server's byte check is `sniff(head, size)?.type === grant.type`. `size` is the declared size, which the text check needs to tell a cut character from a truncated file.
- **No Effect runtime in `#protocol`.** Protocol code is plain functions. It imports only `effect/Predicate` guards, which bundle to 134 bytes gzip. `Schema.decodeUnknownResult` of a three-field struct bundles to 22.6 KB gzip and a minimal `Effect.runPromise` to 7.5 KB, against a 12 KB `#protocol` budget and a 10 KB client budget.
- **Decoders over JSON text.** Envelope and payload parsers are `Decoder` values run by `decodeJson(decoder, text)`. It returns `ParseResult` with `field: string | null`, where the field is a path such as `files[0].size`. The lint rule `anti-slop/no-unknown-parameters` bans `unknown` parameters, so decoders narrow the `Json` that `JSON.parse` produces. The sketch's `parseJson(value: unknown)` becomes the type predicate `isJson`. It rejects non-plain objects, cycles, accessors, symbol keys, `__proto__` keys and nesting past 64 levels, and `decodeJson` applies it to every body.
- **Registry.** `video/mp4` joins the table, matched by `ftyp` at offset 4 plus a major brand at offset 8, because the P02 live lane sniffs a real MP4. Magic bytes drop the unused `null` wildcard. `MediaClass` drops the unused `archive`. `classPolicy` holds the inline and wildcard rules per class, so a wildcard `top/*` matches the rows under `top/` whose class allows wildcards, and only `vector` (SVG) opts out.
- **Error table.** `errorPolicy` holds `status`, `retryable` and `carries` (`data`, `hint` or `none`) per code. Client-only codes (`network`, `transform`) have a `null` status instead of `0`. `ServerErrorCode`, `DataErrorCode` and `HintErrorCode` derive from the table, so no second list of codes exists. `WireError` is a union that carries `data` only for `forbidden` and `bad_input`, and an optional `hint` only for `too_large` and `invalid_type`.
- **Restrictions.** `normalizeRestrictions` fails on a route `maxSize` beside an accept record, on a pattern listed twice after case normalization, on an empty accept, and on a `maxFiles` below 1. `parseSize` rejects any size that is not a whole number of bytes, such as `"1.1MiB"`.
- **Optional input.** `AuthorizeRequest.input` and `TokenPayload.input` are `input?: Json | undefined`. They are absent when the route takes no input or the client sends none, so a Standard Schema that accepts `undefined` sees `undefined`, not `null`.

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
