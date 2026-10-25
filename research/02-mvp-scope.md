# MVP scope (confirmed 2026-10-25)

Decisions: your handler is the control plane. Bytes go wherever the storage says: through the handler for fs/memory, or straight to a bucket or upload server when the storage implements `presign` (in the MVP interface, no AWS adapter shipped). Processing covers previews plus resize/compress. UI is **headless only**: no prebuilt components in the MVP.

## What common webapps need

| App type | Typical upload | Needs |
|---|---|---|
| SaaS profile / settings | Avatar, logo | 1 image, size limit, preview, resize/compress, auth |
| Forms (KYC, job apply, support) | PDFs, scans | Type limits, multiple files, required, works inside a `<form>`, typed server result |
| CMS / media library | Many images, docs | Drag & drop, folders, file list with progress, retry, remove, per-file alt text |
| Chat / social / comments | Attachments | Paste, multiple, quick previews, cancel |
| E-commerce admin | Product images | Multiple images, previews, compression |
| Video / large media | GBs | Resumable, chunked. **Out of MVP** (tus) |
| B2B import | Drive / Dropbox / URL | OAuth server. **Out of MVP** |

## Byte path without a paid ingest

uploadthing needs its ingest server as the rendezvous between browser and callback. puppy replaces it with a small, storage-agnostic protocol on the developer's own handler:

```
1. POST /api/puppy?route=avatar      → input + middleware + limits → signed upload tokens (metadata lives in the token, no DB)
2. PUT  <target from step 1>         → bytes into the Storage adapter, size enforced while streaming
3. onUploadComplete runs, its return value goes back to the client in the PUT response → typed serverData
```

Both targets are in the MVP. For fs/memory storage, the step 2 target is the puppy handler itself. For a storage with `presign` (S3, R2, GCS, MinIO, your own upload server, wired with your own SDK), step 2 goes straight there and the client then calls a `complete` action. Only JSON reaches the handler, so serverless body limits don't apply.

## Proposed MVP (✅ in, ⏭ later)

**Server**
- ✅ File router: per-route type/size/count limits, `input` via Standard Schema (zod, valibot, arktype, Effect Schema), auth middleware, typed `onUploadComplete` → `serverData`, `onUploadError`, error formatter
- ✅ Storage interface + filesystem adapter + memory adapter (tests). `put`, `get`, `delete`, `url`, `head`, optional `presign` for direct uploads
- ✅ Server-side enforcement: byte limits while streaming, declared vs actual size, magic-byte type check
- ✅ One fetch-style handler + adapters: Next.js (App + Pages), Express, Fastify, Hono, h3/Nuxt, SvelteKit, React Router/Remix, Astro, TanStack Start, SolidStart
- ✅ Server SDK for the same storage: `files.delete`, `files.url`, server-side `upload`
- ⏭ Shipped S3/R2/GCS adapters (you can write one with `presign` today), multipart for huge files, tus, Companion-style remote sources, URL import

**Client core (vanilla, framework-free)**
- ✅ Typed client from `typeof router`
- ✅ Explicit per-file state machine: `idle → queued → uploading → complete | failed | canceled`, plus batch status
- ✅ Progress (bytes, %, speed, ETA), concurrency limit, retry with backoff, cancel per file and all
- ✅ Client restrictions derived from the server route config (no duplication)
- ✅ Hooks: transform or reject on add, before upload. Auto or manual start
- ✅ Per-request `input` and per-file metadata (alt text, captions)
- ⏭ Pause/resume (only meaningful with resumable transports), crash recovery

**Sources and processing**
- ✅ File input, drag & drop (incl. folders), paste
- ✅ Image previews/thumbnails
- ✅ Client-side image resize/compress (avatars, product images)
- ⏭ Crop editor, webcam, audio, screen capture

**UI**
- ✅ Headless hooks / prop getters per framework (dropzone, file input, paste, file list state), with `data-state` attributes for styling
- ✅ Human-readable messages for restriction errors, overridable (full locale packs later)
- ⏭ Prebuilt `UploadButton`, `Dropzone`, `FileList`, default stylesheet, Dashboard / modal, locale packs

**Frameworks**
- ✅ Vanilla JS, React, Vue, Svelte 5
- ⏭ Solid, Angular, React Native / Expo
