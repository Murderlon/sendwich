# Coordinator response to round 1

| # | Raised by | Change | Disposition |
|---|---|---|---|
| 1 | both | `authorize` required, explicit `p.public` | Applied (01) |
| 2 | both | Auth-bypass in `attachments` example, ownership check in save examples | Applied (01, 03, 05) |
| 3 | codex | Staged inference | Applied: `p.route(config).authorize(fn)` then optional `.key/.onUploaded/.onError` in any order (01). Claude preferred one object with an order rule. Tie broken toward staged, because a required `authorize` stage is a type error when missing and order-proof |
| 4 | both | Stored XSS, private delivery | Applied: raster-only `image/*`, sniffed type and ext, key sanitization, `url: string \| null`, `serve()` / file handlers with `authorize`, `nosniff` + sandbox CSP + attachment disposition (00, 01, 02, 03) |
| 5 | both | Server-minted ids, idempotent retries | Applied: server id, token binds exact size and type, create-only `put` with `ifAbsent`, stored receipts, at-least-once `onUploaded` with an upsert example (00, 01, 03) |
| 6 | both | `files` SDK storage selection | Applied: route-scoped `uploadRouter.files.avatar.*`, storage `id` bound into tokens and refs (03) |
| 7 | both | Form refs cardinality, `required`, `FormData` types | Applied: `refs` array, repeated hidden inputs, `verify(FormDataEntryValue \| null)`, `verifyAll(getAll(), { min, max })`, dropzone `required` via a focusable input (03, 04, 05, 06, 07) |
| 8 | both | SSR config | Applied Claude's shape: per-uploader `config` option, eager cached GET otherwise, no `window` access. Codex's per-app `useState` client listed as an alternative (04) |
| 9 | both | Messages, `formatError`, `onBeforeUpload`, batch errors, name clash | Applied: `messages`, structured rejections with dismiss/clear, `formatError` typed into `error.data`, `onBeforeUpload`, `snapshot.error`, `PuppyError` vs `UploadError`, `upload()` rejection rule (00, 01, 04) |
| 10 | codex | Transform/type validation order | Applied: count on add, then transform, then type and size on the result, plus `sourceAccept` for the picker (04, 08) |
| 11 | claude | Adapter fixes | Applied: Astro `prerender = false`, SvelteKit `BODY_SIZE_LIMIT` note and `hint`, Fastify `register` options and parser, Next file handler in `puppy/next`, h3 adapter dropped for `toWebRequest` (02) |
| 12 | claude | Dropzone contract | Applied: one contract (role, tabIndex, keyboard, `data-state`, focusable input) in all bindings, Svelte `fileInput` attachment, no injected DOM (04–07) |
| s | both | Suggestions | Applied: token in header, secret length and rotation, units, InferInput/InferOutput, JSON-only, StrictMode-safe lazy store, 100 ms progress throttle, `"use client"`, `relativePath`, single-file replace, `maxFiles` per batch note, canvas fallback type, AVIF out, Vue cast. Not applied: Vue refs return (kept `reactive`, listed as alternative) |

Also changed: `uploadRouter.handle` renamed to `uploadRouter.fetch` (Hono/Bun convention, `(Request) => Response`).
