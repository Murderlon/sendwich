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
