# Client: framework-free core and vanilla JS

## One typed client per app, safe to import during SSR

```ts
// lib/upload.ts
import { createClient } from "puppy/client"
import type { UploadRouter } from "~/server/uploads"     // type-only import, no server code ships

export const upload = createClient<UploadRouter>({
  url: "/api/upload",                                    // default
  headers: async () => ({ authorization: `Bearer ${await getToken()}` }),  // or a static object. Sent on the config GET and authorize POST, never on the PUT
  messages: {                                            // partial overrides, typed per rejection reason
    size: ({ file, maxSize }) => `${file.name} is larger than ${formatBytes(maxSize)}`,
    type: ({ file }) => `${file.name} isn't a supported file type`,
  },
})
```

Routes are properties. Cmd-click `upload.avatar` jumps to the server route. Nothing touches `window` until an uploader is created in the browser.

## One-shot: upload these files, give me results

```ts
const { completed, failed, error } = await upload.attachments.upload(fileList, {   // File, or { file, relativePath } from a folder drop
  input: { ticketId },                                 // required: route declared `input`
  meta: (file) => ({ caption: file.name }),            // typed from the route's meta (InferInput)
  onProgress: ({ percent }) => (bar.value = percent),
  signal: controller.signal,
})
completed[0].result.attachmentId                      // typed from onUploaded's return
completed[0].ref                                      // signed ref for forms
```

## Stateful uploader: a list the user builds up

```ts
import { resizeImage } from "puppy/image"

const uploader = upload.attachments.uploader({
  config: serverConfig?.attachments,                   // from routeConfig() via SSR. Otherwise fetched when created
  input: () => ({ ticketId: currentTicketId() }),      // read at upload time
  autoUpload: false,
  concurrency: 3,
  retry: { attempts: 3 },                              // network, timeout and 5xx only, exponential delay from 1 s
  preview: true,                                       // object URLs, or { size: 320 } for downscaled thumbnails
  transform: resizeImage({ maxWidth: 2048, format: "webp" }),
  sourceAccept: ["image/jpeg", "image/png", "image/heic", "application/pdf"],  // what the picker offers, as snapshot.accept. Default: route accept
  onBeforeAdd: (file) => (file.name.startsWith(".") ? false : file),
  onBeforeUpload: async ({ files, input, signal }) => {        // last chance to cancel the batch
    if (files.length > 5 && !(await confirmDialog(signal))) return false
  },
  onFileComplete: (file) => toast(`${file.name} uploaded`),
})

uploader.add(input.files)          // count checked now. transform runs, then type + size checked on the result
uploader.subscribe((snap) => render(snap))
uploader.getSnapshot()             // { config, accept, files, rejections, error, status, progress, refs }

uploader.setMeta(fileId, { caption: "Invoice" })
uploader.remove(fileId)
uploader.retry(fileId)             // or retry() for all retryable failures
uploader.cancel(fileId)            // or cancel() for all
uploader.dismissRejection(id)      // or dismissRejection() for all
const { completed, failed, error } = await uploader.upload()
uploader.reset()
uploader.destroy()                 // revokes preview URLs, aborts in-flight requests
```

With `maxFiles: 1`, `add()` replaces the current file instead of rejecting with `count`. That's the avatar case.

## Standalone uploads: any backend, no puppy server

`httpUpload` builds a handle with the same `upload` and `uploader` as `upload.<route>`, for a backend that is not a puppy router. Each file is one request to `url`. There is no config GET and no authorize POST.

```ts
import { httpUpload } from "puppy/client"

export const photos = httpUpload<Photo, { caption?: string }, { albumId: string }>({
  url: "https://api.example.com/photos",
  headers: async () => ({ authorization: `Bearer ${await auth.token()}` }),   // run on every attempt
  fields: ({ input, meta }) => ({ albumId: input.albumId, caption: meta.caption ?? "" }),  // run once per batch, frozen across retries
  accept: ["image/*", ".heic"],
  maxSize: "20MB",
  maxFiles: 10,
  result: async (response) => Photo.parse(await response.json()),
})

const { completed } = await photos.upload(files, { input: { albumId } })
completed[0].result.id                                 // typed from result
completed[0].key                                       // null: the backend owns identity, so it belongs in result
```

| Option | Default | Notes |
| --- | --- | --- |
| `url` | required | Resolved against the page in the browser. Absolute outside it. |
| `method` | `"POST"` | `"PUT"` and `"PATCH"` too. |
| `body` | `"multipart"` | `"raw"` sends the file alone with its type as `Content-Type`. `field` and `fields` are a type error with it. |
| `field` | `"file"` | The multipart part that carries the file. `fields` come first, then the file. |
| `fields` | none | `({ file, input, meta, signal }) => Record<string, string>`. Input and meta are never sent unless `fields` sends them. |
| `headers` | none | An object, or a function of the same context that may return a Promise. A refreshed token reaches retries. |
| `accept`, `maxSize`, `maxFiles` | no limits | `p.route`'s vocabulary: exact MIME without parameters, `type/*`, `*/*`, and `.ext` matched case-insensitively against the name. A file with no type matches only `.ext` or `*/*`. |
| `credentials` | `"same-origin"` | `"include"` sends cookies cross-origin. `"omit"` on the page's own origin goes through `fetch`, which reports no upload progress. |
| `timeout` | off | Milliseconds with nothing moving, upload progress included, before the attempt fails `timeout`. |
| `result` | JSON, else text, else null | `(response: Response) => Result`. Required whenever `Result` is declared. If it throws, the file fails `server`, not retryable. |
| `errorMessage` | `json.message`, `json.error`, else a sentence naming the status and URL | `(response: Response) => string \| undefined`. |
| `messages` | puppy's wording | Partial overrides for rejection messages, as on `createClient`. |

Options are checked once when `httpUpload` runs. A bad option throws a `TypeError`, as `p.route` does.

A refused request maps onto the error codes the bindings already render:

| Reply | Code | Retryable |
| --- | --- | --- |
| No answer: network or CORS | `network` | yes |
| `timeout` elapsed, 408 | `timeout` | yes |
| 400, 422 | `bad_input`, `data` is the JSON body or null | no |
| 401, 403 | `forbidden`, `data` as above | no |
| 413 | `too_large`, no hint | no |
| 415 | `invalid_type` | no |
| 429, 5xx | `server` | yes |
| Any other non-2xx | `server` | no |

Messages name the endpoint's origin and path, never its query string or a header value.

A plain POST whose answer is lost may still have stored the file, so a standalone uploader makes one attempt. `uploader({ retry: { attempts: 3 } })` turns on retries once the backend tolerates a repeat. `headers` and `fields` receive `idempotencyKey`, one random key per file that stays the same on every automatic and manual retry, so a backend that deduplicates can be sent it:

```ts
httpUpload({
  url,
  headers: ({ idempotencyKey }) => ({ "Idempotency-Key": idempotencyKey }),
})
```

A cross-origin backend must allow every header you send in its CORS preflight, or every upload fails `network`.

Standalone files are typed `"unverified"`: `CompletedFile<Result, Meta, "unverified">` has `key`, `ref` and `url` null, `snapshot.refs` stays empty, and `forbidden` and `bad_input` carry `data: unknown`. The bindings take the handle as they take `upload.<route>`, and React's server render reads `photos.config` for `accept` and `multiple`. Restrictions on a standalone handle only give early feedback. The backend checks them again.

## Vanilla DOM bindings

```ts
import { dropzone, fileInput, paste } from "puppy/dom"

const cleanups = [
  dropzone(document.querySelector("#drop")!, uploader),   // role=button, tabindex, Enter/Space opens picker, data-state
  fileInput(document.querySelector("#pick")!, uploader),  // accept from snapshot.accept, multiple from config.maxFiles
  paste(document, uploader),
]

uploader.subscribe(({ files }) => {
  list.replaceChildren(...files.map((f) => {
    const li = document.createElement("li")
    li.dataset.state = f.status                        // style with [data-state="failed"]
    li.textContent = f.status === "uploading" ? `${f.name} ${f.progress.percent}%` : f.name
    return li
  }))
})
```

`dropzone(el, uploader, { paste: true })` attaches the dropzone's own paste handler to the document instead: it adds clipboard files the same way, but not while the dropzone is `disabled`. `paste: true` means this in every binding.

The same dropzone contract holds in every binding:

```ts
root (default)            → role="button", tabIndex=0, click or Enter/Space opens the picker, data-state="idle|dragging|disabled"
                            only for roots with no interactive children (ARIA buttons hide their children's roles)
root ({ noClick: true })  → drop target only, no role or tabIndex. Render your own <button onClick={open}> inside
file input                → tabIndex=-1, visually hidden but focusable, so the browser's `required` bubble still works
```

**Pros**
- One `createClient<UploadRouter>()` serves every framework binding, so there are no `generateReactHelpers` / `generateVueHelpers` per framework.
- `upload.avatar` is a real property, so go-to-definition works without uploadthing's `routeRegistry` callback.
- Two levels. `upload()` covers "send these files" and `uploader()` covers a list with retry, remove and previews.
- Type and size are checked on the transformed file, so a JPEG converted to WebP passes a WebP-only route, and a 12 MB photo resized to 900 KB passes a 4 MB limit.
- Limits are declared once on the server. SSR passes them in, otherwise one cached GET fetches them when the uploader is created, not on first add.
- Messages, rejections and batch errors are all structured and overridable.

**Cons**
- A proxy-based client reserves names, so routes can't be called `then` or start with `$`.
- `meta` can't be validated on the client (the schema lives on the server). A bad caption fails at authorize as `bad_input`.
- `sourceAccept` vs route `accept` is a subtle distinction, needed only when `transform` changes formats. The client resolves it once into `snapshot.accept`, so `puppy/dom` and the bindings never repeat the rule.

**Alternatives**
- `upload("attachments", files)` with string route names. No proxy magic, but no go-to-definition.
- Config on the client (`createClient({ config })`) per app. Codex proposed it, and it needs a `useState`-created client in each framework, which loses the importable singleton.
- One global uploader for the whole app (uppy's model). Simpler for a dashboard, worse for pages with several independent fields.
