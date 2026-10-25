# Feature comparison: uppy vs uploadthing

Sources: `research/uppy.md` (uppy 4.17.0, checkout `a460cd797`) and `research/uploadthing.md` (checkout `2656a9a5`).
Legend: ✅ has it, 🟡 partial, ❌ missing, 💰 tied to a paid hosted service.

## Architecture at a glance

| | uppy | uploadthing |
|---|---|---|
| Mental model | Client-side `Uppy` instance plus class plugins | tRPC-style file router on your server plus a typed client |
| Server story | None for plain uploads. Companion (CommonJS Express) for remote sources and S3 signing | One handler, one adapter per framework, built in |
| Where bytes go | Wherever you point the uploader plugin (your endpoint, tus, S3, Transloadit 💰) | UploadThing ingest only 💰 |
| Type safety client↔server | ❌ `Uppy<M, B>` generics with casts, global module augmentation | ✅ inferred from `typeof router` (endpoints, input, serverData, error shape) |
| Upload state | Event soup (~35 events). Status is derived in 3 different places | Simple callbacks. The experimental `client-future` has a typed file-state union |
| Extensibility | Plugin system (acquirer, modifier, uploader, …) | None |
| Bundle | 173 KB gzip full CDN bundle, always pulls Preact (measured by the research agent) | Small. The client uses `effect/Micro` |

## Features

| Area | Feature | uppy | uploadthing |
|---|---|---|---|
| **Server** | Route definitions with per-route limits | ❌ | ✅ |
| | Auth middleware before upload | ❌ (you write the endpoint) | ✅ `.middleware()` |
| | Validated client input (zod / Standard Schema) | ❌ | ✅ `.input()` |
| | Server completion hook returning typed data to client | ❌ | ✅ `onUploadComplete` → `serverData` (💰 rendezvous via ingest) |
| | Framework adapters (Next, Express, Fastify, h3/Nuxt, Remix, fetch) | ❌ | ✅ |
| | Pluggable storage backend | 🟡 per uploader plugin | ❌ 💰 only |
| | Server SDK (delete, list, rename, signed URLs) | ❌ | ✅ 💰 |
| | Server-side remote fetch / OAuth providers | ✅ Companion | ❌ |
| **Restrictions** | Type / size / count limits | ✅ | ✅ |
| | Min size, total size, required meta fields | ✅ | ❌ |
| | Server-enforced limits | ❌ | ✅ (signed into URL, 💰 enforced by ingest) |
| | Hooks to transform or reject files | ✅ `onBeforeFileAdded`, `onBeforeUpload` | 🟡 `onBeforeUploadBegin` |
| **Transport** | Plain HTTP upload | ✅ xhr-upload | ❌ |
| | Direct-to-storage presigned | ✅ S3 | ✅ 💰 ingest |
| | Resumable across reloads | ✅ tus | ❌ |
| | Chunked / multipart for huge files | ✅ tus, S3 multipart | ❌ |
| | Pause / resume | ✅ | 🟡 in session, 💰 |
| | Retries with backoff | ✅ | ❌ |
| | Concurrency control, 429 backoff | ✅ | 🟡 fixed at 6 |
| | Progress, speed, ETA | ✅ | 🟡 progress only |
| | Abort | ✅ | ✅ |
| **Sources** | File input, drag & drop, paste | ✅ | ✅ |
| | Folder drop with relative paths | ✅ | ❌ |
| | Webcam, audio, screen capture | ✅ | ❌ |
| | URL import | ✅ (Companion) | 🟡 server-side only 💰 |
| | Google Drive, Dropbox, Box, OneDrive, … | ✅ (Companion) | ❌ |
| **Processing** | Thumbnails / previews | ✅ | ❌ |
| | Client image compression | ✅ | ❌ |
| | Image editor (crop, rotate) | ✅ | ❌ |
| | Crash/refresh recovery | ✅ golden-retriever | ❌ |
| **UI** | Upload button, dropzone | ✅ | ✅ |
| | File list with per-file progress, retry, remove | ✅ | ❌ |
| | All-in-one dashboard / modal | ✅ | ❌ |
| | Metadata editing per file | ✅ | ❌ |
| | Headless hooks / prop getters | 🟡 new, 0.1.0 | ✅ `useDropzone` |
| | Theming | 🟡 SCSS overrides | ✅ className + `data-state` + Tailwind variants + `appearance` / `content` props |
| | i18n | ✅ 42 locales | 🟡 `content` overrides only |
| **Frameworks** | Vanilla | ✅ | ✅ |
| | React | ✅ (Preact rendered in a div) | ✅ native |
| | Vue | ✅ | ✅ |
| | Svelte | ✅ (Svelte 5) | ✅ |
| | Solid | ❌ | ✅ |
| | Angular | 🟡 wrappers only | ❌ |
| | React Native / Expo | 🟡 stale | ✅ |
| | SSR config hydration (no loading flash) | ❌ | 🟡 Next only |

## What puppy takes from each

- From uploadthing: the file router, auth middleware, validated input, typed `serverData`, one handler with thin framework adapters, the theming layers.
- From uppy: retries, concurrency, progress with ETA, previews, restrictions depth, folder drops, the file list UI, i18n, and later the sources, editor, recovery, and resumable transports.
- New in puppy: a storage interface instead of a paid ingest, and an explicit per-file state machine instead of event soup.
