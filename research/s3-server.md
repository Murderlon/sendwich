# The S3 route

`s3Handler` (`packages/puppy/src/server/`) is puppy's one server piece. It runs in a TypeScript backend as one `POST` route, authorizes uploads to S3, and presigns them. It never receives bytes, stores nothing, and calls nothing, so it runs on serverless and edge runtimes. `s3Upload({ endpoint })` (`packages/puppy/src/client/s3-upload.ts`) is its client.

## Why it exists

`s3Upload({ sign })` asks the app to write a signing endpoint. A correct one must:

- authenticate the user;
- check every key the browser proposes;
- enforce sizes and types.

A URL presigned for `host` alone enforces neither size nor type, so most hand-written endpoints let a client store any object at any size. `s3Handler` is that endpoint written once. `sign` stays for backends in other languages and for browsers signing with STS credentials.

## Shape

Two JSON messages reach one route. `#protocol` (`packages/puppy/src/protocol/endpoint.ts`) defines both, and both ends parse them with the same schemas.

- **Start.** `{ type: "start", files: [{ name, size, type }], input? }`. The route:
  - parses each type to its bare media type;
  - checks `accept`, `maxSize` and `maxFiles`;
  - parses `input` with the optional Standard Schema;
  - runs `authorize` once for the batch.

  `authorize` returns `{ key }` or `{ deny }`. Each file gets `{ key, grant, partSize }`.
- **Sign.** `{ type: "sign", grant, operation, uploadId?, partNumber? }`. The route verifies the grant and presigns one operation on the granted key for 15 minutes. It answers `{ url, headers }`.

A grant is `base64url(JSON { key, size, type, partSize, expires })`, a dot, and an HMAC-SHA256 over `puppy-grant-v1`, the bucket endpoint and the payload, keyed by the route's `secret`. It is signed, not encrypted, so it carries nothing secret. Binding it to the bucket endpoint stops a grant sealed for one bucket from signing into another.

The grant is how S3 enforces the upload:

| Operation | Signed beside `host` | Limit |
| --- | --- | --- |
| `putObject` | `content-length` = size, `content-type` = type | refused over 5 GiB, pointing to multipart |
| `createMultipartUpload` | `content-type` | |
| `uploadPart` | `content-length` = that part's length | part number at most `ceil(size / partSize)` |
| `completeMultipartUpload`, `abortMultipartUpload` | nothing more | key from the grant |

A client holding a grant can therefore write at most the granted bytes, with the granted type, at the granted key. MinIO enforces this. `test/s3/s3-handler.test.ts` shows a PUT one byte long, one byte short, or with another content type refused with `SignatureDoesNotMatch`.

## Content type

The route signs the media type without parameters, and only when a MIME pattern in `accept` matches it. A file that `accept` takes only by extension, or that has no valid media type, is signed `application/octet-stream`. A route without `accept` signs the declared type.

Signing the claimed type as is was the original design. The first review broke it. `accept` compared a cut-down type, while the raw claim was signed, so `image/a,text/html` passed `image/*`, and browsers render a listed Content-Type as its last valid entry. That allowed stored HTML on an images-only route.

## Client side

The client's strategy seam (`packages/puppy/src/client/strategy.ts`) already matched this split:

- `prepare(batch)` runs once per batch and sends the start message;
- each file's plan signs one request at a time, so retry and multipart resume work unchanged.

A held file keeps its grant across retries. When the route refuses a grant with 403, the file forgets it, and `retry(id)` starts that file over with a new start message. The signed headers the route answers override the client's own, so the browser sends the content type the grant signed.

## Decisions and their alternatives

| Alternative | Why not |
| --- | --- |
| A builder and router keyed by upload name, as in uploadthing | Each upload kind gets its own route file, so the framework already routes by name. uploadthing's client reads restrictions from a GET config endpoint, which puppy removed in 087f854 so the store could admit files synchronously. A rules object both sides import carries the restrictions at runtime and in types. |
| A `target` option for storages other than S3 | puppy never receives bytes, so a tus server would be the app's own. A second target can get its own function. |
| Presign every request at start, with no grant | The route would have to call CreateMultipartUpload itself and presign up to 10,000 part URLs. Expired URLs would end long uploads, and retry could no longer resume. |
| Run authorize on every sign, with the key the client proposes | Authorization would become a key-prefix check, and auth would run once per part. Nothing would bind the size. |
| Derive the HMAC key from the S3 secret | Role credentials rotate, which would invalidate grants mid-upload. |
| Sign `If-None-Match: *` so a grant writes only once | Apps that overwrite a fixed key, such as `avatars/<user id>`, could no longer replace the object. The README says instead that a grant holder can rewrite its key until the grant expires. |

## What the route does not do

- **No upload-complete hook.** S3 does not call back. A later `onUploaded` would need the client to report completion and the route to check the object with a HEAD request.
- **No server piece for `httpUpload`.** Its receiver is the app's backend, in any language, which authenticates the request itself. A token minted by a TypeScript route would make puppy own a token format every language must verify. A JWT or the app's session already does that job.
