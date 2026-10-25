# Claude round 1

## Verdict per file
| file | verdict | one-line reason |
|---|---|---|
| 00-overview.md | CHANGE | `Rejection` is a bare string message with no lifecycle, and the server class and client type are both named `UploadError` |
| 01-server-router.md | CHANGE | Public-by-default routes, client-controlled `file.id`/`ext` feeding `key()`, and an `authorize` example that fails `tsc` and has an auth bypass |
| 02-server-adapters.md | CHANGE | File serving is a stored-XSS path. The Astro, SvelteKit (adapter-node) and Fastify examples fail as written |
| 03-storage-and-files.md | CHANGE | `uploadRouter.files` doesn't say which storage it uses once per-route storage exists. `verify` doesn't fit `FormData` |
| 04-client-vanilla.md | CHANGE | `window.__PUPPY_CONFIG__` at module scope throws during SSR. Overridable messages from the confirmed scope are missing |
| 05-react.md | CHANGE | Comma-joined `refInputProps` with no `required` support. `rootProps` leaves `data-*` and a11y to the caller |
| 06-vue.md | CHANGE | Only through cross-cutting items 3 and 8. The Vue idioms themselves are right |
| 07-svelte.md | CHANGE | The dropzone injects a hidden `<input>`. Hydration points at a module singleton that a `load` result can't reach |
| 08-image-processing.md | APPROVE | Good shape. One non-blocking issue: the encoder's fallback type |

## Required changes (blocking, max 10, ranked)

1. **02 + 01 + 03: serving uploads from the app origin is a stored-XSS hole.** `accept: ["image/*"]` matches `image/svg+xml`. `key()` builds `${file.id}${file.ext}` from the client-declared name, so a `.html` or `.svg` ends up under `/uploads` on the app origin, and `toNextFileHandler`/`toNodeFileHandler` stream it with its stored type. The magic-byte check doesn't help with SVG because SVG is text. Proposal: make the safe behavior the default in core, not in each adapter.
   ```ts
   // core, not configurable off by default
   accept: ["image/*"]            // expands to raster types only; SVG must be listed explicitly: "image/svg+xml"
   file.ext                       // derived from the sniffed type, never from file.name
   file.type                      // sniffed type (stored), declared type kept as file.declaredType
   // file handler always sends:
   X-Content-Type-Options: nosniff
   Content-Security-Policy: default-src 'none'; sandbox
   Content-Disposition: attachment   // for anything outside an inline allowlist (raster images, pdf, video, audio)
   ```
   Also document that `publicPath` is the mount path of the file handler, not a framework static dir. Next.js only serves `public/` files that exist at build time (VERIFIED), so pointing `directory` at `public/uploads` silently 404s in production.

2. **01: security defaults on the route.**
   (a) `authorize` is optional, so a route is public by default. The draft itself lists this as a con. Make it required:
   ```ts
   p.route({ accept: ["image/*"], authorize: p.public, onUploaded })   // explicit, greppable
   ```
   With `authorize` required, `claims` is also always inferred and never defaults to `unknown`.
   (b) `file.id` must be minted by the server in the POST response and signed into the token, never accepted from the client. Core must reject a `key()` result that contains `..`, a leading `/`, `\`, NUL or control characters, before `storage.put` runs and for every storage, not only fs.
   (c) The `attachments` example teaches an auth bypass. If `ticket` is missing and `ctx.user` is null, `undefined !== undefined` is false and authorize passes. VERIFIED with tsc 5 strict: the snippet also fails to compile (`'ticket' is possibly 'undefined'`, `'ctx.user' is possibly 'null'`). Rewrite it:
   ```ts
   authorize: async ({ ctx, input }) => {
     if (!ctx.user) throw new PuppyError("forbidden")
     const ticket = await db.ticket.find(input.ticketId)
     if (!ticket || ticket.ownerId !== ctx.user.id) throw new PuppyError("forbidden")
     return { ticketId: ticket.id, userId: ctx.user.id }
   },
   ```
   Inference claim: the draft's order (authorize → key → onUploaded) infers `claims` as `{ userId: string }`. Putting `onUploaded` first gives `unknown`. VERIFIED with tsc. Keep the object literal, and document the order rule plus a lint-like type error: when claims resolve to `unknown`, give `onUploaded`'s `claims` the type `never` so the mistake is loud.

3. **04 + 07 + 02: SSR config hydration doesn't work as written.** `config: window.__PUPPY_CONFIG__` sits in a module that SSR evaluates, so it throws `ReferenceError: window is not defined` in Next, SvelteKit, Nuxt and every other SSR target. The client is also a module-scope singleton, so data from a SvelteKit `load` or Next RSC props has no path into `createClient({ config })`. Proposal: per-uploader config, plus an eager fetch as the fallback.
   ```ts
   export const upload = createClient<UploadRouter>({ url: "/api/upload" })   // no config here

   // any binding, value from a loader / RSC prop / +layout.server.ts
   useUploader(upload.avatar, { config: data.uploadConfig.avatar })
   // without `config`: the GET starts when the uploader is created (not on first add()).
   // add() awaits it, and inputProps.accept is filled when it lands. The GET sends ETag/Cache-Control.
   ```
   `routeConfig(uploadRouter)` stays as written. Type it as `RouteConfig<UploadRouter>` so each slice gets a key per route.

4. **00 + 04: overridable restriction messages and the error formatter are confirmed scope but have no API.** `Rejection` carries only `message: string`, so a UI can't say "max 4 MB" in German without parsing strings. Rejections also pile up forever, with no clear/dismiss and no rule for when they reset. Proposal:
   ```ts
   type Rejection =
     | { id: string; file: File; reason: "type";  accept: string[];  message: string }
     | { id: string; file: File; reason: "size";  maxSize: number; size: number; message: string }
     | { id: string; file: File; reason: "count"; maxFiles: number; message: string }

   createClient<UploadRouter>({
     messages: { size: ({ file, maxSize }) => `${file.name} is over ${formatBytes(maxSize)}` },   // partial override
   })
   uploader.dismissRejection(id); uploader.clearRejections()   // also: each add() replaces the previous rejections

   // server: typed error data on the client
   createPuppy<Context>({ storage, secret, formatError: ({ error }) => ({ message: error.message, field: error.field }) })
   //   client: file.error.data is typed from formatError's return
   ```
   Rename the server class to `PuppyError` so it no longer collides with the client `UploadError` union.

5. **03 + 05: the form/refs flow breaks for multiple files and `required`.** `refInputProps(name)` comma-joins refs into one hidden input. `files.verify(form.get(...))` takes `FormDataEntryValue | null` (string | File | null), so the "Forms (KYC)" row in the scope (multiple + required) isn't covered. `<input type="hidden">` is exempt from constraint validation (VERIFIED, HTML spec), so `required` can't work through it. Proposal:
   ```tsx
   {uploader.refs.map((ref) => <input key={ref} type="hidden" name="attachments" value={ref} />)}
   const dz = useDropzone(uploader, { required: true })   // sets setCustomValidity("…") on the file input
                                                          // while no file is complete; the input is sr-only, not display:none,
                                                          // or Chrome blocks submit with "invalid form control is not focusable"
   ```
   ```ts
   const docs = await uploadRouter.files.verifyAll(form.getAll("attachments"), { route: "attachments" })
   const avatar = await uploadRouter.files.verify(form.get("avatar"), { route: "avatar" })  // accepts FormDataEntryValue | null
   // throws RefError { code: "missing" | "invalid" | "expired" | "wrong_route" }
   ```
   Also show the React 19 "upload on submit, then save" flow. `<form action={async (fd) => { const { completed } = await uploader.upload(); await save(fd, completed.map((f) => f.ref)) }}>`. Note that a form action resets uncontrolled inputs but not the uploader, so document `uploader.reset()` there.

6. **03: `uploadRouter.files` doesn't say which storage it targets.** Once routes can override `storage`, `files.url("avatars/…")` / `files.delete(key)` can't know which backend owns the key. Proposal: scope the files API by route, and have `verify` return a handle:
   ```ts
   await uploadRouter.files.attachments.delete(key)
   await uploadRouter.files.avatar.put("imports/logo.png", body, { type: "image/png" })   // body: ReadableStream | Blob | Uint8Array | Response
   const avatar = await uploadRouter.files.verify(ref, { route: "avatar" })
   await avatar.delete(); avatar.url
   ```
   The server-side `put` must apply the same key sanitization and type sniffing as item 1.

7. **02: several adapter examples fail as written.**
   - Astro: an endpoint without `export const prerender = false` is prerendered under the default `output: "static"` (Astro 5), so POST and PUT never reach it. VERIFIED: uploadthing's `examples/minimal-astro-react/src/pages/api/uploadthing.ts` needs it, and the Astro docs confirm. Add the line.
   - SvelteKit on `adapter-node`: `BODY_SIZE_LIMIT` defaults to `512K`, so any PUT over 512 KB gets a 413 before puppy runs. VERIFIED (adapter-node docs). The server should detect a 413 that didn't come from puppy and report it as `{ code: "too_large", hint: "BODY_SIZE_LIMIT" }`. The SvelteKit page must say this, and the same goes for Vercel's ~4.5 MB.
   - Fastify: `toFastifyPlugin(router, { prefix })` passes `prefix` to the factory, but Fastify only honors `prefix` in `register`'s options (VERIFIED). Use `app.register(puppyFastify, { router: uploadRouter, prefix: "/api/upload", context })`. The plugin must register a `*` content-type parser in its own encapsulation context so the PUT stream isn't buffered or rejected by `bodyLimit` (1 MiB default, VERIFIED).
   - Next file handler: `toNextFileHandler` has no import and no subpath in the 00 package map. Add it to `puppy/next`. Better still, add a fetch-native `uploadRouter.serve(request, { prefix: "/uploads" })` so SvelteKit, Astro, Hono and the others can serve files too.

8. **05 + 06 + 07: the dropzone contract isn't the same across frameworks.** Vanilla and Svelte set `data-dragging` themselves, but React and Vue make the caller pass `data-dragging={dz.isDragging}`. Svelte injects a hidden `<input>` into the user's element. No binding gives a click-to-open `div` keyboard access. Proposal: one contract that every binding implements identically.
   ```ts
   rootProps   → { role: "button", tabIndex: 0, "aria-disabled", "data-state": "idle" | "dragging" | "disabled",
                   onKeyDown(Enter|Space → open), onClick, onDrag*, onDrop }   // React/Vue spread these, Svelte attaches them
   inputProps  → { type: "file", accept, multiple, hidden-but-focusable style, onChange }
   ```
   ```svelte
   <div {@attach uploader.dropzone({ paste: true })}>
     <input {@attach uploader.fileInput()} />   <!-- explicit, no DOM injection -->
   </div>
   ```
   Use `data-state` as the scope says, rather than ad-hoc `data-dragging`/`data-status` names. Keep `data-status` on file rows only if the docs list it.

## Suggestions (non-blocking, max 8)
- **01 retries are at-least-once:** if a PUT succeeds but the response is lost, the retry with the same token overwrites the bytes and runs `onUploaded` again (two `attachment` rows). Document at-least-once, and pass the server-minted `file.id` so the example can `upsert`. Bind each token to the exact size and type and keep the TTL in minutes.
- **00 wire protocol:** send the token in a header (`x-puppy-token`), not `?token=`, to keep it out of access logs. Make `secret` fail fast at `createPuppy` when it's missing or under 32 bytes, and accept `secret: [current, previous]` for rotation.
- **01 units and schema types:** define `"4MB"` (decimal 4_000_000 vs 4 MiB) and accept a number of bytes too. Client `input`/`meta` should use `StandardSchemaV1.InferInput` and the server should use `InferOutput`. Effect Schema needs `Schema.standardSchemaV1(schema)` to become a Standard Schema (VERIFIED for effect 3.x; v4 UNVERIFIED). Say so instead of listing it as a peer of zod.
- **05 React:** create the store so that StrictMode's dev mount → unmount → mount (VERIFIED, React 18/19) doesn't leave a destroyed store. Create it lazily in `useSyncExternalStore`'s subscribe, or make `destroy` reversible. Throttle snapshot emission for progress in core (around 100 ms or rAF) rather than shipping `useUploaderSelector`. Mark the example files `"use client"`.
- **02 h3:** an adapter may not be needed. h3 v1 has `toWebRequest(event)` and in h3 v2 `event.req` is a `Request` (VERIFIED). Nuxt could then use `uploadRouter.handle` like the other fetch-native frameworks, which leaves one fewer subpath to maintain.
- **08:** `canvas.toBlob` silently falls back to `image/png` for unsupported types (VERIFIED, HTML spec). `resizeImage` must emit the type it actually produced, and skip the transform when the output is bigger than the input. AVIF encoding via canvas is not broadly supported (UNVERIFIED for 2026 Safari/Firefox), so keep it out of the documented `format` union or mark it best-effort.
- **01 `maxFiles` is per batch, not per user:** a client can call the POST repeatedly. Say so next to the option, so nobody uses it as a quota.
- **06 Vue:** `$event.target.value` fails under `vue-tsc` strict templates (`EventTarget | null`). Use `($event.target as HTMLInputElement).value` in the example, or an `@update:caption`-style helper. The reactive-return destructuring footgun deserves a dev-mode warning.

## Things the draft gets right (keep)
- The `UploadFile` discriminated union, with `result`, `progress` and `error` present only in their states and status derived, never stored.
- `p.route({...})` as one object per route rather than uploadthing's builder chain. Left-to-right inference works for the draft's order (VERIFIED with tsc).
- `claims` as the name for signed token data, separate from per-file `meta`, with `authorize` running before any byte moves.
- `ctx` comes from each framework's native auth source (`locals`, `event.context`, `auth()`), and hooks never touch framework types.
- Fetch-native `handle(request)` with query-string dispatch, so there are no catch-all routes. The TanStack Start `createFileRoute(...)({ server: { handlers } })` shape is current (uploadthing's example still uses the older `createServerFileRoute`). SvelteKit `fallback`, Astro `ALL` and Hono `c.req.raw` are correct (VERIFIED).
- Signed `ref` plus `files.verify` for forms closes the "posted someone else's key/URL" hole that uploadthing leaves open.
- One `createClient<UploadRouter>()` shared by every binding, routes as properties for go-to-definition, and limits read from server config.
- Size is checked after `transform`, `transform` is a plain function (chainable), and `puppy/image` is a separate subpath.
- Idiom choices: `useSyncExternalStore` in React, `MaybeRefOrGetter` for Vue `input`, getter options plus `{@attach}` in Svelte 5.29+ (VERIFIED).
- Headless only, with no prebuilt components.
