# puppy

puppy uploads files from the browser to your own backend over plain HTTP. The backend can be written in any language. puppy handles the client side: restrictions, previews, transforms, progress, retries and cancel, plus headless bindings for React, Vue and Svelte. What the backend does with the file is up to it.

Presigned uploads straight to S3-compatible storage and resumable tus uploads are planned as separate uploaders next to `httpUpload`.

## Packages

| Import | What it gives you |
| --- | --- |
| `puppy/client` | `httpUpload`, the one-shot upload and the stateful uploader |
| `puppy/dom` | `dropzone`, `fileInput` and `paste` for vanilla pages |
| `puppy/image` | `resizeImage`, a transform that resizes and compresses before upload |
| `@puppy/react`, `@puppy/vue` | `useUploader` and `useDropzone` |
| `@puppy/svelte` | `createUploader`, plus `dropzone` and `fileInput` actions |

## Upload some files

```ts
import { httpUpload } from "puppy/client";

const photos = httpUpload({
  url: "https://api.example.com/photos",
  accept: ["image/*"],
  maxSize: "8MB",
  maxFiles: 10,
  headers: async ({ idempotencyKey }) => ({
    authorization: `Bearer ${await getToken()}`,
    "idempotency-key": idempotencyKey,
  }),
  result: (response) => response.json() as Promise<{ id: string }>,
});

const { completed, failed, rejections } = await photos.upload(input.files);
```

Each file is one request. The default is a multipart `POST` with the file in the `file` field. `body: "raw"` sends the file alone as the body, `method` picks `PUT` or `PATCH`, and `fields` adds form fields per file. `headers` runs before every attempt. `idempotencyKey` stays the same for one file across retries, so the backend can recognize a repeat.

`accept`, `maxSize` and `maxFiles` are checked in the browser before anything is sent. They save a request but do not protect anything: the backend must check them again. puppy sets no limits unless you declare them.

## A stateful uploader in React

```tsx
import { useDropzone, useUploader } from "@puppy/react";
import { httpUpload } from "puppy/client";
import { resizeImage } from "puppy/image";

const avatar = httpUpload({
  url: "/api/avatar",
  accept: ["image/*"],
  maxFiles: 1,
});

export const AvatarField = () => {
  const uploader = useUploader(avatar, {
    autoUpload: true,
    preview: true,
    transform: resizeImage({ format: "webp", maxWidth: 512, maxHeight: 512 }),
  });
  const dz = useDropzone(uploader, { paste: true });
  const [file] = uploader.files;

  return (
    <div {...dz.rootProps}>
      <input {...dz.inputProps} />
      {file?.status === "uploading" && (
        <progress value={file.progress.percent} max={100} />
      )}
      {file?.status === "failed" && (
        <button onClick={() => uploader.retry(file.id)}>Retry</button>
      )}
      {uploader.rejections.map((r) => (
        <p key={r.id} role="alert">
          {r.message}
        </p>
      ))}
    </div>
  );
};
```

Each file in `uploader.files` has a `status`: `idle`, `preparing`, `queued`, `uploading`, `complete`, `failed` or `canceled`. A complete file carries the `result` your `result` option read from the response. Without a `result` option it is the parsed JSON body, or the body text when it is not JSON.

## Errors

A failed file carries `error: { code, message, retryable }`. The backend's status code picks the code:

| Status   | `code`                                           | Retried |
| -------- | ------------------------------------------------ | ------- |
| 400, 422 | `bad_input`, with the parsed JSON body as `data` | no      |
| 401, 403 | `forbidden`, with the parsed JSON body as `data` | no      |
| 408      | `timeout`                                        | yes     |
| 413      | `too_large`                                      | no      |
| 415      | `invalid_type`                                   | no      |
| 429, 5xx | `server`                                         | yes     |
| other    | `server`                                         | no      |

A lost connection is `network`, and a transform that throws is `transform`. Uploads make one attempt by default. Set `retry: { attempts: 3 }` on the uploader to retry the codes marked yes, with exponential backoff from one second.

## Working on puppy

Read `AGENTS.md` first. The gate is `pnpm check && pnpm test && pnpm build`. The playgrounds in `examples/` each pair a binding with a minimal receiver in the same framework.
