# puppy

puppy uploads files from the browser over plain HTTP, to your own backend or straight to an S3 bucket. The backend can be written in any language. puppy handles the client side: restrictions, previews, transforms, progress, retries and cancel, plus headless bindings for React, Vue and Svelte. What the backend does with the file is up to it.

`s3Upload` sends files straight to S3-compatible storage through URLs presigned for each request, by your backend or in the browser from temporary credentials. puppy has no uploader for resumable tus uploads yet.

## Packages

| Import | What it gives you |
| --- | --- |
| `puppy/client` | `httpUpload` and `s3Upload`, each with the one-shot upload and the stateful uploader |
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

## Upload to S3

```ts
import { type S3SignedRequest, s3Upload } from "puppy/client";

const videos = s3Upload({
  accept: ["video/*"],
  maxSize: "5GB",
  sign: async (request, { signal }) => {
    const response = await fetch("/api/s3/sign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      signal,
    });
    return response.json() as Promise<S3SignedRequest>;
  },
});

const { completed } = await videos.upload(input.files);
```

`s3Upload` returns the same handle as `httpUpload`, and each complete file resolves to `{ key, location }`. It calls `sign` once for each S3 request, with an `S3Request` tagged on `operation`: `putObject`, `createMultipartUpload`, `uploadPart`, `completeMultipartUpload` or `abortMultipartUpload`. Each request carries the `key`, plus `contentType`, `uploadId` and `partNumber` where the operation needs them. The backend checks that the user may write `key`, presigns the operation with its S3 SDK, and returns `{ url, headers? }`. `headers` holds the headers it signed, and puppy sends them with the request.

`key` names the object from `{ file, input, meta }`. The default is `${uuid}/${file.name}`, and a file keeps its key across retries. Files above 100 MiB use a multipart upload. Set `multipart` to `true`, `false` or `(file) => boolean` to choose per file. Each part is 5 MiB, or a ten-thousandth of the file when that is larger, so no file needs more than 10,000 parts. The parts upload one after another. `accept`, `maxSize`, `maxFiles`, `messages` and `timeout` work as in `httpUpload`.

`s3Upload` makes 3 attempts by default. A failed file keeps its multipart upload open, so `retry` resumes from the first part it did not send. `cancel`, `remove`, `reset` and `destroy` abort the open upload. puppy does not support uploads with a POST policy, or resuming after a page reload.

### Sign in the browser

`signWithCredentials` presigns each request in the browser from temporary credentials, such as the ones STS `AssumeRole` returns:

```ts
import {
  type S3Credentials,
  s3Upload,
  signWithCredentials,
} from "puppy/client";

const videos = s3Upload({
  sign: signWithCredentials({
    endpoint: "https://my-bucket.s3.eu-west-1.amazonaws.com",
    region: "eu-west-1",
    credentials: async () => {
      const response = await fetch("/api/s3/credentials");
      return response.json() as Promise<S3Credentials>;
    },
  }),
});
```

`credentials` returns `{ accessKeyId, secretAccessKey, sessionToken?, expiration }`, with `expiration` as an ISO 8601 date. puppy reuses them until 5 minutes before `expiration`, then calls `credentials` again.

### Configure the bucket

The browser sends every request to the bucket itself, so the bucket needs CORS rules for your app's origin:

```json
[
  {
    "AllowedOrigins": ["https://app.example.com"],
    "AllowedMethods": ["PUT", "POST", "DELETE"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["ETag"]
  }
]
```

`PUT` sends a file or a part, `POST` creates and completes a multipart upload, and `DELETE` aborts one. Add each header your backend signs to `AllowedHeaders`. Multipart uploads read the `ETag` of every part, so they fail without `ExposeHeaders`.

Add a lifecycle rule with `AbortIncompleteMultipartUpload` to the bucket. The browser cannot abort every multipart upload it starts. A tab closed mid-upload leaves one open, and so does a cancel while the create request is in flight. S3 keeps the parts of an open upload, and bills for them, until something aborts it.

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

The `s3Upload` tests start MinIO on port 9002 with Docker Compose. `pnpm test` skips them unless you set `PUPPY_MINIO=1`. CI runs them in their own step, after the other tests:

```sh
PUPPY_MINIO=1 pnpm --filter puppy exec vitest run test/s3
```
