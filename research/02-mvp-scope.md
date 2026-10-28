# MVP scope (confirmed 2026-10-25)

Decisions: your handler is the control plane. In the MVP, bytes go through the handler into the storage, like Uppy's XHR uploader. Direct-to-bucket uploads come after the MVP, and the protocol keeps room for them. Processing covers previews plus resize/compress. UI is **headless only**: no prebuilt components in the MVP.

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
1. POST /api/upload?route=avatar      → input + authorize + limits → signed upload tokens (claims live in the token, no DB)
2. PUT  <target from step 1>         → bytes into the Storage adapter, size enforced while streaming
3. onUploaded runs, its return value goes back to the client in the PUT response → typed result
```

In the MVP, the step 2 target is always the puppy handler itself. Each target carries a `kind`, so later uploaders add kinds without reshaping the protocol. The first planned one is direct-to-bucket: a storage with `presign` (S3, R2, GCS, MinIO, your own upload server) sends step 2 straight there, and the client then calls a `complete` action, so only JSON reaches the handler and serverless body limits don't apply.

## Proposed MVP (✅ in, ⏭ later)

**Server**
- ✅ File router: per-route type/size/count limits, `input` and `meta` via Standard Schema (zod, valibot, arktype, Effect Schema), a required `authorize` hook returning signed claims, `key`, typed `onUploaded` → `result`, `onError`, a per-route `read` rule for serving stored files, `formatError`
- ✅ Storage interface + filesystem adapter + memory adapter (tests). `put`, `get`, `delete`, `url`, `head`
- ✅ Server-side enforcement: byte limits while streaming, declared vs actual size, magic-byte type check
- ✅ One fetch-style `router.fetch`, which answers uploads and file reads, plus three adapters: `puppy/next` (App Router), `puppy/node` (Next Pages, Express, node:http), `puppy/fastify`. Every other framework (SvelteKit, Nuxt/h3, React Router/Remix, Astro, TanStack Start, SolidStart, Hono, Bun, Deno, Workers) calls `router.fetch` directly, documented as recipes in `03-api/02-server-adapters.md`
- ✅ Server SDK for the same storage: `files.delete`, `files.url`, server-side `upload`
- ⏭ Direct-to-bucket uploads (`presign` plus `complete`), shipped S3/R2/GCS adapters, multipart for huge files, tus, Companion-style remote sources, URL import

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
