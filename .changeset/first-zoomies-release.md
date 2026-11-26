---
"zoomies": minor
---

First release of zoomies. It uploads files from the browser to your own backend over HTTP, straight to an S3 bucket through presigned URLs, or to a tus server, with restrictions, previews, transforms, progress, retries, pause and cancel. `zoomies/client` holds `httpUpload`, `s3Upload` and `tusUpload`, `zoomies/server` holds the `s3Handler` route, `zoomies/dom` and `zoomies/image` hold the vanilla dropzone and the image transform, and `zoomies/react`, `zoomies/vue` and `zoomies/svelte` hold the `useUploader` and `useDropzone` bindings.
