# sendwich

sendwich uploads files from the browser to your own backend over plain HTTP, straight to an S3 bucket through presigned URLs, or to a tus server. It handles the client side: restrictions, previews, transforms, progress, retries, pause and cancel. It has headless bindings for React, Vue and Svelte. Each entry is a subpath of this one package, and React, Vue and Svelte are optional peer dependencies, so install only the framework you use.

| Import | What it gives you |
| --- | --- |
| `sendwich/client` | `httpUpload`, `s3Upload` and `tusUpload`, each with the one-shot upload and the stateful uploader |
| `sendwich/server` | `s3Handler`, the route that authorizes S3 uploads and presigns them, and `fileCheck`, which checks a file against the same rules in your own route |
| `sendwich/dom` | `dropzone`, `fileInput` and `paste` for vanilla pages |
| `sendwich/image` | `resizeImage`, a transform that resizes and compresses before upload |
| `sendwich/react`, `sendwich/vue`, `sendwich/svelte` | `useUploader` and `useDropzone` |

Read the [README on GitHub](https://github.com/Murderlon/sendwich#readme) for usage, options, errors and the backend side.
