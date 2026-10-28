# puppy: MVP API

Full detail in `03-api/`. Review trail in `04-review/`.

## 1. One file's lifecycle (the core data shape)

```ts
type UploadFile<Result, Meta> =
  | { status: "idle" | "preparing" | "queued"; ...Base }
  | { status: "canceled";  ...Base }
  | { status: "uploading"; ...Base; progress: { loaded; total; percent; bytesPerSecond; eta } }
  | { status: "complete";  ...Base; key: string; url: string | null; ref: FileRef; result: Result }
  | { status: "failed";    ...Base; error: UploadError; attempts: number }

uploader.getSnapshot() // { config, accept, files, rejections, error, status: "idle"|"busy"|"complete", progress, refs }
```

- ✅ Illegal states don't compile. `result` exists only on `complete`.
- ✅ Rejections are structured (`reason: "size", maxSize`), so they're translatable without parsing strings.
- ❌ No `paused` state. It only makes sense with resumable transports.
- 🔀 uppy-style flags (`isPaused`, `error?`). Rejected because illegal combinations compile.

## 2. Server route

```ts
declare module "puppy/server" {
  interface Register { errorData: { message: string; field: string | null } }   // typed `data` on client errors
}

const p = createPuppy<{ user: User | null }>({
  formatError: ({ error }) => ({ message: error.message, field: error.field ?? null }),
  secret: process.env.PUPPY_SECRET,
  storage: fsStorage({ directory: "./uploads", publicUrl: "/files" }),
})

export const uploadRouter = p.router({
  avatar: p.route({
    accept: ["image/*"],
    authorize: ({ context }) => {
      if (!context.user) throw new PuppyError("forbidden")
      return { userId: context.user.id }                    // claims, signed into the token
    },
    key: ({ claims, file }) => `avatars/${claims.userId}/${file.id}${file.ext}`,
    maxFiles: 1,
    maxSize: "4MB",
    onUploaded: async ({ claims, file }) => {
      await db.user.update({ where: { id: claims.userId }, data: { avatarKey: file.key } })
      return { avatarKey: file.key }                        // typed result on the client
    },
    read: "public",                                         // served at /files/<key> by the same handler
  }),

  logo: p.route({ accept: ["image/svg+xml"], authorize: () => ({}), maxFiles: 1 }),   // public upload
})
export type UploadRouter = typeof uploadRouter
```

- ✅ `authorize` is a required field. A missing check is a type error, and a public route says `authorize: () => ({})`.
- ✅ One object per route, with `read` beside `authorize`, so the read rule gets that route's typed `claims`. No stage order to learn.
- ✅ Safe by default: server-minted ids, ext from the accepted type, a first-chunk sniff, raster-only `image/*`, sanitized keys.
- ❌ `claims` infer only into hooks written after `authorize`. Sorted keys put it first, so the lint keeps the order.
- ❌ Error data is one app-wide shape, declared by augmenting `Register`.
- 🔀 The staged builder (`p.route({...}).authorize(...)`). It inferred in any order, but the chain existed only to carry types, and it left the read rule to a separate serve map (`research/decisions.tsv`, phase `public-api`).

## 3. Framework integrations

```ts
// Next.js App Router: app/api/upload/route.ts
export const { GET, POST, PUT } = toNextHandler(uploadRouter, { context: async () => ({ user: (await auth())?.user ?? null }) })

// SvelteKit: +server.ts
export const fallback: RequestHandler = ({ request, locals }) => uploadRouter.fetch(request, { context: () => ({ user: locals.user }) })

// Nuxt: server/api/upload.ts
export default defineEventHandler((e) => uploadRouter.fetch(toWebRequest(e), { context: () => ({ user: e.context.user }) }))

// React Router v7: loader = action
export const loader = ({ request, context }: Route.LoaderArgs) => uploadRouter.fetch(request, { context: () => ({ user: context.user }) })

// Astro: prerender = false; export const ALL: APIRoute = ({ request, locals }) => uploadRouter.fetch(request, …)
// TanStack Start: createFileRoute("/api/upload")({ server: { handlers: { GET: h, POST: h, PUT: h } } })
// SolidStart: export { handle as GET, handle as POST, handle as PUT }
// Express: app.use("/api/upload", toNodeHandler(uploadRouter, { context: (req) => ({ user: req.user }) }))
// Fastify: app.register(puppyFastify, { context, prefix: "/api/upload", router: uploadRouter })
// Hono / Bun / Workers: app.all("/api/upload", (c) => uploadRouter.fetch(c.req.raw, …))
```

- ✅ One web-standard `fetch(request)`. Adapters exist only for Next, Node and Fastify.
- ✅ `context` comes from each framework's own auth (`locals`, `req.user`, `auth()`), and it's lazy: it runs only on authorize and on a file read that a `read` function guards.
- ✅ One URL with query dispatch, so no catch-all routes are needed. The same integration stays when bytes later go to a bucket.
- ❌ Only with fs/memory storage do bytes pass through the handler and hit platform body limits (Vercel about 4.5 MB, SvelteKit adapter-node 512 KB). With a `presign` storage the handler sees only JSON.
- ❌ Each framework has its own gotcha (Next `PUT` export, Astro `prerender`), and every docs page has to cover it.
- 🔀 uploadthing-style per-framework builders with native `req` in hooks. That locks the router to one framework.

## 4. Storage, files SDK, form refs

```ts
const myStorage = {
  id: "r2-main",
  put: (key, body, { size, type, signal, ifAbsent, uploadId }) => …,   // create-only, atomic. Resolves "written" or "exists"
  get: (key, { range } = {}) => …, head: (key) => ({ size, type, uploadId }), delete: (key) => …,
  url: (key, { expiresIn } = {}) => … /* or null when private */,
} satisfies Storage
// after the MVP, presign: browser PUTs straight to S3/R2/GCS/your upload server, then POSTs ?action=complete → onUploaded

await uploadRouter.files.avatar.delete(key)                                   // route-scoped SDK

// server action: trust refs, never raw keys
const avatar = await uploadRouter.files.avatar.verify(form.get("avatar"))     // claims typed
const docs = await uploadRouter.files.attachments.verifyAll(form.getAll("attachments"), { min: 1, max: 10 })

// serving (only without a CDN): the route's read rule, the same handler mounted at the storage's publicUrl
app.use("/files", toNodeHandler(uploadRouter, { context: (req) => ({ user: req.user }) }))
```

- ✅ Five methods, Promise and `ReadableStream`. Any backend fits. Add `presign` and bytes skip your server entirely (an R2/S3 version is about 10 lines with the AWS SDK).
- ✅ Signed refs close the "form posts someone else's key/URL" hole that uploadthing leaves open.
- ✅ Retries are safe: receipts under `.puppy/`, `onUploaded` at-least-once with a stable `file.id`.
- ❌ Custom storages must get create-only writes and atomic publish right. Direct uploads also need bucket CORS.
- ❌ Orphans (uploaded, never submitted) need a sweeper later.
- 🔀 unstorage/flydrive drivers. These have no streaming size enforcement or create-only writes.

## 5. Vanilla client

```ts
export const upload = createClient<UploadRouter>({ url: "/api/upload", messages: { size: ({ file, maxSize }) => … } })

const { completed, failed, error } = await upload.attachments.upload(files, { input: { ticketId } })   // one-shot

const uploader = upload.attachments.uploader({                                                          // stateful
  input: () => ({ ticketId }), config: ssrConfig?.attachments, concurrency: 3, retry: { attempts: 3 },
  preview: true, transform: resizeImage({ maxWidth: 2048, format: "webp" }),
})
dropzone(el, uploader); fileInput(inputEl, uploader); paste(document, uploader)
uploader.subscribe(render)
```

- ✅ One typed client for every framework. `upload.avatar` gives go-to-definition into the server route.
- ✅ Limits are declared once on the server. Type and size are checked after `transform`, so a resized 12 MB photo passes a 4 MB limit.
- ✅ SSR-safe: config is passed in per uploader, otherwise fetched once.
- ❌ The proxy client reserves route names (`then`, `$…`).
- ❌ `meta` is validated only on the server.
- 🔀 String route names (`upload("avatar", files)`). No proxy, and no go-to-definition.

## 6. React

```tsx
const avatar = useUploader(upload.avatar, { config, autoUpload: true, preview: true, transform: resizeImage({ maxWidth: 512 }) })
const dz = useDropzone(avatar, { paste: true, required: true })

<div {...dz.rootProps}><input {...dz.inputProps} />{file?.preview && <img src={file.preview} />}</div>
{avatar.refs.map((ref) => <input key={ref} type="hidden" name="avatar" value={ref} />)}
<button disabled={avatar.status === "busy"}>Save</button>
```

- ✅ No `generateReactHelpers`. Hooks take the shared route handle.
- ✅ `useSyncExternalStore`, StrictMode-safe. Prop getters include ARIA role, keyboard handling and `data-state`.
- ❌ The uploader dies with the component, unless you hoist it.
- ❌ Headless means you write the list markup yourself.
- 🔀 A `PuppyProvider` global store, so uploads survive navigation.

## 7. Vue

```vue
<script setup lang="ts">
const uploader = useUploader(upload.attachments, { input: () => ({ ticketId: props.ticketId }), preview: true })
const { rootProps, inputProps, open } = useDropzone(uploader, { noClick: true })
</script>
<template>
  <div v-bind="rootProps"><input v-bind="inputProps" /> Drop or <button @click="open">browse</button></div>
  <li v-for="f in uploader.files" :key="f.id" :data-state="f.status">{{ f.name }}</li>
</template>
```

- ✅ The same names as React, with a `MaybeRefOrGetter` input and a `reactive` return (no `.value` in templates).
- ❌ Destructuring the reactive return loses reactivity (puppy warns about this in dev mode).
- 🔀 Return refs instead. That's destructurable, but needs `.value` in script.

## 8. Svelte 5

```svelte
<script lang="ts">
  const uploader = createUploader(upload.attachments, { input: () => ({ ticketId }), preview: true })
</script>
<div {@attach dropzone(uploader, { paste: true })}>
  <input {@attach fileInput(uploader)} /> Drop files or press Enter
</div>
{#each uploader.files as f (f.id)}<li data-state={f.status}>{f.name}</li>{/each}
```

- ✅ `{@attach}` is the Svelte 5 idiom: no prop spreads, automatic cleanup, no injected DOM.
- ✅ `$state`-backed getters, so there are no stores and no `$` prefix.
- ❌ Needs Svelte 5.29 or later for attachments.
- 🔀 The `use:dropzone` action works on older Svelte, but feels legacy.

## 9. Image transforms

```ts
transform: [
  resizeImage({ maxWidth: 2048, quality: 0.85, format: "webp", unsupportedFormat: "keep" }),
  async (file) => new File([await stripExif(file)], file.name, { type: file.type }),
]
preview: { size: 320 }   // EXIF-rotated thumbnail made in a worker
```

- ✅ A plain function slot. Resize, compress, strip EXIF and convert HEIC all fit, with no plugin classes.
- ✅ The real output type is reported (canvas silently falls back to PNG).
- ❌ Re-encoding drops EXIF, and 40 MP photos are slow on low-end phones.
- 🔀 Server-side `sharp` in `onUploaded`. Exact, but costs bandwidth and server CPU.
