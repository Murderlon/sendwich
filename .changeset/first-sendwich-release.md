---
"sendwich": minor
---

First release of sendwich. It uploads files from the browser to your own backend over HTTP, straight to an S3 bucket through presigned URLs, or to a tus server, with restrictions, previews, transforms, progress, retries, pause and cancel. `sendwich/client` holds `httpUpload`, `s3Upload` and `tusUpload`, `sendwich/server` holds the `s3Handler` route, `sendwich/dom` and `sendwich/image` hold the vanilla dropzone and the image transform, and `sendwich/react`, `sendwich/vue` and `sendwich/svelte` hold the `useUploader` and `useDropzone` bindings. With a transform, `maxSize` limits both the picked file and the transformed one unless `source.maxSize` sets its own limit for the picked file. `fileCheck` in `sendwich/server` checks a file against the same `accept` and `maxSize` rules in your own route.
