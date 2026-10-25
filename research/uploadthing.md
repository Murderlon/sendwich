# UploadThing research (for puppy)

Source: `/home/merlijn/Code/uploadthing` at `2656a9a5`. Uses `effect@3.21.0` and `@effect/platform@0.96.0` (`packages/uploadthing/package.json:162-166`).
Paths below are relative to `packages/` unless they start with `examples/` or `docs/`.

## TL;DR

- UploadThing is a type-safe "file router" library plus a paid storage service.
- The developer defines routes on their own server. The browser uploads bytes straight to UploadThing's ingest server. The ingest server calls the developer's server back when the upload finishes.
- The DX win is the tRPC-style builder. One `typeof router` flows to the client, so endpoint names, `input`, and `serverData` are typed end to end.
- The coupling is deep. Presigned URLs, keys, file URLs, callbacks, dev-mode simulation, and the server SDK all assume UploadThing's ingest and API hosts and an `UPLOADTHING_TOKEN`.
- The feature set is thin next to uppy. There are no remote sources, no editor, no webcam, no plugin system, and only three UI components.

## 1. The FileRouter model

The builder is a closure-based immutable builder (`uploadthing/src/_internal/upload-builder.ts:16-87`). Each call returns a new builder with one more field set. `onUploadComplete` is terminal and returns the route object.

```ts
import { createUploadthing, type FileRouter } from "uploadthing/next";
import { z } from "zod";

const f = createUploadthing({ errorFormatter: (err) => ({ message: err.message }) });

export const ourFileRouter = {
  avatar: f(
    { image: { maxFileSize: "4MB", maxFileCount: 1 }, "application/pdf": { maxFileSize: "16MB" } },
    { awaitServerData: true, presignedURLTTL: "10m" },
  )
    .input(z.object({ postId: z.string() }))
    .middleware(async ({ req, input, files }) => {
      const user = await auth(req);
      if (!user) throw new UploadThingError("Unauthorized");
      return { userId: user.id, postId: input.postId };   // becomes `metadata`
    })
    .onUploadError(({ error, fileKey }) => { /* log */ })
    .onUploadComplete(async ({ metadata, file }) => {
      await db.insert({ url: file.ufsUrl, owner: metadata.userId });
      return { uploadedBy: metadata.userId };              // becomes client `serverData`
    }),
} satisfies FileRouter;
export type OurFileRouter = typeof ourFileRouter;
```

Route config (first arg to `f`):
- Keys are a file-type category or a MIME type. Categories are `image | video | audio | pdf | text | blob` (`shared/src/file-types.ts:1-10`). MIME types come from `@uploadthing/mime-types`. The union is `FileRouterInputKey` (`shared/src/types.ts:223`).
- An array shorthand also works: `f(["image", "video"])` (`shared/src/types.ts:236-238`).
- Per-type options are `maxFileSize` (typed literal like `"4MB"`, a power-of-two template type), `maxFileCount`, `minFileCount`, `contentDisposition` (`inline | attachment`), `acl` (`public-read | private`), and `additionalProperties` passed through to the client untouched (`shared/src/types.ts:139-178`).
- The default config is `{ image: { maxFileSize: "4MB" } }` (`uploadthing/src/_internal/upload-builder.ts:34-38`).

Route options (second arg): `awaitServerData` (default `true`), `presignedURLTTL` (default 1h), `getFileHashParts` and `hashFn` to control key determinism (`shared/src/types.ts:190-221`).

`.input(parser)` accepts Zod-like `parseAsync`, Standard Schema, or Effect Schema (`uploadthing/src/_internal/parser.ts:18-21`, dispatch at `:33-73`). Input must be JSON (`Json` constraint in `_internal/types.ts:108`).

`.middleware(fn)` receives adapter args (`req`, `res`, `event`), parsed `input`, and the file descriptors (`_internal/types.ts:78-87`). It runs on the developer's server before any presigned URL exists, so it is the auth gate. Its return value becomes `metadata`. Two symbol keys are special (`_internal/types.ts:37-63`):
- `[UTFiles]` overrides per-file `name` and sets `customId` (`_internal/handler.ts:438-465`).
- `[UTRegion]` picks a storage region. [hosted-coupled]

`metadata` is typed into `onUploadComplete` with the symbol keys stripped (`_internal/types.ts:151-160`). At runtime it is not kept on the developer's server. It is POSTed to UploadThing's ingest (`/route-metadata`) and sent back in the callback body (`_internal/handler.ts:617-632`, `:326-333`). [hosted-coupled]

`.onUploadComplete` gets `{ ...adapterArgs, metadata, file }` where `file` is `UploadedFileData` (`key`, `name`, `size`, `type`, `customId`, `ufsUrl`, `fileHash`, `lastModified`) (`_internal/shared-schemas.ts:75-94`). Its JSON return becomes `serverData` on the client.

`awaitServerData` changes both runtime and types. With `false`, the client resolves as soon as bytes land, and the output type is `null` (`_internal/types.ts:165-169`).

The builder blocks double-setting with `ErrorMessage<"input is already set">` types (`_internal/types.ts:108-150`).

`errorFormatter` on `createUploadthing` shapes errors returned to the client. The shape is inferred and exposed as `inferErrorShape` (`types.ts:339-340`).

## 2. End-to-end type safety

The mechanism is a phantom `$types: { input, output, errorShape }` on every built route (`_internal/types.ts:180-190`). Helpers read it:

```ts
// types.ts:333-340
type inferEndpointInput<R>  = R["$types"]["input"];
type inferEndpointOutput<R> = R["$types"]["output"];
```

The client never imports server code. It imports `type OurFileRouter` only:

```ts
// examples/minimal-appdir/src/utils/uploadthing.ts
export const UploadButton = generateUploadButton<OurFileRouter>();
export const UploadDropzone = generateUploadDropzone<OurFileRouter>();
export const { useUploadThing, uploadFiles } = generateReactHelpers<OurFileRouter>();
```

What gets checked:
- `endpoint` must be `keyof TRouter`. It also accepts `(routeRegistry) => routeRegistry.avatar`, an identity proxy that enables go-to-definition on the server route (`uploadthing/src/client.ts:92`, `types.ts:539-546`).
- `input` is required only if the route declared `.input()` (`ExtendObjectIf`, `types.ts:461-464`). `startUpload(files, input)` uses a conditional tuple (`react/src/use-uploadthing.ts:76-79`).
- `onClientUploadComplete(res)` gets `ClientUploadedFileData<serverData>[]` (`_internal/shared-schemas.ts:96-101`).
- `onUploadError(err)` gets `UploadThingError<inferErrorShape<...>>`.

Each `create*` helper binds the generic once, so call sites need no type arguments. Vue (`vue/src/useUploadThing.ts:160`), Solid (`solid/src/create-uploadthing.ts:143`), Svelte (`svelte/src/lib/create-uploadthing.ts`) and Expo (`expo/src/index.ts:61`) mirror this.

Router config also reaches the client at runtime. `GET` on the handler returns `extractRouterConfig(router)` (`_internal/handler.ts:124-126`). The client uses it to build `accept` filters and "Images up to 4MB" labels.

## 3. Server adapters

Every adapter is ~40 lines over one core, `makeAdapterHandler(makeAdapterArgs, toRequest, opts, name)` (`_internal/handler.ts:66-101`). It converts the framework request to a web `Request` and runs an `@effect/platform` `HttpRouter`. Each adapter also exports its own `createUploadthing` whose middleware args are typed for that framework.

| Entry | Adapter args | `createRouteHandler` returns | Evidence |
|---|---|---|---|
| `uploadthing/next` | `{ req: NextRequest }` | `{ GET, POST }` | `uploadthing/src/next.ts:27-38` |
| `uploadthing/next-legacy` | `{ req, res }` Next pages API | `(req, res) => …` | `next-legacy.ts:31-53` |
| `uploadthing/express` | `{ req, res }` | `express.Router` mounted at `/` | `express.ts:36-61` |
| `uploadthing/fastify` | `{ req, res }` | fastify plugin `(fastify, opts, done)` registering `/api/uploadthing` | `fastify.ts:31-55` |
| `uploadthing/h3` | `{ event: H3Event }` | `defineEventHandler(...)` (h3, Nitro, Nuxt) | `h3.ts:30-41` |
| `uploadthing/remix` | `{ event: ActionFunctionArgs }` | `{ action, loader }` (Remix, React Router 7) | `remix.ts:29-39` |
| `uploadthing/server` | `{ req: Request }` | `(Request \| { request }) => Promise<Response>` | `server.ts:28-41` |
| `uploadthing/effect-platform` | `{ req: HttpServerRequest }` | `HttpApp.Default<unknown, HttpClient>` | `effect-platform.ts:34-72` |

The fetch-style `uploadthing/server` handler covers everything else: SvelteKit (`examples/minimal-sveltekit/src/routes/api/uploadthing/+server.ts`), SolidStart, Astro (`export const ALL`), TanStack Start, Hono (`examples/backend-adapters/server/src/hono.ts`), Elysia, and Cloudflare Workers.

`@uploadthing/nuxt` is a Nuxt module. It registers `/api/uploadthing` with `addServerHandler` and auto-imports components (`nuxt/src/module.ts:90-110`).

`makeAdapterHandler` is public, so users can write their own adapter (`docs/src/app/(docs)/backend-adapters/custom`).

### The single endpoint

One URL, conventionally `/api/uploadthing`, handles everything (`_internal/handler.ts:103-239`):
- `GET` returns the router config JSON.
- `POST ?slug=<route>&actionType=upload` comes from the browser. It parses input, runs middleware, validates files against config, signs presigned URLs, and registers metadata with ingest (`:474-738`).
- `POST ?slug=<route>` with header `uploadthing-hook: callback` comes from UploadThing. It verifies the HMAC, runs `onUploadComplete`, and POSTs the result to `<origin>/callback-result` (`:303-407`).
- `POST` with `uploadthing-hook: error` comes from UploadThing. It verifies the HMAC and runs `onUploadError` (`:241-301`).

Dispatch is a `Match` on `{ actionType, uploadthingHook }` (`:169-188`).

Callback work runs as a forked daemon fiber. `handleDaemonPromise: "void" | "await" | (p) => waitUntil(p)` controls whether the response waits, which serverless platforms need (`:111-122`, `:190-201`, `types.ts:368-382`).

The handler warns on client/server version skew via `x-uploadthing-version` (`:145-150`).

## 4. Upload flow and hosted coupling

```
Browser                       Dev server (/api/uploadthing)            UploadThing ingest ({region}.ingest.uploadthing.com)
  │ POST ?actionType=upload ──► input parse, middleware, config check
  │                              sign PUT URLs locally (HMAC apiKey)
  │                              POST /route-metadata {keys, metadata, callbackUrl} ──►  stores metadata   [hosted]
  │ ◄── [{url,key,name,customId}]
  │ HEAD url  ──────────────────────────────────────────────────────────►  x-ut-range-start (resume offset) [hosted]
  │ PUT url (multipart, Range) ─────────────────────────────────────────►  stores bytes                    [hosted]
  │                              ◄── POST callback (signed)  ─────────────  uploadthing-hook: callback
  │                              onUploadComplete → POST /callback-result ──►  (holds client PUT open)
  │ ◄── PUT response { ufsUrl, fileHash, serverData } ───────────────────
```

Step by step, with evidence:
1. The client POSTs file descriptors (name, size, type, lastModified) and `input` (`_internal/ut-reporter.ts:24-77`, `_internal/upload-browser.ts:200-209`).
2. The server signs the URLs itself. There is no round-trip to UploadThing for signing. `generateSignedURL` appends `expires` and `x-ut-*` params (file name, size, type, slug, customId, disposition, acl) and an `hmac-sha256=` signature keyed by `apiKey` (`shared/src/crypto.ts:139-170`, `_internal/handler.ts:576-603`). [hosted-coupled: ingest URL and the server-side verifier are UploadThing's]
3. File keys are deterministic sqids. They combine `hash(appId)` with `hash(fileHashParts)` using an alphabet shuffled by `appId` (`shared/src/crypto.ts:89-124`). `verifyKey` checks the app prefix. [hosted-coupled: appId]
4. The server POSTs `{ fileKeys, metadata, isDev, callbackUrl, callbackSlug, awaitServerData }` to `${ingestUrl}/route-metadata` as a daemon (`_internal/handler.ts:617-634`). [hosted-coupled]
5. The browser does `HEAD` for the resume offset, then `PUT`s `FormData` over XHR with `Range: bytes=<start>-` (`_internal/upload-browser.ts:22-109`, `:125-149`). [hosted-coupled: the resume protocol is an ingest feature]
6. Ingest calls the developer's `callbackUrl` with a signed JSON payload. The server verifies `x-uploadthing-signature` with HMAC-SHA256 of the raw body (`shared/src/crypto.ts:65-87`, `_internal/handler.ts:312-324`).
7. The server runs `onUploadComplete` and POSTs `{ fileKey, callbackData }` back to `${origin}/callback-result` (`_internal/handler.ts:381-403`). [hosted-coupled]
8. Ingest finishes the client's PUT response with `{ ufsUrl, fileHash, serverData }` (`_internal/types.ts:206-220`). So `awaitServerData` works because ingest is the rendezvous between the client and the server callback. This is inferred from the PUT result type and the `/callback-result` POST, because the ingest server code is not in this repo. [hosted-coupled]

### Dev-mode callback simulation

In dev, ingest cannot reach `localhost`. So the `/route-metadata` request stays open as a JSON-lines stream. Each line is `{ payload, signature, hook }`. The local server replays each line as a POST to its own handler URL (`_internal/handler.ts:675-709`, `_internal/jsonl.ts`). Forward failures are reported to `/callback-result` with an error (`:636-670`). `callbackUrl` defaults to the request origin plus path and can be overridden (`:608-615`, `types.ts:356`). Clever, but entirely an ingest-protocol feature. [hosted-coupled]

### Config and token

Config uses an Effect `ConfigProvider`. Options passed to `createRouteHandler` win. Then `UPLOADTHING_*` env vars from `process.env` or `import.meta.env` (`_internal/config.ts:22-54`).

`UPLOADTHING_TOKEN` is base64 JSON `{ apiKey: "sk_…", appId, regions[], ingestHost }` (`_internal/shared-schemas.ts:31-39`). [hosted-coupled]

The ingest URL is `https://${region}.${ingestHost}` (`_internal/config.ts:85-99`). The API is `https://api.uploadthing.com` (`:79-83`). File hosts are `utfs.io` (legacy) and `ufs.sh` with subdomain or path app-id placement (`:101-112`). All [hosted-coupled].

Regions are a fixed list `bom1, icn1, syd1, can1, fra1, zrh1, dub1, cle1, sfo1, sea1` (`_internal/types.ts:22-32`). [hosted-coupled]

### UTApi (server SDK)

`new UTApi({ token?, fetch?, defaultKeyType? })` is server-only (`uploadthing/src/sdk/index.ts:48-63`, `guardServerOnly` in `sdk/utils.ts:25-32`). It has a Promise API over a private `ManagedRuntime` (`sdk/index.ts:107-122`).

| Method | What it does | Coupling |
|---|---|---|
| `uploadFiles(files, { concurrency ≤25, contentDisposition, acl })` | Server-side upload. Signs locally, then PUTs to ingest (`sdk/index.ts:139-185`, `sdk/utils.ts:29-75`) | ingest |
| `uploadFilesFromUrl(urls)` | Downloads, then uploads. Rejects data URLs (`sdk/index.ts:201-255`, `sdk/utils.ts:34-60`) | ingest |
| `deleteFiles(keys, { keyType })` | `POST /v6/deleteFiles` (`:266`) | API |
| `getFileUrls` | `/v6/getFileUrl`, deprecated (`:302`) | API |
| `listFiles` | `/v6/listFiles` (`:339`) | API |
| `renameFiles` | `/v6/renameFiles` (`:373`) | API |
| `getUsageInfo` | `/v6/getUsageInfo` (`:391`) | API, billing |
| `generateSignedURL(key, { expiresIn ≤7d })` | Local HMAC signing of `https://<appId>.ufs.sh/f/<key>` (`:417-475`) | ufs.sh |
| `getSignedURL` | `/v6/requestFileAccess`, legacy (`:482`) | API |
| `updateACL(keys, acl)` | `/v6/updateACL` (`:538`) | API |

`UTFile` is a `File` subclass with `customId` for Node (`sdk/ut-file.ts`). Everything in UTApi is a thin RPC to UploadThing. There is no storage abstraction.

## 5. Client

### Core (`uploadthing/client`)

`genUploader<TRouter>({ url?, fetch?, package? })` returns `{ uploadFiles, createUpload, routeRegistry }` (`uploadthing/src/client.ts:89-300`).

```ts
const { uploadFiles, createUpload } = genUploader<OurFileRouter>();
const res = await uploadFiles("avatar", {
  files, input: { postId }, signal,
  onUploadBegin: ({ file }) => {},
  onUploadProgress: ({ file, progress, loaded, delta, totalLoaded, totalProgress }) => {},
});
res[0].serverData.uploadedBy; // typed

const up = await createUpload("avatar", { files, input });
up.pauseUpload(file); up.resumeUpload(file); await up.done();
```

- Progress is per-file and total, through XHR `upload.onprogress` (`_internal/upload-browser.ts:43-48`, `:224-234`).
- Abort uses an `AbortSignal` mapped to fiber interrupt, then throws `UploadAbortedError` (`client.ts:277-287`).
- Pause and resume are per file through `createUpload`. Resume re-HEADs ingest for `x-ut-range-start` and PUTs the remainder with `file.slice(start)` (`client.ts:183-225`, `_internal/upload-browser.ts:126-148`, `:104`). This is resumable within a session only. Nothing persists across reloads, and there is no tus or chunking.
- Concurrency is fixed at 6 files in parallel (`_internal/upload-browser.ts:238`).
- No retries, no chunked or multipart uploads, no queue persistence.
- Client validation helpers are `isValidFileType`, `isValidFileSize`, `generateClientDropzoneAccept`, `generatePermittedFileTypes`, and `allowedContentTextLabelGenerator` (`client.ts:37-83`).
- The URL defaults to `(VERCEL_URL ?? window.location.origin) + "/api/uploadthing"` (`types.ts:500-510`).
- B3 and W3C `traceparent` headers flow on every request (`_internal/upload-browser.ts:38-39`).

`uploadthing/client-future` is an experimental rewrite. It models file state as a union `PendingFile | UploadingFile | FailedFile | UploadedFile` with type guards. It emits one `onEvent` stream (`presigned-received`, `upload-started`, `upload-progress`, `upload-completed`, `upload-failed`, `upload-aborted`) and has tagged errors `XHRError`, `UTStorageError`, `UTServerError` (`_internal/client-future.ts:29-376`, `:600-642`). This is the closest thing to a reusable upload state machine, and puppy should study it.

### Framework packages

- React (`react/src/index.ts`): `UploadButton`, `UploadDropzone`, `Uploader`, `generateUploadButton`, `generateUploadDropzone`, `generateUploader`, `generateReactHelpers` (giving `useUploadThing`, `uploadFiles`, `createUpload`, `getRouteConfig`), and `useDropzone`.
- `useUploadThing(endpoint, opts)` returns `{ startUpload, isUploading, routeConfig }`. Options are `onBeforeUploadBegin` (transform or rename files), `onUploadBegin`, `onUploadProgress` (with `uploadProgressGranularity: "all" | "fine" | "coarse"`), `onClientUploadComplete`, `onUploadError`, `headers`, and `signal` (`react/src/use-uploadthing.ts:57-152`, `react/src/types.ts:52-119`).
- Component props add `config: { mode: "auto" | "manual", appendOnPaste, cn }`, `disabled`, `onChange`, and `onUploadAborted` (`react/src/types.ts:122-190`). The dropzone supports clipboard paste (`react/src/components/dropzone.tsx:235`).
- `useDropzone` is a vendored, slimmed react-dropzone (`react/src/components/dropzone.tsx:427`, logic in `shared/src/dropzone-utils.ts`).
- Vue has `generateVueHelpers` plus `UploadButton` and `UploadDropzone`. Solid has `generateSolidHelpers`. Svelte has `generateSvelteHelpers` and `createDropzone`. Nuxt is a module wrapping Vue plus h3.
- Expo has `generateReactNativeHelpers`, giving `useImageUploader` and `useDocumentUploader` over `expo-image-picker` and `expo-document-picker` (`expo/src/index.ts:61-110`). No native UI components.

### Theming

Three layers (`react/src/components/button.tsx:30-66`):
- `className` on the root. Tailwind variants target inner elements and states: `ut-button:`, `ut-allowed-content:`, `ut-label:`, `ut-upload-icon:`, `ut-clear-btn:`, `ut-readying:`, `ut-ready:`, `ut-uploading:` (`uploadthing/src/tw/plugin.ts:11-23`, Tailwind v4 CSS at `tw/v4.css`).
- `appearance={{ container, button, allowedContent, clearBtn }}`. Each is a class string, a style object, or `(state) => …` (`shared/src/component-utils.ts:230-238`).
- `content={{ button, allowedContent, clearBtn }}`. Each is a node or `(state) => node` (`:240-245`).

Elements carry `data-ut-element` and `data-state` for plain CSS. `withUt(twConfig)` adds the plugin and the package `content` paths (`uploadthing/src/tw/index.ts:19-57`). Non-Tailwind users import `@uploadthing/react/styles.css`.

### SSR route config

`<NextSSRPlugin routerConfig={extractRouterConfig(router)} />` writes `globalThis.__UPLOADTHING` on the server and injects a `<script>` through `useServerInsertedHTML` (`react/src/next-ssr-plugin.tsx:12-41`). Without it, components show a loading state while they `GET` the config (`react/src/use-uploadthing.ts:38-50`). It is Next-only. Other frameworks fetch.

## 6. How Effect is used (brief)

- Server internals run on `@effect/platform`. The handler is an `HttpRouter` with a per-handler `ManagedRuntime` (fetch client, logger, `ConfigProvider`). Schema validates every request and token (`_internal/handler.ts:79-81`, `:133-157`, `_internal/runtime.ts:10-34`).
- The client bundle uses `effect/Micro` only, to stay small (`client.ts:1-2`, `_internal/upload-browser.ts:2`).
- The public API is plain Promises and callbacks. User hooks get wrapped in `Effect.tryPromise` (`_internal/handler.ts:421-436`). Effect shows through only as an optional `.input()` parser, the opt-in `uploadthing/effect-platform` entry, and a `LogLevel` type (`_internal/parser.ts:21`, `effect-platform.ts:34-72`, `types.ts:343`).
- So Effect stays internal, which is the same choice puppy has made.

## 7. DX strengths and weaknesses

Strengths:
- Defining a route reads like a tRPC procedure. Auth, validation, and the post-upload DB write sit next to each other in one place.
- Full type inference to the client from `typeof router`. `routeRegistry` gives go-to-definition from client to server.
- The server never touches bytes, so serverless body limits do not matter. The tradeoff is that this needs a third-party ingest.
- One handler URL and one adapter function per framework. The custom-adapter API is public and small.
- Dropzone and button work with no config. The three-layer theming (className variants, appearance, content) is ergonomic, and the Tailwind data-attribute variants are a nice touch.
- `awaitServerData` gives you a server result on the client in one round trip, with no polling.
- Server-side signing means no latency to get presigned URLs.
- Dev-mode callback streaming means no ngrok tunnel.
- Error formatter with an inferred error shape.

Weaknesses (relative to uppy and to puppy's goals):
- Vendor lock-in everywhere. The token, ingest, API, URLs, regions, ACL feature flags, and `getUsageInfo` are all UploadThing's. There is no storage interface and no S3, R2, GCS, or local disk backend.
- The callback round-trip through ingest is the only way `serverData` reaches the client. Metadata is stored on UploadThing's side during the upload.
- No remote sources (Google Drive, Dropbox, URL import on the client), no webcam, no screen capture, no audio recording.
- No image editor, crop, compression, or thumbnail generation. The examples hand-roll cropping (`examples/with-react-image-crop`).
- No plugin system and no restrictions API beyond type, size, and count. No min or max image dimensions on the server, even though `additionalProperties` hints at width and height.
- No golden-retriever-style persistence. Resume is in-session only. No tus, no chunked or multipart uploads for very large files, no automatic retries, and fixed client concurrency of 6.
- Limited UI. Button, dropzone, and a combined `Uploader`. No file list with previews, per-file status, or remove and retry (client-future types hint at this). No i18n system beyond the `content` overrides.
- Uploads are per request. `onUploadComplete` runs once per file, and there is no batch-complete server hook.
- Version-skew warnings exist because client and server packages must match.
- Lots of deprecated surface (`url` and `appUrl` getters, `skipPolling`, `getSignedURL`).

## 8. Capability list

- File router as a plain object of named routes. [core][server]
- Builder chain `f(config, options).input().middleware().onUploadError().onUploadComplete()`. [core][server]
- Route config by category (`image`, `video`, `audio`, `pdf`, `text`, `blob`) or exact MIME type. [core]
- Array shorthand `f(["image"])` for default limits. [core]
- Per-type `maxFileSize` as a typed human string (`"4MB"`). [core][typesafety]
- Per-type `maxFileCount` and `minFileCount`. [core]
- Per-type `contentDisposition` (`inline` or `attachment`). [core][hosted-coupled]
- Per-type `acl` (`public-read` or `private`). [core][hosted-coupled]
- `additionalProperties` passed to the client route config. [core]
- `awaitServerData` route option, which also changes the client type. [core][typesafety][hosted-coupled]
- `presignedURLTTL` route option. [upload]
- Deterministic or custom file keys via `getFileHashParts` and `hashFn`. [upload][hosted-coupled]
- `.input()` with Zod, Standard Schema, or Effect Schema. [server][typesafety]
- `.middleware()` auth gate with framework request args, input, and file descriptors. [server]
- Middleware returns metadata, typed into `onUploadComplete`. [server][typesafety]
- `[UTFiles]` to rename files and attach `customId`. [server]
- `[UTRegion]` per-request region selection (experimental). [server][hosted-coupled]
- `.onUploadComplete()` server callback with file data. [server][hosted-coupled]
- `onUploadComplete` return becomes typed client `serverData`. [server][typesafety]
- `.onUploadError()` server callback. [server][hosted-coupled]
- Custom `errorFormatter` with inferred error shape on the client. [server][typesafety]
- Single handler endpoint with GET config and POST upload, callback, and error. [server]
- `handleDaemonPromise` (`void`, `await`, or `waitUntil`) for serverless. [server]
- Config via options or `UPLOADTHING_*` env vars. [server]
- `UPLOADTHING_TOKEN` (apiKey, appId, regions, ingestHost). [hosted-coupled]
- Server-side HMAC-SHA256 presigned URL generation. [upload][hosted-coupled]
- Signed webhook verification for callbacks. [server][hosted-coupled]
- Dev-mode callback simulation over a JSON-lines stream, with no tunnel needed. [server][hosted-coupled]
- `callbackUrl` override. [server]
- Client and server version-skew warning. [server]
- Next App Router adapter. [framework]
- Next Pages Router adapter. [framework]
- Express adapter. [framework]
- Fastify plugin adapter. [framework]
- h3, Nitro, and Nuxt adapter. [framework]
- Remix and React Router adapter. [framework]
- Fetch `Request`/`Response` adapter (SvelteKit, SolidStart, Astro, TanStack Start, Hono, Elysia, CF Workers). [framework]
- Effect Platform `HttpApp` adapter. [framework]
- Public `makeAdapterHandler` and `createBuilder` for custom adapters. [framework]
- Nuxt module with an auto-registered route and components. [framework]
- `extractRouterConfig` for client config hydration. [core]
- `NextSSRPlugin` for zero-flash route config. [framework][ui]
- Endpoint name inference from `typeof router`. [typesafety]
- `routeRegistry` identity proxy for go-to-definition. [typesafety]
- Conditional `input` requirement on the client. [typesafety]
- `genUploader` and `uploadFiles` vanilla client. [upload]
- `createUpload` with per-file pause, resume, and `done()`. [upload]
- In-session resume via the ingest range offset. [upload][hosted-coupled]
- Per-file and total progress events. [upload]
- Abort via `AbortSignal`. [upload]
- Fixed 6-way parallel file uploads. [upload]
- Custom `fetch` and `headers` (for example, to send cookies). [upload]
- W3C and B3 trace headers end to end. [upload]
- `client-future` event-stream API with a typed file-state union. [upload][typesafety]
- Client validation helpers (`isValidFileType`, `isValidFileSize`, accept generation). [core]
- `UploadButton` component (React, Vue, Svelte, Solid). [ui]
- `UploadDropzone` component (React, Vue, Svelte, Solid). [ui]
- `Uploader` combined component. [ui]
- Clipboard paste into dropzone or button (`appendOnPaste`). [ui]
- `auto` or `manual` upload mode. [ui]
- `onBeforeUploadBegin` to transform or filter files before upload. [upload]
- Progress granularity setting (`all`, `fine`, `coarse`). [ui]
- `useUploadThing`, `createUploadThing`, and `generate*Helpers` hooks per framework. [ui][typesafety]
- Headless `useDropzone` and `createDropzone`. [ui]
- `className` plus Tailwind `ut-*` element and state variants. [ui]
- `appearance` prop (class, style, or state function per element). [ui]
- `content` prop (custom nodes or state function per element). [ui]
- `withUt` Tailwind v3 wrapper and the v4 CSS plugin. [ui]
- Prebuilt `styles.css` for non-Tailwind users. [ui]
- Expo `useImageUploader` and `useDocumentUploader`. [framework][ui]
- `UTApi.uploadFiles` server-side upload. [server][hosted-coupled]
- `UTApi.uploadFilesFromUrl`. [server][hosted-coupled]
- `UTApi.deleteFiles` by key or customId. [server][hosted-coupled]
- `UTApi.listFiles`. [server][hosted-coupled]
- `UTApi.renameFiles`. [server][hosted-coupled]
- `UTApi.updateACL`. [server][hosted-coupled]
- `UTApi.generateSignedURL` for local signing of private file URLs. [server][hosted-coupled]
- `UTApi.getUsageInfo`. [hosted-coupled]
- `UTFile` for server-side file construction with `customId`. [server]
- `utfs.io` and `ufs.sh` file URLs (`ufsUrl`). [hosted-coupled]
- Regions list. [hosted-coupled]
