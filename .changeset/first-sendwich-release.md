---
"sendwich": minor
---

First release of sendwich. It uploads files from the browser to your own backend over HTTP, straight to an S3 bucket through presigned URLs, or to a tus server, with restrictions, previews, transforms, progress, retries, pause and cancel. `sendwich/client` holds `httpUpload`, `s3Upload` and `tusUpload`, `sendwich/server` holds the `s3Handler` route, `sendwich/dom` and `sendwich/image` hold the vanilla dropzone and the image transform, and `sendwich/react`, `sendwich/vue` and `sendwich/svelte` hold the `useUploader` and `useDropzone` bindings.

A dropzone with `paste: true` stays in the tab order even with `noClick: true`: a click on its background or a Tab to it gives it focus, so a paste lands there. `noClick` still leaves opening the picker to your own Browse button.

Each file in the uploader carries `editable`: `false` while it is `queued` or `uploading`, when `setMeta` ignores an edit, and `true` otherwise. Bind it to a caption field's `disabled` instead of listing statuses.

When your own route refuses an `httpUpload` with a JSON body of `{ deny: "…" }`, the user sees that text. `errorMessage` still takes precedence.
