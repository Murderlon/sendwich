# Uppy research (for puppy)

Source: local checkout at `/home/merlijn/Code/uppy`, HEAD `a460cd797` "Use webcam fixes2 (#5791)".
That is just after the `uppy@4.17.0` release tag (`04db4639d`). Core is `@uppy/core@4.4.6`, Companion is `5.8.0`.
The repo is a monorepo. Each feature is its own `@uppy/*` package under `packages/@uppy/`.
All paths below are relative to `packages/@uppy/` unless they start with `/`.

Version note. This checkout predates Uppy 5.0. The headless `@uppy/components` package is `0.1.0`, and the
`useDropzone` / `useFileInput` / `useWebcam` / `useScreenCapture` hooks landed in the last commits before HEAD
(`5c0c83193`, `7d807e6d5`, `b0e69cf7c`). My recollection, unverified, is that Uppy 5 made these headless
pieces first-class, folded or removed several small UI plugins (drag-drop, file-input, progress-bar,
status-bar, informer), and dropped some legacy packages. Check the 5.x changelog before relying on any
package list below as "current".

---

## 1. Core architecture

### The Uppy class
- One big class, `core/src/Uppy.ts` (2355 lines). It owns state, plugins, events, restrictions, i18n, and the upload pipeline.
- Generic over two type params: `M extends Meta` (per-file user metadata) and `B extends Body` (server response body). `utils/src/UppyFile.ts:3-7`.
- Constructor takes `UppyOptions`. `core/src/Uppy.ts:249-271`. Key options: `id`, `autoProceed`, `allowMultipleUploadBatches`, `restrictions`, `meta`, `onBeforeFileAdded`, `onBeforeUpload`, `locale`, `store`, `infoTimeout`, `debug`/`logger`.
- Public methods cover files (`addFile`, `addFiles`, `removeFile(s)`, `setFileMeta`, `setFileState`, `getFile(s)`), flow (`upload`, `pauseResume`, `pauseAll`, `resumeAll`, `retryAll`, `retryUpload`, `cancelAll`, `restore`), plugins (`use`, `getPlugin`, `removePlugin`, `iteratePlugins`), and UI messages (`info`, `hideInfo`, `log`). Method index at `core/src/Uppy.ts:545-2261`.

### State store
- State lives in a pluggable store with `getState`, `setState(patch)`, `subscribe(listener)`. `store-default/src/index.ts:14-43`.
- Alternatives: `@uppy/store-redux` and `@uppy/redux-dev-tools`.
- `State` shape: `core/src/Uppy.ts:221-247`. Fields: `files` (map by id), `currentUploads` (map by upload id, with `step` and `result`), `totalProgress`, `info[]` (toast queue), `error`, `allowNewUpload`, `capabilities` (`uploadProgress`, `individualCancellation`, `resumableUploads`, `isMobileDevice`, `darkMode`), `recoveredState`, `meta` (global meta), and `plugins` (per-plugin state, untyped `Record<string, unknown>`).
- Every `setState` emits a `state-update` event with prev, next, and patch. `core/src/Uppy.ts:345-349`.
- There is no single "upload status" in state. Status is derived ad hoc in at least three places: `getObjectOfFilesPerState()` (`core/src/Uppy.ts:754`), status-bar's `getUploadingState` (`status-bar/src/StatusBar.tsx:24`), and the headless event adapter (`components/src/uppyEventAdapter.ts`).

### File shape (UppyFile)
`utils/src/UppyFile.ts:9-43`. Fields:
- Identity: `id`, `name`, `extension`, `type` (MIME), `size` (nullable), `source` (plugin id that added it).
- Data: `data: Blob | File`, `preview` (object URL or thumbnail).
- Flags: `isRemote`, `isGhost` (restored without blob), `isRestored`, `isPaused`.
- `meta: InternalMetadata & M`. Internal meta is `{ name, type }`; `relativePath` is used for folders.
- `progress: FileProgress`. A discriminated union of started vs not started, plus optional `preprocess` / `postprocess` info (determinate or indeterminate). `utils/src/FileProgress.ts`.
- Remote: `remote { companionUrl, provider, url, body, requestClientId }` and `serverToken` (Companion upload token for reconnect).
- Result: `uploadURL`, `response { status, body: B, uploadURL }`, `error`, `missingRequiredMetaFields`.
- Plugins add fields through TypeScript module augmentation, e.g. `tus` and `transloadit` on `UppyFile`. `transloadit/src/index.ts:223-229`.
- File ids are deterministic. They hash name, type, size, `lastModified` and `relativePath`, so dedup works. `utils/src/generateFileID.ts:22-46`.

### Plugin system
- Plugins are classes. `uppy.use(PluginClass, opts)` instantiates, checks `id` and `type`, rejects duplicate ids, groups by `type`, then calls `install()`. `core/src/Uppy.ts:1843-1893`.
- `BasePlugin` gives `getPluginState` / `setPluginState` (namespaced under `state.plugins[id]`), `setOptions`, i18n, and `install` / `uninstall`. `core/src/BasePlugin.ts:38-124`.
- `UIPlugin` extends it with Preact rendering, `mount(target)`, debounced `rerender`, and `addTarget` so one UI plugin can host another (Dashboard hosts providers, webcam, editor). `core/src/UIPlugin.ts:36-211`.
- Plugin `type` is a free string. Values found in the repo:
  - `acquirer`: file sources (drag-drop, file-input, drop-target, webcam, audio, screen-capture, url, all providers, pickers, form).
  - `modifier`: thumbnail-generator, compressor.
  - `editor`: image-editor.
  - `uploader`: xhr-upload, tus, aws-s3, transloadit.
  - `orchestrator`: dashboard.
  - `progressindicator`: status-bar, progress-bar, informer.
  - `debugger`: golden-retriever.
  - `preset`: remote-sources (installs a set of provider plugins).
  - Evidence: grep of `this.type =` across `*/src`.
- Type mostly matters for discovery. Dashboard finds `acquirer` plugins to list as sources. Core warns when no `uploader` is installed. `core/src/Uppy.ts:2262`.

### Pipeline (pre-processors, uploaders, post-processors)
- Plugins register async `(fileIDs, uploadID) => Promise<void>` functions with `addPreProcessor`, `addUploader`, `addPostProcessor`. `core/src/Uppy.ts:678-700`.
- `upload()` retries prior failures, runs `onBeforeUpload`, checks `minNumberOfFiles` and required meta fields, then creates an upload batch (`currentUploads[uploadID]`) with all not-yet-started files. `core/src/Uppy.ts:2261-2353`.
- `#runUpload` concatenates pre + upload + post steps and runs them in order. It stores `step` in state so a restored upload can resume from that step. `core/src/Uppy.ts:2165-2258`.
- Results are a `{ successful, failed, uploadID }` object. `complete` fires at the end.
- Users of the pipeline: compressor (pre), thumbnail-generator `waitForThumbnailsBeforeUpload` (pre), aws-s3 companion headers (pre), transloadit (pre: create Assembly; post: wait for encoding). Evidence: grep of `addPreProcessor|addPostProcessor`.
- Uploader plugins report progress by emitting `upload-progress`, `upload-success`, `upload-error`. Core listens and updates file state. `core/src/Uppy.ts:1602+`.

### Event model
- Typed emitter (`namespace-emitter`). Event map at `core/src/Uppy.ts:293-367`.
- Lifecycle events: `file-added`, `files-added`, `file-removed`, `upload`, `upload-start`, `upload-progress`, `upload-success`, `upload-error`, `upload-retry`, `upload-pause`, `upload-stalled`, `progress`, `complete`, `error`, `cancel-all`, `pause-all`, `resume-all`, `retry-all`.
- Processing events: `preprocess-progress/complete`, `postprocess-progress/complete`.
- Misc: `restriction-failed`, `info-visible/hidden`, `is-online/offline`, `back-online`, `plugin-added/remove`, `restored`, `restore-confirmed/canceled`, `state-update`.
- Plugins add namespaced events via `declare module '@uppy/core'` augmentation, for example `transloadit:*` (`transloadit/src/index.ts:183-221`), `dashboard:*` (`dashboard/src/Dashboard.tsx:47-52`), `restore:get-data` (`golden-retriever/src/index.ts:26`). Eight packages do this.
- Events are also used as RPC between plugins. Golden-retriever collects other plugins' data by emitting `restore:get-data` with a callback (`golden-retriever/src/index.ts:192-194`).

### Restrictions
- `Restrictions` type: `maxFileSize`, `minFileSize`, `maxTotalFileSize`, `maxNumberOfFiles`, `minNumberOfFiles`, `allowedFileTypes` (MIME globs or extensions), `requiredMetaFields`. `core/src/Restricter.ts:10-18`.
- Checked per file on add (`validateSingleFile`, `:116`), on aggregate (`:83`), and min count at upload time (`:178`).
- Failures throw `RestrictionError` with `isUserFacing`, emit `restriction-failed`, and show an `info` toast. `core/src/Restricter.ts:39-57`.
- Hooks: `onBeforeFileAdded(file, files)` can transform or reject a file. Default rejects duplicates. `core/src/Uppy.ts:436`, `:1073`. `onBeforeUpload(files)` can transform or cancel the batch.
- Provider views reuse restrictions to grey out remote files before selection (`PartialTreeFile.restrictionError`, `core/src/Uppy.ts:84`).

### i18n / locales
- `Translator` with `%{var}` interpolation and `smart_count` pluralization via a per-locale `pluralize(n)`. `utils/src/Translator.ts:56-149`.
- Each plugin ships its own `locale.ts` with default English strings and accepts `locale` overrides.
- `@uppy/locales` has 42 locale files (`locales/src`). Locale strings are merged across core and plugins.

---

## 2. Upload destinations and protocols

| Plugin | Protocol | Resumable | Chunking | Concurrency default | Retries |
|---|---|---|---|---|---|
| `xhr-upload` | Plain HTTP POST/PUT, multipart form or raw body | No | No | `limit: 5` | `shouldRetry` hook via `fetcher` |
| `tus` | tus 1.0 via `tus-js-client` | Yes (fingerprint in localStorage) | Optional `chunkSize` | `limit: 20` | `retryDelays [100,1000,3000,5000]` |
| `aws-s3` | S3 presigned PUT, POST policy, or S3 multipart | Multipart only (`listParts`) | Auto part sizing | `limit: 6` files | 3 per request on 5xx and 429, via `fetcher` |
| `transloadit` | Creates Assembly, uploads via tus | Only with golden-retriever | via tus | via tus | via tus |

### xhr-upload
- Options: `endpoint`, `method`, `formData`, `fieldName`, `headers` (static or per-file function), `timeout` (stall timeout, 30s), `limit`, `withCredentials`, `responseType`, `onBeforeRequest`, `shouldRetry`, `onAfterResponse`, `getResponseData`, `allowedMetaFields`, `bundle`. `xhr-upload/src/index.ts:32-133`.
- `bundle: true` sends all files in one request. That disables individual cancel and remote files. `xhr-upload/src/index.ts:521-562`.
- Stall detection emits `upload-stalled`. `xhr-upload/src/index.ts:221`, timer in `utils/src/ProgressTimeout.ts`.
- You must write your own server endpoint. Uppy has no server-side counterpart for xhr.

### tus
- Wraps `tus-js-client`. Options: `endpoint`, `headers`, `chunkSize`, `retryDelays`, `onBeforeRequest`, `onShouldRetry`, `limit`, `withCredentials`, `allowedMetaFields`, `rateLimitedQueue`. `tus/src/index.ts:39-97`.
- On HTTP 429 it slows the shared queue with `rateLimit(delay)`. `tus/src/index.ts:352-359`.
- Sets `capabilities.resumableUploads = true`. `tus/src/index.ts:620`.

### aws-s3
This section reads `@uppy/aws-s3@6.3.0` in the uppy mirror under `.agent_sources/` (`6426fc0`), not the 4.17 checkout named at the top. The `aws-s3-multipart` alias is gone from that tree.
- One plugin, two modes chosen per file by `shouldUseMultipart`, a boolean or `(file) => boolean`. The default is multipart above 100 MiB. `aws-s3/src/index.ts:113-118`, `:324-334`. An empty file always goes as one PUT. `aws-s3/src/S3Uploader.ts:96-98`.
- Three signing modes, one option shape each. `aws-s3/src/index.ts:50-105`, picked in `#initS3Client` at `:181-219`.
  - `companionEndpoint`: Companion signs under `/s3`. `aws-s3/src/s3-client/CompanionS3.ts`, `companion/src/companion.ts:174`.
  - `signRequest(request)`: one function for every S3 call. The request is a union keyed on `method`, with `key`, `uploadId` and `partNumber` where they apply (`aws-s3/src/s3-client/types.ts:3-48`). It returns `{ url, key?, headers?, fields? }` (`:51-81`). `key` lets the backend rename the object, `headers` are the headers it signed, and `fields` turns PutObject into a POST policy form upload. `fields` on any other request throws. `aws-s3/src/s3-client/S3mini.ts:399-403`.
  - `getCredentials` with `s3Endpoint` and `region`: SigV4 presigning in the browser, with URLs valid for 3600 s by default. `aws-s3/src/s3-client/signer.ts:20`. The credentials stay cached until a request fails with `ExpiredToken` or `InvalidAccessKeyId`. Then the plugin fetches new ones and retries that request once. It never reads the optional `expiration`. `aws-s3/src/s3-client/S3mini.ts:112-133`, `:340-363`.
- The default key is `${crypto.randomUUID()}-${file.name}`, or `generateObjectKey(file)`. Companion mode ignores both. `aws-s3/src/index.ts:336-346`.
- Part size is `getChunkSize(file)` or `ceil(size / 10000)`, at least 5 MiB, and grows when the file would need more than 10,000 parts. `aws-s3/src/S3Uploader.ts:100-123`, `:165-170`.
- `limit: 6` files upload at once through a `TaskQueue`. Each file sends its parts one after another. `aws-s3/src/index.ts:62-70`, `:132`, `aws-s3/src/S3Uploader.ts:293-329`.
- `fetcher` retries each request 3 times on 5xx and 429, with backoff from 300 ms (`core/src/utils/fetcher.ts:96-103`). While offline, the plugin waits for the `online` event instead. `aws-s3/src/s3-client/S3Client.ts:26-66`, `:103-117`.
- Pause aborts the request in flight. Resume and retry call `listParts` and send only the missing parts. `aws-s3/src/S3Uploader.ts:196-198`, `:229-252`.
- A failed upload stays open in S3 so retry can resume it. Removing the file or cancel-all aborts it in S3, unless the caller passes `abort({ abortInS3: false })`. `aws-s3/src/S3Uploader.ts:200-227`, `:376-395`.
- The file keeps `{ uploadId, key }` as `s3Multipart`, so golden-retriever can resume it after a page reload. `aws-s3/src/S3Uploader.ts:80-87`, `:285-288`, `aws-s3/src/index.ts:406-419`.

### transloadit
- Transloadit is Uppy's paid service. The plugin creates an Assembly in a pre-processor, auto-installs `@uppy/tus` pointed at it, then waits for results in a post-processor. `transloadit/src/index.ts:930-962`.
- Options: `assemblyOptions` (params/fields/signature, can be async), `waitForEncoding`, `waitForMetadata`, `importFromUploadURLs`, `alwaysRunAssembly`, `limit`. `transloadit/src/index.ts:130-141`.
- Emits `transloadit:assembly-created`, `:upload`, `:result`, `:complete`, `:execution-progress`, and error events.
- Resumability needs golden-retriever, because tus fingerprinting is disabled. `transloadit/src/index.ts:946-955`.

### Shared upload mechanics
- `RateLimitedQueue` gives concurrency limit, pause, resume, and adaptive backoff. `utils/src/RateLimitedQueue.ts:59-293`.
- Remote files (`isRemote`) are not uploaded by the browser. Every uploader calls `RequestClient.uploadRemoteFile`, and Companion streams the file to the destination. `xhr-upload/src/index.ts:466-477`, `tus/src/index.ts:566-577`, `aws-s3/src/index.ts:375-395`.
- Abort and pause use `AbortController` per file, plus `EventManager` helpers that listen for `cancel-all`, `pause-all`, and `file-removed` per file.

---

## 3. Sources (acquirers)

### Local
- `drag-drop`: standalone drop zone UI. `drag-drop/src/DragDrop.tsx`.
- `drop-target`: makes any existing DOM element a drop target, no UI of its own. `drop-target/src/index.ts`.
- `file-input`: styled `<input type=file>` button. `file-input/src/FileInput.tsx`.
- `form`: reads meta from a `<form>`, uploads on submit, writes results back into a hidden field. `form/src/index.ts`.
- Folder drops use `webkitGetAsEntry` with a fallback and keep `relativePath`. `utils/src/getDroppedFiles/index.ts:29`.

### Device capture
- `webcam`: photo, video+audio, video-only, audio-only modes; countdown, mirror, device picker, recording length, preferred MIME types, native camera on mobile. `webcam/src/Webcam.tsx:76-103`.
- `audio`: microphone recording with device picker. `audio/src/Audio.tsx`.
- `screen-capture`: screen video recording, plus screenshots (`enableScreenshots`). `screen-capture/src/ScreenCapture.tsx`.

### URL import
- `url`: user pastes a URL. Companion fetches metadata and downloads it. `url/src/Url.tsx`; server side `/url` in `companion/src/companion.js:124`.

### Remote providers via Companion
- Client plugins: `google-drive`, `dropbox`, `box`, `onedrive`, `instagram`, `facebook`, `zoom`, `unsplash` (search provider), `webdav` (simple auth, no OAuth).
- Server adapters: `companion/src/server/provider/{box,dropbox,facebook,google/drive,instagram/graph,onedrive,unsplash,webdav,zoom}`.
- Shared browsing UI in `provider-views`. It has a folder browser with breadcrumbs, search, pagination, and partial selection. The selection model is a `PartialTree` of file/folder nodes with `checked/unchecked/partial` status. `core/src/Uppy.ts:67-144`.
- `remote-sources` is a preset that installs all providers with shared `companionUrl`. `remote-sources/src/index.ts:55-63`.

### Google pickers
- `google-drive-picker` and `google-photos-picker` use Google's own client-side Picker API instead of Companion's browser. `provider-views/src/GooglePicker/googlePicker.ts:116-155`.
- They still need Companion to download the picked files, via `/google-picker`. `companion/src/server/controllers/googlePicker.js`.
- This avoids Google's restricted-scope app verification for full Drive access (inference from the design).

---

## 4. Processing

- `thumbnail-generator`: canvas thumbnails for images, EXIF rotation via `exifr`, configurable width/height, can block upload until done. Sets `file.preview`. `thumbnail-generator/src/index.ts:8,144-145,482`.
- `compressor`: pre-processor that recompresses images with `compressorjs` (`quality: 0.6`, `limit: 10`) and reports savings. `compressor/src/index.ts:7-28,162`.
- `image-editor`: crop, rotate, fine rotate, flip, zoom, aspect presets, using `cropperjs` 1.x. Replaces the file blob on save and emits `file-editor:complete`. `image-editor/src/ImageEditor.tsx:10,82-98`.
- `golden-retriever`: crash and refresh recovery.
  - Saves state and file metadata to `localStorage` (`golden-retriever/src/MetaDataStore.ts:67-81`).
  - Saves blobs to IndexedDB, and optionally to a Service Worker cache for files too large for IndexedDB (`IndexedDBStore.ts`, `ServiceWorkerStore.ts`).
  - Default expiry 24 hours. `golden-retriever/src/index.ts:40`.
  - Files whose blob is gone come back as "ghosts" (`isGhost: true`) that the user must re-add. `golden-retriever/src/index.ts:280-291`.
  - Resumes an interrupted batch at its saved pipeline `step` via `uppy.restore(uploadID)`. `core/src/Uppy.ts:2069`.

---

## 5. UI

### Dashboard (`orchestrator`)
- All-in-one UI, inline or modal. `dashboard/src/Dashboard.tsx`.
- Contains a source picker ("add files" panel listing acquirer plugins), file list with thumbnails, file card for editing meta (`metaFields`, with custom render), editor panel, status bar, and informer.
- Options include `inline`, `trigger`, `width/height`, `theme: light|dark|auto`, `note`, `metaFields`, `hide*Button` flags, `showProgressDetails`, `singleFileFullScreen`, `showNativePhotoCameraButton`, `autoOpen` (open the image editor on add), `closeAfterFinish`, `browserBackButtonClose`, `disableLocalFiles`, `doneButtonHandler`. Option keys from `dashboard/src/Dashboard.tsx`; theme at `:174,1177-1181`.
- Emits `dashboard:modal-open/closed`, `dashboard:show-panel/close-panel`, `dashboard:file-edit-start/complete`. `dashboard/src/Dashboard.tsx:47-52`.

### Small UI plugins
- `status-bar`: global progress, speed, ETA, and pause/resume/retry/cancel/upload buttons. States: waiting, preprocessing, uploading, postprocessing, complete, error. `status-bar/src/StatusBarStates.ts:2-7`.
- `progress-bar`: thin top bar. `progress-bar/src/ProgressBar.tsx`.
- `informer`: toast area for `state.info`. `informer/src/Informer.tsx`.

### Headless `@uppy/components` (0.1.0, new)
- Preact components: `Dropzone`, `FilesList`, `FilesGrid`, `Thumbnail`, `UploadButton`, `ProviderIcon`. `components/src/index.ts:2-13`.
- Framework-agnostic controllers: `createDropzone`, `createFileInput`, `createWebcamController`, `createScreenCaptureController`. Each returns a `{ subscribe, getSnapshot }` store plus prop getters such as `getVideoProps`, `getRecordButtonProps`, `getSubmitButtonProps`. `components/src/hooks/webcam.ts:13-33`.
- The webcam controller still needs `uppy.use(Webcam)` and reads the plugin's internal status. `components/src/hooks/webcam.ts:57-67`.
- `createUppyEventAdapter` builds a coarse status (`init|ready|uploading|paused|error|complete`) and progress from events. `components/src/uppyEventAdapter.ts`, `components/src/types.ts`.
- Styling uses Tailwind 4 with an `uppy` prefix and no preflight, plus imported plugin CSS. `components/src/input.css:1-15`.
- Framework wrappers are generated by `/home/merlijn/Code/uppy/bin/build-components.mjs`. The React wrappers render the Preact component into a `<div>` with `preact/compat`. `react/src/headless/generated/Dropzone.tsx:1-30`.

### Theming
- Classic plugins use SCSS compiled to CSS (`core/src/_variables.scss`). No CSS custom-property theme layer in the classic UI (grep for `var(--` finds only `utils/src/microtip.scss`).
- Customization means overriding `.uppy-*` classes or using the dashboard `theme` option.
- Full CDN bundle CSS is 92 KB minified (measured, `/home/merlijn/Code/uppy/packages/uppy/dist/uppy.min.css`).

---

## 6. Framework integrations

| Package | UI wrappers | State access | Headless hooks |
|---|---|---|---|
| `@uppy/react` 4.3.0 | `Dashboard`, `DashboardModal`, `DragDrop`, `FileInput`, `ProgressBar`, `StatusBar` | `useUppyState(uppy, selector)`, `useUppyEvent(uppy, event, cb)` | `useDropzone`, `useFileInput`, `useWebcam`, `useScreenCapture`, `UppyContextProvider` |
| `@uppy/vue` 2.2.0 | same set | none exported | same hooks + `UppyContextProvider` |
| `@uppy/svelte` 4.4.0 | same set (`.svelte`) | none exported | same hooks (Svelte 5 runes, `*.svelte.ts`) |
| `@uppy/angular` | Dashboard, DashboardModal, DragDrop, ProgressBar, StatusBar components | none | none |
| `@uppy/react-native` 0.6.1 | Expo file picker screens | none | none |

- `useUppyState` is `useSyncExternalStoreWithSelector` over `uppy.store`. `react/src/useUppyState.ts`.
- `useUppyEvent` returns the last event args and a `clear` function. `react/src/useUppyEvent.ts`.
- All component wrappers do the same thing: on mount `uppy.use(Plugin, props)`, on prop change `setOptions`, on unmount `removePlugin`. Vue `vue/src/useUppy.ts`; Angular `angular/projects/uppy/angular/src/lib/utils/wrapper.ts:8-56`.
- The user creates and owns the `Uppy` instance (usually `useState(() => new Uppy().use(...))`). Plugins are configured imperatively outside the component tree.
- React Native is effectively stale. It depends on `expo-document-picker@^10`, `expo-image-picker@^13`, and React up to 18. `react-native/package.json:23-33`.

---

## 7. Server side

### Companion (`@uppy/companion` 5.8.0)
- What it does: OAuth broker plus file proxy. It lists remote provider files, downloads the chosen ones server-side, and uploads them to your destination using tus, multipart form, or S3 multipart. It also signs S3 uploads and fetches URLs.
- Shipped as an Express app factory `companion.app(options)` and a WebSocket attach `companion.socket(server)`. `companion/src/companion.js:60-70`. Also a standalone server configured by ~79 `COMPANION_*` env vars. `companion/src/standalone/helper.js`.
- CommonJS, Express, `grant` for OAuth, optional Redis for multi-instance pub/sub and state. `companion/src/companion.js:101-109`, `companion/src/server/redis.js`.
- Routes (`companion/src/companion.js:123-146`):
  - `/s3/*` signing, `/url/*` import, `/google-picker/*`.
  - `/:provider/connect`, `/redirect`, `/callback`, `/refresh-token`, `/logout`, `/send-token`, `/preauth`, `/simple-auth`, `/deauthorization/callback`.
  - `/:provider/list/:id?`, `/search/:provider/list`, `/:provider/get/:id`, `/:provider/thumbnail/:id`.
- Provider interface: `list`, `download`, `thumbnail`, `size`, `refreshToken`, `simpleAuth`, `deauthorizationCallback`. `companion/src/server/provider/Provider.js:20-106`. Custom providers are supported via `customProviders`.
- Auth tokens are encrypted JWTs held by the client (localStorage) and sent back as headers, so Companion is mostly stateless. `companion/src/server/helpers/jwt.js`.
- Uploader: `companion/src/server/Uploader.js`. Protocols `multipart`, `s3-multipart`, `tus` (`:30-32`). Pause and resume are only supported for tus (`:183-200`). Progress goes to the browser over WebSocket.
- Required config: `secret`, `filePath` (writable temp dir), `server.host`, `corsOrigins`, and `uploadUrls` in production (SSRF guard). `companion/src/config/companion.js:64-117`. `streamingUpload: true` by default (`:23`).
- Operational cost: you run and secure a Node server, register OAuth apps with every provider, and add Redis to scale out.

### companion-client
- `RequestClient`: fetch wrapper with auth headers. `uploadRemoteFile` starts the server upload, then waits on a WebSocket for progress and completion, with `p-retry` (10 retries, special handling for 408/409/429/418/423) and a 5-minute socket inactivity timeout. `companion-client/src/RequestClient.ts:34-35,242-412`.
- `Provider`: OAuth via `window.open` popup and `postMessage` back, token storage, preauth for dynamic credentials. `companion-client/src/Provider.ts:141-262`.
- `SearchProvider`: for Unsplash-style search sources.

---

## 8. DX pain points (inferred)

Each item is my inference from the code unless marked measured.

- **Class plugins configured imperatively.** `new Uppy().use(A, opts).use(B, opts)`. Plugin identity is a string id and lookups are `getPlugin<T>('Webcam')` casts (`core/src/Uppy.ts:1900`). Framework wrappers have to mirror React/Vue lifecycles onto `use` / `removePlugin`.
- **Generics threaded by hand.** `M` and `B` must be repeated on `Uppy<M, B>` and every plugin. Plugin state is `Record<string, unknown>` (`core/src/Uppy.ts:219`). Plugin-specific fields and events rely on global `declare module` augmentation across eight packages. A global augmentation applies to every Uppy instance in the app.
- **Option types are complex unions.** aws-s3 unions three option shapes, one per signing mode (`aws-s3/src/index.ts:50-105`). The multipart mode is picked at runtime per file.
- **Event soup.** About 35 core events plus namespaced plugin events. Plugins coordinate through events, including callback-carrying events like `restore:get-data`. Control flow is hard to trace.
- **No explicit upload state machine.** Status is derived three different ways (section 1). The headless adapter treats any `error` event as global error state.
- **Pipeline is a flat array of untyped steps.** Steps get only `(fileIDs, uploadID)` and read and write global state. There is no typed per-step output (see the TODO at `core/src/Uppy.ts:2195-2196`).
- **Mutable `FileProgress` and many optional flags** (`isPaused?`, `isGhost`, `isRemote`, `error?`, `uploadComplete?`). Illegal combinations are representable. `utils/src/FileProgress.ts:15` has its own TODO about this.
- **Preact always ships.** `@uppy/core` depends on `preact` and `lodash` even for headless use (`core/package.json:25-34`). React headless components render Preact inside a div.
- **Bundle size, measured.** Full CDN bundle `uppy.min.js` is 573 KB raw and 173 KB gzip; CSS is 92 KB min. Modular imports are smaller, but core alone still pulls Preact.
- **Server story is split.** xhr needs your own endpoint with no helper. S3 without Companion means writing a `signRequest` endpoint that presigns every S3 operation yourself. Remote sources and URL import need Companion, which is a separate CommonJS Express server needing disk, Redis to scale, and per-provider OAuth apps.
- **Uploads are not typed end to end.** Response `B` is a cast of whatever `getResponseData` returns. Nothing ties client meta to server validation.
- **Resumability is uneven.** tus resumes natively. S3 multipart resumes only within a session or with golden-retriever. xhr never resumes. Companion pause works only for tus.
- **Legacy debris.** `TagFile` type whose comment says "We are not entirely sure what a tag file is" (`utils/src/UppyFile.ts:57-62`). Deprecated `allowMultipleUploads`. Mixed `.js` and `.ts` in utils.
- **Theming** is SCSS class overrides for the classic UI. Tailwind exists only in the new headless package.

---

## 9. Capability inventory

- [core] Add files programmatically from File, Blob, or descriptor objects.
- [core] Deterministic file ids with duplicate rejection.
- [core] Per-file and global metadata, with `setMeta` and `setFileMeta`.
- [core] Required metadata fields that block upload until filled.
- [core] Restrictions: min/max file size, max total size, min/max file count, allowed MIME types and extensions.
- [core] `onBeforeFileAdded` hook to transform or reject files.
- [core] `onBeforeUpload` hook to transform or cancel a batch.
- [core] Auto-proceed: start upload as soon as files are added.
- [core] Multiple upload batches, or lock after the first.
- [core] Upload batches with aggregated `successful` / `failed` results.
- [core] Pre-process, upload, and post-process pipeline with per-file processing progress.
- [core] Per-file and total progress, bytes, speed, and ETA.
- [core] Pause and resume per file and for all files.
- [core] Cancel per file and cancel all.
- [core] Retry per file, retry all, and implicit retry of failures on the next `upload()`.
- [core] Stalled upload detection.
- [core] Online and offline detection with toasts and `is-online`/`is-offline`/`back-online` events. No plugin auto-resumes on reconnect (grep finds no `back-online` consumer).
- [core] Typed event bus for the full lifecycle.
- [core] Pluggable state store (default, Redux, Redux devtools).
- [core] Capability flags (resumable, individual cancel, progress support).
- [core] User-facing info and error toasts with timeouts.
- [core] i18n with pluralization and 42 bundled locales.
- [core] Debug logger.
- [source] Native file input button.
- [source] Drag and drop zone UI.
- [source] Turn any DOM element into a drop target.
- [source] Folder drop and folder select with relative paths.
- [source] Paste files (Dashboard).
- [source] HTML form integration with submit-triggered upload and results written back.
- [source] Webcam photo capture with countdown and mirror.
- [source] Webcam video recording with or without audio, with device selection.
- [source] Native mobile camera capture.
- [source] Audio recording from the microphone.
- [source] Screen recording and screenshots.
- [source] Import from a URL through the server.
- [source] Google Drive browser via Companion.
- [source] Google Drive Picker (Google's own UI).
- [source] Google Photos Picker.
- [source] Dropbox.
- [source] Box.
- [source] OneDrive.
- [source] Instagram.
- [source] Facebook.
- [source] Zoom cloud recordings.
- [source] Unsplash search.
- [source] WebDAV with basic auth.
- [source] Remote folder browsing with breadcrumbs, search, pagination, and partial folder selection.
- [source] Restriction checks on remote files before selection.
- [source] Remote-sources preset to enable all providers at once.
- [upload] XHR upload with multipart form or raw body, custom headers, and per-file or bundled requests.
- [upload] Custom response parsing and retry predicate for XHR.
- [upload] tus resumable uploads with chunking and fingerprint resume.
- [upload] S3 presigned single PUT.
- [upload] S3 multipart with automatic part sizing and pause/resume via `listParts`.
- [upload] S3 signing via Companion, custom endpoints, or STS temporary credentials in the browser.
- [upload] Transloadit Assemblies for encoding pipelines with result events.
- [upload] Concurrency limits with adaptive rate limiting on 429.
- [upload] Configurable retry delays.
- [upload] Allowlist of which meta fields are sent to the server.
- [upload] Server-side transfer of remote files with WebSocket progress.
- [processing] Client-side thumbnails with EXIF orientation.
- [processing] Option to wait for thumbnails before upload.
- [processing] Client-side image compression.
- [processing] Image editor: crop, rotate, flip, zoom, aspect presets.
- [processing] Crash and refresh recovery with IndexedDB and Service Worker blob storage.
- [processing] Ghost files for recovered entries whose blob is lost.
- [processing] Resume an interrupted batch at its pipeline step.
- [ui] Dashboard, inline or modal.
- [ui] Dashboard source picker for all installed acquirers.
- [ui] File list and grid with thumbnails, sizes, and per-file actions.
- [ui] File card for editing metadata with custom field rendering.
- [ui] Light, dark, and auto themes.
- [ui] Status bar with progress, speed, ETA, and action buttons.
- [ui] Progress bar.
- [ui] Informer toasts.
- [ui] Link to uploaded file after finish.
- [ui] "Powered by Uppy" badge, can be hidden.
- [ui] Headless Preact components (Dropzone, FilesList, FilesGrid, Thumbnail, UploadButton, ProviderIcon).
- [ui] Headless controllers for dropzone, file input, webcam, and screen capture with prop getters.
- [ui] Tailwind-prefixed styles for headless components.
- [framework] React wrappers, `useUppyState`, `useUppyEvent`, and headless hooks.
- [framework] Vue wrappers and headless hooks.
- [framework] Svelte 5 wrappers and headless hooks.
- [framework] Angular component wrappers.
- [framework] React Native Expo picker (stale).
- [framework] CDN bundle exposing a global.
- [server] Companion Express middleware.
- [server] Companion standalone server driven by env vars.
- [server] OAuth broker with token refresh, logout, and deauthorization callbacks.
- [server] Dynamic per-request OAuth credentials (preauth).
- [server] Custom provider plugins.
- [server] Remote file listing, thumbnails, and download proxy.
- [server] Server-side upload to tus, multipart, or S3 multipart destinations.
- [server] S3 signing endpoints.
- [server] URL fetch endpoint with SSRF guards (`uploadUrls`, `allowLocalUrls`).
- [server] Redis for horizontal scaling.
- [server] Metrics endpoint.
