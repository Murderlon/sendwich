# Synthesis brief: puppy `#protocol` and server core

You are writing the synthesized design from an architect arena (Phase B, arena Phase E "Graft"). Read first:

1. `/home/merlijn/.claude/plugins/cache/pstack-claude/pstack/0.9.84/skills/architect/SKILL.md` and its `references/rationale-template.md` and `references/design-red-flags.md`.
2. `/tmp/arena-puppy-core/grounding.md` and the research it lists (`/home/merlijn/Code/puppy/research/03-api/00` to `03`, `AGENTS.md`).
3. The cross-judge verdict `/tmp/arena-puppy-core/judge-astra.md` in full.
4. The base, candidate A, end to end: `/tmp/arena-puppy-core/candidate-codex/` (RATIONALE, DEVIATIONS, CONCURRENCY, FIRST-SLICE, src/, test/).
5. The graft sources named below in candidates B (`candidate-opus`) and C (`candidate-fable`).

## Output

Write into `/home/merlijn/Code/puppy/research/06-architecture/`. That folder is ignored by oxlint, oxfmt and the root tsconfig, so sketch `.ts` files there do not affect `pnpm check`. Write nothing else in the repo.

- `README.md`: the rationale, shaped per the rationale template. Fill "Synthesis decision" (base A and why, the judge's scores 24/14/11, each graft with its source file, what was rejected and why). Leave "Implementation reconciliation" as an empty section with one line saying PR owners record accepted deviations here.
- `DEVIATIONS.md`: every change from `research/03-api/`, each marked **needs owner sign-off** or **fills a gap**. Include the decisions D1 to D5 below.
- `CONCURRENCY.md`: A's argument, updated for the grafts and D1, plus the adversarial schedules the model test must include (listed below).
- `FIRST-SLICE.md`: A's ordered units, updated for the grafts.
- `sketch/src/protocol/*.ts`, `sketch/src/server/*.ts`, `sketch/test/*.ts`: A's sketch with the grafts folded in by hand so it reads as one design, not pasted parts. `throw new Error("not implemented")` bodies and `// TODO` pseudocode are fine here.

## Grafts and decisions to apply

1. **Base A unchanged** in its receipt representation: immutable pending manifest, create-only stored and complete witnesses, first-writer completion wins, full-grant binding, signed transport binding, reinspection of owned pending bytes.
2. **Fresh ref and URL on every response.** A's complete witness embeds the whole response, including the ref, so a replay after the ref TTL returns an expired ref. Store only the result and verified byte facts in the witness. Sign a fresh ref and resolve the URL at response time, as B's `describe` does (`candidate-opus/src/server/receipts.ts`).
3. **MIME registry from B.** `candidate-opus/src/protocol/mime.ts`: known types as alternatives of conjunctions (WebP needs RIFF and WEBP, GIF accepts either header), sniff window derived from the table. Fold into A's protocol restriction ownership. Accept patterns must resolve against the table, else `p.route` throws at startup naming the fix (see D4). Do not copy B's text heuristic as finished policy. Leave SVG and text types as an open question.
4. **Independent body verdict from B.** `candidate-opus/src/server/bytes.ts`: the guard records its own too_large or short-body verdict, so a storage that wraps the stream error still yields the right code. Fold into A's `CheckedBody` in `content.ts`.
5. **Action union from C.** `candidate-fable/src/server/handle.ts`: classify the request into a small `Action` union, then one switch dispatches. Put it in A's `http.ts`. Keep A's stricter method and query validation, the required matching Origin, and signed transport checks.
6. **`written | exists` storage outcome from C.** `candidate-fable/src/server/storage.ts` `wrapStorage`: the internal Effect bridge turns `AlreadyExists` into an outcome value. Keep A's public Promise Storage contract and result parsing.
7. **Schema adapter name.** Effect v4 exports `Schema.toStandardSchemaV1` (B found this at `packages/effect/src/Schema.ts`). Use the right name everywhere.

Decisions (record each in DEVIATIONS.md):

- **D1. No delete on direct-upload mismatch.** The judge showed that every candidate's unconditional `delete(key)` after a failed inspection can delete a later valid upload or a foreign object. Deleting gives no security either, because an attacker who uploads bad bytes to a presigned URL never calls `complete`. Replace it with a terminal create-only `rejected` witness. A rejected grant never completes, never mints a ref, and is never served. Its key stays burned. The bytes stay until a post-MVP sweeper. Document the real mitigation: presign binds `Content-Type`, served files get `nosniff`, and public buckets should take direct uploads under a non-public prefix. Needs owner sign-off, since `research/03-api/00-overview.md` says "Mismatch → object deleted".
- **D2. Serve mount comes from the storage, not a `basePath` option.** `fsStorage({ publicUrl: "/files" })` already says where files are mounted. A separate `basePath` on `serve` would be a hand-synced copy of that path. Use C's idea (`candidate-fable` `Storage.mount`): `defineStorage` gets an optional mount path, `fsStorage` derives it from `publicUrl`, and `serve(request, { context, authorize })` keeps the research call shape. Every route in the `authorize` map must use a storage with a mount, else startup throws. Needs owner sign-off (addition to `defineStorage`).
- **D3. SDK `files.<route>.put` keeps the research call shape.** No claims, no receipt, no ref, not servable. It runs the route's key rules, exact size and sniff. Mark as a product question for the owner.
- **D4. Accepted types must be in the registry.** Unknown exact types throw at startup, because the server cannot sniff or derive an extension for them. Needs owner sign-off.
- **D5. Storage contract gains read-after-write consistency.** Successful creates and `AlreadyExists` outcomes must be visible to every later read from any worker. S3, R2 and GCS give this today. The storage conformance kit tests it. Fills a gap.

Model-test schedules CONCURRENCY.md must list: late stored write after complete; two concurrent hooks returning different JSON (both responses must carry the winner); crash between any two writes; foreign object at the key; token expiry mid-retry; delete then key reuse; a direct-upload token presented to the handler PUT; the judge's cleanup schedule, now ending in `rejected` with the later valid bytes refused rather than deleted.

## Verification

Typecheck the synthesized sketch with the repo's real diagnostics. Copy `sketch/` to `/tmp/arena-puppy-core/synthesis-check/`, reuse the install in `/tmp/arena-puppy-core/candidate-opus/` (it has `effect@4.0.0`, `typescript@7.0.2` patched by `@effect/tsgo@0.55.0`, and a tsconfig that extends the repo's Effect diagnostics), and run `tsc --noEmit`. Use plain `fast-check` arbitraries in test sketches rather than `effect/Arbitrary`, which trips `unstableApiUsage`. If fast-check is not installed there, keep the model test as typed pseudocode and say so. Plant two type bugs (claims with a `Date`, a route without `authorize`) and confirm each fails. Record the commands and results in `README.md` under a short verification note.

Do not start subagents. Return a ten-line summary: what changed from A, the verification result, and anything you could not apply.
