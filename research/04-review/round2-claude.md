# Claude round 2

Verdict: BLOCK

All eight round 1 items landed, and so did most of Codex's. The three blockers below are all defects the revision introduced: a private-file leak in `serve`, a key/sniff ordering contradiction between 00 and 01, and an ARIA violation in the new dropzone contract. Each fix is small.

## Round 1 items
| # | addressed? | note |
|---|---|---|
| 1 Stored XSS | yes | Raster-only `image/*`, sniffed type/ext, `nosniff` + sandbox CSP + attachment disposition, serve mount instead of `public/`. The ext timing is now contradictory (blocker 2) |
| 2 Route security defaults | yes | `authorize` required, `p.public`, server-minted id, key sanitization, ticket example fixed. VERIFIED (tsc 5.4.5 model): a route without `.authorize` is rejected by `router()` |
| 3 SSR config | yes | Per-uploader `config`, eager cached GET, no `window`, `RouteConfig<UploadRouter>` in 05/06/07 |
| 4 Messages, `formatError`, rejections, naming | yes | Structured `Rejection`, dismiss/clear, `formatError` → `data`, `PuppyError` vs `UploadError`. `upload()`'s return is now ambiguous (note 1) |
| 5 Form refs, `required` | yes | `refs[]`, repeated hidden inputs, `verify`/`verifyAll` on `FormData` types, `required` through a focusable input, React 19 action flow with `reset()` |
| 6 Files API storage selection | yes | `uploadRouter.files.<route>.*`, storage `id` bound into tokens and refs. `serve` doesn't follow the same route scoping (blocker 1) |
| 7 Adapter examples | yes | Astro `prerender`, `BODY_SIZE_LIMIT` + `hint`, Fastify `register` + parser, `toNextFileHandler` in `puppy/next`, fetch-native `serve` |
| 8 Dropzone contract | partly | One contract, `data-state`, Svelte `fileInput` with no injected DOM. But `role="button"` wrapping the examples' inner buttons is an a11y regression (blocker 3) |

Codex round 1: I accept the coordinator's dispositions for all ten items. Retries/receipts, explicit auth with same-origin POST, JSON boundary with InferInput/InferOutput, private delivery, `onBeforeUpload`, and `sourceAccept` with validation after transform all read correctly. Declining the Vue refs return is fine, since both shapes work.

## Tie-breaks
- staged route inference: **accept**. VERIFIED with a tsc 5.4.5 model of `.route().authorize()` plus the later stages: `claims` is inferred into `.onUploaded` written before `.key`, a missing `authorize` is a type error at `router()`, and a `Date` in claims is rejected. This beats my single-object proposal.
- SSR config per uploader: **accept**.

## Blockers (max 3, only if BLOCK)

1. **02 + 03: `serve` is scoped to storage, not to the route, so a public mount leaks private files.** In 01, `avatar` and `attachments` share the default `fsStorage("./uploads")`. 02 mounts `toNextFileHandler(uploadRouter, { route: "avatar", authorize: p.public })` at `app/files/[...key]`, and that handler serves any key in that storage, including ticket attachments stored at `${file.id}${file.ext}`. `url` also comes from the storage's `publicUrl`, so one storage gets one mount, and that mount has to answer for every route on it. `canReadAttachment(ctx.user, key)` also forces a DB lookup just to learn the owner, even though the claims already hold it. Fix: one mount per storage, with the route resolved from the stored receipt and authorization given per route with typed claims:
   ```ts
   uploadRouter.serve(request, {          // also toNextFileHandler / toNodeFileHandler
     context,
     authorize: {
       avatar: publicAccess,                                              // export from puppy/server; `p` isn't exported from server/uploads.ts
       attachments: ({ ctx, claims }) => claims.userId === ctx.user?.id,  // claims typed per route
     },
   })                                     // key → receipt.route. A route not listed, or a key with no receipt → 404
   ```
   Receipts need a home for custom storages too. 03's `defineStorage` has no receipt methods, but 00 says "fs and memory adapters own it". Have core write receipts through the same storage, create-only, at a reserved prefix: `.puppy/receipts/${id}.json`. Reject `key()` output under `.puppy/`. Then custom storages need nothing extra.

2. **00 vs 01: the key can't be both signed at POST and derived from sniffed bytes.** 00:32 says the token binds "key … sniffed type family" at POST, before any byte exists. 00:29 runs `key()` after the bytes stream. 01:72-73 gives `key()` a sniffed `file.type`/`file.ext`. Bytes can't stream into storage before the key exists. A presigned PUT (the stated future) needs the key at POST and never lets the server see the bytes first. Fix: resolve the type at POST and verify it at PUT:
   ```ts
   // POST: declared type must match accept → canonical ext from that type (never from file.name) → key() → token binds key + type + size
   // PUT:  sniff the first chunk; sniffed !== token.type → reject "invalid_type" before put()
   // presign (later): same POST; on ?action=complete, head + range-sniff, delete on mismatch
   key({ claims, input, file })   // file: { id, name, size, type /* accepted declared type */, ext /* from type */, meta }
   onUploaded({ ..., file })      // file.type = verified type
   ```
   That drops `file.declaredType`, since the type is declared and then verified, and the two can't differ by the time hooks run.

3. **04-07: `role="button"` on a root that contains buttons breaks a11y.** WAI-ARIA 1.2 `button` has "Children Presentational: True" (VERIFIED, spec), so the Retry button in 05 avatar, the hidden ref inputs, and Vue's inner "browse" `<button>` lose their semantics for screen readers, and axe flags `nested-interactive`. A focusable file input next to a `tabIndex=0` root also means two tab stops for one control. Fix: make `role`/`tabIndex` depend on the click mode, and keep the input out of the tab order:
   ```ts
   rootProps (default)        → role="button", tabIndex=0, Enter/Space opens   // only for roots with no interactive children
   rootProps ({ noClick: true }) → drop target only, no role/tabIndex; render your own <button onClick={open}>
   inputProps                 → tabIndex=-1, visually hidden   // still focusable, so the required-validation bubble works
   ```
   Then move 05 avatar's Retry button and refs out of the root, and give 06 `useDropzone(uploader, { paste: true, noClick: true })`.

## Notes (non-blocking, max 5)
- **00/04/05: `upload()`'s batch error has no slot.** 00 says batch errors "go into `failed` and `error`", but one-shot `upload()` shows only `{ completed, failed }`. 05's attachments action then saves `completed` regardless and calls `reset()`, so an authorize failure saves `[]` and wipes both the error and the failed rows. Return `{ completed, failed, error }`, and have the example bail out with `if (error || failed.length) return` before saving and resetting.
- **01: the JSON constraint rejects JSON-safe interfaces.** VERIFIED with tsc 5.4.5: `onUploaded(() => row)` where `interface Row { id: string }` fails with "Index signature for type 'string' is missing", while the same shape as a `type` alias passes. Check results and claims with a mapped `JsonSafe<T>` instead of an index-signature `Json` union, or document the gotcha.
- **03: `storage` inside `.route({...})` contradicts the "static, serializable config, exactly what `routeConfig()` sends" claim (01:85).** Either say `routeConfig` strips it, or move it to its own stage. Also give `fsStorage` a documented default `id`, for example derived from `directory`, since the id is bound into refs.
- **05: `<SubmitButton>` "disabled … via useFormStatus" can't work.** `useFormStatus` reports form submission, not uploader state. Pass `avatar.status` down, or show `<button disabled={avatar.status === "busy"}>` inside `AvatarField`. Also state that `inputProps` carries no `name`, so the raw File is never posted next to the ref.
- **01/02/08 small fixes.** The 01 upsert omits `update: {}`, which Prisma-style APIs require (Codex's snippet had it). For h3, show both `toWebRequest(event)` (v1) and `event.req` (v2). In 08, "keep original when larger" should apply only when no dimension resize was needed, otherwise a `maxWidth` bound can be silently ignored. Served inline PDFs under `CSP: sandbox` may not render in Chrome's viewer (UNVERIFIED). Test that before PDF goes on the inline allowlist.
