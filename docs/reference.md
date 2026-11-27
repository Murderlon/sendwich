# sendwich reference

The full behavior of every option. For a quick start, read the [README](../README.md).

sendwich uploads files from the browser over plain HTTP, to your own backend or straight to an S3 bucket. The backend can be written in any language. sendwich handles the client side: restrictions, previews, transforms, progress, retries, pause and cancel, plus headless bindings for React, Vue and Svelte. What the backend does with the file is up to it.

`s3Upload` sends files straight to S3-compatible storage through URLs presigned for each request. In a TypeScript backend, `s3Handler` from `sendwich/server` is the route that authorizes the upload and presigns it. A backend in another language presigns with its own S3 SDK. `tusUpload` sends files to a tus server, and resumes them after a pause, a cancel or a page reload.

## Entries

| Import | What it gives you |
| --- | --- |
| `sendwich/client` | `httpUpload`, `s3Upload` and `tusUpload`, each with the one-shot upload and the stateful uploader |
| `sendwich/server` | `s3Handler`, the route that authorizes S3 uploads and presigns them |
| `sendwich/dom` | `dropzone`, `fileInput` and `paste` for vanilla pages |
| `sendwich/image` | `resizeImage`, a transform that resizes and compresses before upload |
| `sendwich/react`, `sendwich/vue`, `sendwich/svelte` | `useUploader` and `useDropzone` |

## Upload some files

```ts
import { httpUpload } from "sendwich/client";

const photos = httpUpload<{ id: string }>({
  url: "https://api.example.com/photos",
  accept: ["image/*"],
  maxSize: "8MB",
  maxFiles: 10,
  headers: async ({ idempotencyKey }) => ({
    authorization: `Bearer ${await getToken()}`,
    "idempotency-key": idempotencyKey,
  }),
});

const { completed, failed, rejections } = await photos.upload(input.files);
```

Each file is one request. The default is a multipart `POST` with the file in the `file` field. `body: "raw"` sends the file alone as the body, `method` picks `PUT` or `PATCH`, and `fields` adds form fields per file. `url` is a string, or a function of the file's context that returns its URL, such as ``({ file }) => `/api/files/${encodeURIComponent(file.name)}` ``. `url`, `fields` and `headers` may return a promise, and run before every attempt. When one of them throws, that file fails with a `server` error. `idempotencyKey` stays the same for one file across retries, so the backend can recognize a repeat.

A complete file's `result` is what the backend answered: the parsed JSON body, the text when the body is not JSON, or `null` when it is empty. `httpUpload<{ id: string }>` states its type. sendwich does not check that type at runtime, so parse `result` where you use it if the backend may answer something else.

`httpUpload<Result, Meta, Input>` takes the result, meta and input types in that order. To type the input of a handle whose files take no meta, pass `NoMeta` from `sendwich/client` as the meta type, as in `httpUpload<{ id: string }, NoMeta, { albumId: string }>`.

`upload` resolves with every file it took in exactly one of `completed`, `failed` and `canceled`, and lists the files it refused before sending in `rejections`. Each entry of the three lists carries `file`, the `File` you passed, or the `file` of a `{ file, relativePath }`, so a script can match each result to its input. Pass `signal` to stop a batch. An abort cancels the files that still wait or upload, and `upload` resolves. A file whose answer arrived before the abort stays in `completed`, so record it or clean it up. A file the backend stored after the abort, or whose answer had not arrived yet, is in `canceled`, so the backend should expire objects nothing recorded.

A file that matches one already listed, or an earlier one of the same call, on `name`, `size`, `lastModified` and folder path, gets a `duplicate` rejection: "photo.png is already in the list." A canceled file does not count as listed. With `maxFiles: 1` an accepted pick replaces the listed file, so picking the same file again, for example after it failed, replaces it, and only a match within the same call counts. A pick that is refused leaves the listed file in place. The check runs before `onBeforeAdd`, again when the hook resolves, and before any transform. `messages` rewords any rejection, keyed by its `reason`: `type`, `size`, `count` or `duplicate`.

`maxSize` is a byte count, such as `8000000`, or a size such as `"8MB"`, `"1.5GiB"` or `"512KiB"`. A size is a number in plain digits, then one of `B`, `KB`, `MB`, `GB`, `KiB`, `MiB` and `GiB` with no space between. Its decimal part may start with at most two zeros, and it must come to a whole number of bytes. `"8 MB"` fails to typecheck, and so does a size built in a template such as `` `${n}MB` ``, so pass a computed size as a byte count, such as `n * 1_000_000`. A `type/*` wildcard in `accept` never matches a type browsers run script in, so `image/*` refuses an SVG. [What the route enforces](#what-the-route-enforces) lists those types. `accept`, `maxSize` and `maxFiles` are checked in the browser before anything is sent. They save a request but do not protect anything: the backend must check them again. sendwich sets no limits unless you declare them.

sendwich has no server piece for `httpUpload`. The receiver is your backend, in any language, and it authenticates the request itself. When that backend is not the app that served the page, send the user's token from `headers`, as above.

## Upload to S3

`s3Handler` runs in your app's backend as one `POST` route. It checks each batch against your rules, asks your `authorize` function who may upload and under which key, and presigns every S3 request the browser then makes. When S3 has the bytes, the route checks the object and calls your `onUploaded` function, which records it. It stores nothing itself. It sends S3 two kinds of request: one to create each multipart upload, and one `HEAD` each time it checks a finished upload. It runs on serverless and edge runtimes.

Put the rules in a module both sides import:

```ts
export const avatarRules = {
  accept: ["image/*"],
  maxFiles: 1,
  maxSize: "4MB",
} as const;
```

Build the handler in a module of its own, so the route can mount it and the client can import its type:

```ts
import { s3Handler } from "sendwich/server";

export const avatars = s3Handler({
  ...avatarRules,
  name: "avatars",
  bucket: {
    endpoint: "https://my-bucket.s3.eu-west-1.amazonaws.com",
    region: "eu-west-1",
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    },
  },
  secret: process.env.SENDWICH_SECRET,
  authorize: async ({ files, input, request }) => {
    const user = await currentUser();
    if (!user) return { deny: "Sign in to upload an avatar." };
    return {
      owner: user.id,
      key: () => `avatars/${user.id}/${crypto.randomUUID()}`,
    };
  },
  onUploaded: async ({ object, owner, url }) => {
    await db.users.update(owner, { avatar: object.key });
    return { url: await url(object.key) };
  },
});
```

Mount the route. This one is a Next route handler:

```ts
export const POST = (request: Request) => avatars(request);
```

The route reads at most 16 MiB of the request body. `s3Upload` sends every file of a batch in one request, so only a batch of tens of thousands of files, or thousands with large meta, comes near that. It stops reading a larger body and answers `413` with a refusal before `authorize` runs.

The route is a fetch handler, `(request, context) => Promise<Response>`, so Next, Hono, Bun and other fetch-style frameworks mount it directly. `node:http` and Express pass `(req, res)` rather than a `Request`, so they need a fetch adapter.

Point `s3Upload` at it, and pass the handler's type. A type-only import ships no server code to the browser:

```ts
import { s3Upload } from "sendwich/client";

import type { avatars } from "./avatar-uploads";

export const avatar = s3Upload<typeof avatars>({
  ...avatarRules,
  endpoint: "/api/uploads/avatar",
});
```

Each complete file's `result` is then what `onUploaded` returned, typed from the hook:

```tsx
if (file?.status === "complete") {
  return <img src={file.result.url} alt="" />;
}
```

`s3Upload<typeof avatars>` takes a file's `meta` type from the route's `meta` schema. A schema that accepts any value, such as `Schema.Unknown`, lets `meta` hold any value. On a route without one, a file takes no meta, because the route ignores the meta it receives. The route is the only type argument of an endpoint, so `s3Upload<Caption>({ endpoint })` and `s3Upload<typeof avatars, Caption>({ endpoint })` fail to typecheck.

`authorize` runs once per batch with the files, the batch `input`, and the `Request`. Each file is a `ClaimedFile`: its `name`, `size` and `type`, its `relativePath`, and its `meta`. `relativePath` is the file's path inside a dropped or picked folder, such as `"trip/day-1/photo.jpg"`, or `null` for a file added on its own. The route refuses a path with a leading `/`, an empty, `.` or `..` segment, or more than 1024 characters, each Unicode code point counted once. It also refuses a `name` or `relativePath` that holds a lone UTF-16 surrogate, because no URL can carry one. `s3Upload` never sends such a path. When an app adds `{ file, relativePath }` with an empty `relativePath`, or one these rules refuse, the browser sets it to `null`, and the file uploads without its folder. `meta` is the parsed meta on a route with a `meta` schema, and `undefined` on a route without one. `authorize` returns `{ owner, key }` or `{ deny }`. `owner` names the user who uploads, such as their id, and `key` is a function that takes each `ClaimedFile` and names its object. When `key` returns an empty key, a key with a `.` or `..` segment, or a key with a lone surrogate, the route throws a `TypeError` before it grants any file. `deny` is the message the browser shows as a `forbidden` error. Anything `authorize` throws reaches your framework unchanged. A route that gets its session from the framework passes it as the handler's second argument, and `authorize` receives it as its second argument. In SvelteKit that is `({ request, locals }) => avatars(request, locals)`. In Nuxt, pass what your server middleware put on `event.context`.

`input` takes a Standard Schema, such as a Zod, Valibot or Effect schema. The route parses `input` with it before `authorize` runs and refuses input that does not match with `bad_input`. `authorize` receives the parsed value, and `s3Upload<typeof avatars>` takes the input the schema accepts before it parses. A field that parses a number from a string takes a string in the browser.

`meta` takes a Standard Schema too, and the route parses each file's meta with it. The route refuses meta that does not match, or that is more than 4096 bytes of JSON, with `bad_input`, before `authorize` runs. A refused meta or input fails each file with the message "Some details for this upload are missing or not valid." Its `data` holds `issues`, a list of `{ file, path, message }` that covers every file whose meta the route refused, so the app can mark each field to fix. `file` is the file's name for a meta issue and `null` for an input issue, and `path` leads to the value inside the meta or the input. `authorize`, `key` and `onUploaded` receive the parsed meta, and `s3Upload<typeof avatars>` types each file's meta as what the schema accepts. The route seals the meta the browser sent into the file's grant, so keep secrets out of it. Before `onUploaded`, the route parses that meta again. A grant whose meta no longer matches, for example after you deploy a new schema, gets `403 forbidden`, and `retry` starts the file over.

The uploader's `meta` option sets each file's meta when it is added, as in `uploader({ meta: (file) => ({ caption: file.name }) })`, so a batch that `autoUpload` starts carries it. A one-shot `upload(files, { meta })` does the same for its batch. The browser reads each file's meta when its batch starts. So `setMeta` changes nothing on a `queued` or `uploading` file, or on an id the uploader does not hold. Meta or input that JSON cannot carry, such as a `BigInt`, fails the batch with a `server` error before any request, and the message names each file whose meta it could not send.

`headers` and `credentials` authenticate the browser's requests to the route, as in `httpUpload`:

```ts
export const avatar = s3Upload<typeof avatars>({
  endpoint: "https://api.example.com/uploads/avatar",
  headers: async () => ({ authorization: `Bearer ${await getToken()}` }),
  credentials: "include",
});
```

`headers` is a record, or a function of `{ signal }` that returns one. The function runs before every request to the route: the start of each batch, and each open, sign and confirm request. `credentials` defaults to `"same-origin"`. Set it to `"include"` to send cookies to a route on another origin. Neither option reaches S3, which gets only the presigned headers and no credentials.

`name` names the route, such as `"avatars"`. Give each route its own. The route seals its name into every grant, so a grant from one route never runs the `onUploaded` of another or passes its `verify`.

`secret` signs the grants the route hands out. Use at least 32 random bytes, such as the output of `openssl rand -base64 32`. `bucket.endpoint` is the bucket's own URL, either its virtual-hosted name or the service URL with the bucket as the first path segment. `credentials` may also be a function, which the route calls before each signature, for credentials that rotate.

### Record each upload in onUploaded

`onUploaded` runs once S3 holds a file's bytes. The browser asks the route to confirm the file. The route checks the grant, sends S3 one `HEAD` request for the key, and calls `onUploaded` only when the stored object has the size and type of the grant. The hook receives:

- `object`: the stored `{ key, size, type, etag }`. `etag` is the `ETag` header S3 answered to the `HEAD`, quotes included. Save it to tell later whether the bytes changed, as [What the route enforces](#what-the-route-enforces) describes.
- `owner`: the `owner` that `authorize` returned for the batch, read from the grant.
- `request`: the confirming `Request`.
- `url`: the handler's `url` function, described in [Read a private object](#read-a-private-object). Call this one inside the hook. A handler that calls its own `url` in its initializer fails to typecheck with TS7022.
- `meta`: the file's meta, parsed by the route's `meta` schema from the copy in the grant, or `undefined` on a route without one.

The handler's second argument reaches the hook as its second argument, as it reaches `authorize`. Type it by annotating that parameter, as in `({ owner }, { user }: Locals) => ...`. Passing type arguments to `s3Handler` stops TypeScript from reading the type of `result` from the hook. The route answers what the hook returns, so return a value that `JSON.stringify` keeps: plain objects, arrays, strings, numbers, booleans and `null`. `result` has the type of that JSON, so a `Date` the hook returns is a string in the browser. The hook's return value is all the browser gets, so return `object.key` if the page needs it. A hook that returns nothing leaves `result` undefined. A route without `onUploaded` sends no confirm request, and its files resolve to `{ key, token }`.

Write the hook so that a second call with the same `object.key` changes nothing, for example an upsert keyed on the key. The browser keeps the file's grant for 24 hours and can send the confirm request again with it, after a lost answer or on purpose.

The hook does not run when the browser closes after S3 stores the bytes and before it confirms them. Such an object stays in the bucket with no record. Delete those objects with a job that lists the prefix and compares it with your records.

In a form, the record does not exist yet when the upload finishes. Leave `onUploaded` out and call `verify` when the form is submitted, as [Verify a token without a hook](#verify-a-token-without-a-hook) describes. Use the hook only if a file may attach to one record at most, or if you want to find abandoned uploads in your own tables. Have it insert a file row that no record owns yet and return its id. The form submits the id, and the form's handler attaches the row. That handler must check the row's owner, because nothing else does.

When the route refuses to confirm a file, the browser acts on the refusal:

- An invalid or expired grant answers `403 forbidden`. The file fails, and `retry` starts it over with a new grant.
- S3 holds no object, or another size or type, at the key. The file fails with the retryable `server` code, and the next attempt starts it over with a new grant.
- `onUploaded` throws. The route's promise rejects with that error, so your framework logs it and answers 500. The file fails with the retryable `server` code, and the next attempt sends only the confirm request, not the bytes.

### What the route enforces

The route refuses a batch that breaks `accept`, `maxSize` or `maxFiles`. It also refuses, with `bad_input`, a batch in which `key` names two files the same key, because the second upload would overwrite the first. The refusal's `detail` names both files and the key. Two files called `photo.jpg` from different folders collide when `key` uses only the name, so include `relativePath` or a random id in the key. The route grants no file of a refused batch. For each file it accepts, it answers a grant, which holds the key, the owner, the size, the content type, the part size and, on a route with a `meta` schema, the file's meta. The grant is signed with `secret` and valid for 24 hours. The grant is signed, not encrypted, so the browser can read the owner and the meta. Use an id for `owner`, never a secret. Every later request from the browser carries the grant, and the route presigns it on the granted key with `Content-Length` and `Content-Type` signed, for 15 minutes or until the grant expires, whichever comes first. S3 refuses a body of any other length or type, and the route refuses a part number past the granted size. The route creates each multipart upload itself and answers a grant that names it, so parts, completion and abort are signed only for that upload. An earlier upload on the same key cannot be finished under a later grant.

The signed type is the file's media type without parameters when `accept` names that type exactly. A type matched by a wildcard such as `image/*`, or taken by a route without `accept`, is signed as itself only when browsers show it without running script: common image, audio and video types, `application/pdf`, `text/plain`, `text/csv` and `application/json`. Every other type is signed as `application/octet-stream`, so the browser downloads the object instead of rendering it. A file accepted by its extension alone is signed as `application/octet-stream` too. `<img>`, `<video>` and `<audio>` read the bytes of a raster image, audio or video, so such a file still shows in a page. An SVG shows in `<img>` only when it is stored as `image/svg+xml`, which takes an `accept` entry that names that type.

Browsers run script in HTML and XML documents, which includes SVG. So a `type/*` wildcard such as `image/*` or `text/*` never matches `text/html`, `text/xsl` or a type that ends in `/xml` or `+xml`, such as `image/svg+xml`. `image/*` refuses an SVG, in the browser and at the route. `*/*` takes one and signs it as `application/octet-stream`. When `accept` names one of these types, a user can store a page that runs script when someone opens its URL. Serve those objects from an origin that holds no cookies or data of your app.

Until its grant expires, the browser that holds it can upload to the granted key again, with the same size and type. Copy an object to its final key before you process it, or wait for the grant to expire. Or save the `etag` that `onUploaded` or `verify` gives you with the record, and send it as `If-Match` on each read of the key, or as `CopySourceIfMatch` on a copy. S3 then answers `412 Precondition Failed` when the browser replaced the bytes after the check. You save the ETag after the browser's last write, so its retries cause no 412. A 412 means the key was written again, not always that the bytes differ: S3 derives a multipart upload's ETag from its parts, and a bucket encrypted with SSE-KMS answers a new ETag for every write. Ask the user to upload the file again. A presigned URL that you give to a browser sends no `If-Match`, so copy the object first when the browser reads it.

### Verify a token without a hook

Each file uploaded through a route without `onUploaded` resolves to `{ key, token }`, typed by `s3Upload<typeof attachments>`. The token is the file's grant. Use `verify` when the record does not exist until later. For example, a form submits the token with its other fields, or the route's server checks tokens for a backend in another language. Do not save a key that the browser sends. Pass the token to `verify` where you save:

```ts
const upload = await attachments.verify(token, { owner: user.id });
await db.posts.insert({ authorId: user.id, fileKey: upload.key });
```

`verify(token, { owner })` checks the token's signature and that its owner is the `owner` you pass, the same value `authorize` returned. It then sends S3 one `HEAD` request for the key, and resolves to `{ key, size, type, etag, meta }` when the stored object has the size and type of the grant. `etag` is the `ETag` header S3 answered to the `HEAD`, quotes included, the same value the AWS SDK gives as `ETag`. `meta` is the file's meta, parsed by the route's `meta` schema from the copy in the token as for `onUploaded`, so a form can save a caption without trusting the browser. It is `undefined` on a route without a `meta` schema. Otherwise it rejects with an `UploadRefusedError`. Its `message` is safe to show the user and names no key. Its `detail` is for you: it names the key and what S3 holds. Its `code` is one of these:

| `code` | When |
| --- | --- |
| `forbidden` | The token is missing, edited, or sealed by another route, it belongs to another owner, or its meta no longer matches the route's `meta` schema. |
| `expired` | The upload started more than 24 hours ago. |
| `not_found` | S3 has no object at the key, so the upload has not finished. |
| `conflict` | The object at the key has another size or type, because a later upload replaced it. |

When S3 gives any other answer or cannot be reached, `verify` rejects with an `Error` whose `message` is safe to show and whose `detail` names the status, the key and what to check. An empty `owner` throws a `TypeError`. `error instanceof UploadRefusedError` tells a refusal from an S3 failure. A refusal's `message` tells the user what to do next, and an S3 failure's `message` asks them to try again later.

Routes share grants only when they share a `name`, a bucket and a `secret`, and have the same `accept` and `maxSize`. The name keeps one route's grant from the `onUploaded` and `verify` of another route.

A token stays valid until it expires, so `verify` does not stop one file from being attached to two records. `verify` checks the object at the moment it runs, and so does the check before `onUploaded`. Neither ends the browser's right to upload to the key again until the grant expires, as [What the route enforces](#what-the-route-enforces) describes. Save `etag` with the record and send it as `If-Match` on later reads to catch bytes replaced after the check. An upload that nobody saves stays in the bucket. Delete those objects with a job that lists the prefix and compares it with your records. An S3 lifecycle rule that expires objects goes by age alone, so it deletes saved objects too.

### Edit a record that has files

An edit form starts with the files the record already has. Pass each one in the uploader's `files` option as a saved file, so it is in the first render, a server render included. A saved file takes its `id`, `name`, `size`, `type` and `result`, and optionally its `meta`, `relativePath` and `preview`:

```tsx
const uploader = useUploader(attachments, {
  files: post.files.map((file) => ({
    id: file.key,
    name: file.name,
    size: file.size,
    type: file.type,
    result: { key: file.key, token: null },
  })),
});
```

`token: null` marks a file the record already holds. A file the browser uploads always resolves with a string token.

`SavedFileOf<typeof attachments>` is the type of such an object, with the result and meta types of the handle. `uploader.add` takes the same objects, for files that arrive after the uploader exists. A saved file enters as `complete`. sendwich sends no request for it, skips `accept`, `maxSize`, `onBeforeAdd`, `transform` and the preview, and does not call `onFileComplete`. It takes a `maxFiles` slot, so with `maxFiles: 1` a new file replaces it. Its bytes do not count in `progress`. A `relativePath` that is not a path inside a folder becomes `null`, as it does for `{ file, relativePath }`. When the uploader already holds a file with the same `id`, `add` changes nothing, so a refetch or a React StrictMode effect can add it again.

On submit, send each complete file's `id` and `result.token`. The backend calls `verify` on the files whose token is not null. It keeps a file whose token is null only when the record already has its `id`. `remove(id)` drops a saved file from the uploader only. The backend deletes the stored object when it saves the form without that `id`.

### Read a private object

`url(key, { expiresIn? })` presigns a `GET` of the key in the route's bucket, so a page can show an object from a private bucket:

```tsx
<img src={await avatars.url(user.avatar)} alt="" />
```

`expiresIn` is a whole number of seconds from 1 to 604800 (7 days). The default is 3600. `url` sends no request. It signs any key in the bucket, so check that the reader may see the object before you call it.

The route's credentials need `s3:PutObject` to write. `onUploaded`, `verify` and `url` also need `s3:GetObject`. Give them `s3:ListBucket` as well, so that S3 answers the `HEAD` with 404 rather than 403 for an object that does not exist.

### Sign each request yourself

Without `s3Handler`, give `s3Upload` a `sign` function, and presign each request in your own backend, in any language:

```ts
import { type S3SignedRequest, s3Upload } from "sendwich/client";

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

`s3Upload` calls `sign` once for each S3 request, with an `S3Request` tagged on `operation`: `putObject`, `createMultipartUpload`, `uploadPart`, `completeMultipartUpload` or `abortMultipartUpload`. Each request carries the `key`, plus `contentType`, `uploadId` and `partNumber` where the operation needs them. The backend checks that the user may write `key`, presigns the operation with its S3 SDK, and returns `{ url, headers? }`. `headers` holds the headers it signed, and sendwich sends them with the request. To refuse, return `{ deny }` with the text to show: the file fails as `forbidden`, is not retried, and its `message` is that text. `key` names the object from `{ file, relativePath, input, meta }`. The default is `${uuid}/${file.name}`, and a file keeps its key across retries. `s3Upload` names every file of a batch before any file uploads. When `key` names two files of one batch the same key, or throws, or returns a key a URL cannot carry, the batch fails before any request. A duplicate fails with `bad_input`, as it does when an `s3Handler` route refuses one: `detail` names both files and the key, and `data` is `{ code, detail, message }`.

### Uploads, parts and retries

`s3Upload` returns the same handle as `httpUpload`. Each complete file resolves to `{ key }` with `sign`. With `endpoint` it resolves to what `onUploaded` returned, or to `{ key, token }` on a route without the hook. `s3Upload({ endpoint })` with no route type types the result as `unknown`, because it cannot know which one the route answers. Files above 100 MiB use a multipart upload. Set `multipart` to `true`, `false` or `(file) => boolean` to choose per file. Each part is a two-hundredth of the file, at least 5 MiB and at most 5 GiB, so a file up to 1 TiB uploads in at most 200 parts. The parts upload one after another. `accept`, `maxSize`, `maxFiles`, `messages` and `timeout` work as in `httpUpload`.

`s3Upload` makes 3 attempts by default. A failed file keeps its multipart upload open, and its grant, so `retry` resumes from the first part it did not send. A file whose bytes S3 already stored retries only the confirm request. When the route refuses a grant, for example because it expired, `retry` starts the file over with a new one. `cancel`, `remove`, `reset` and `destroy` abort the open upload. sendwich does not support uploads with a POST policy, or resuming after a page reload.

### Sign in the browser

`signWithCredentials` presigns each request in the browser from temporary credentials, such as the ones STS `AssumeRole` returns:

```ts
import {
  type S3Credentials,
  s3Upload,
  signWithCredentials,
} from "sendwich/client";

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

`credentials` returns `{ accessKeyId, secretAccessKey, sessionToken?, expiration? }`, with `expiration` as an ISO 8601 date. sendwich reuses them until 5 minutes before `expiration`, then calls `credentials` again. Without `expiration`, sendwich treats the credentials as static: it calls `credentials` once and never refreshes them.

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

`PUT` sends a file or a part, `POST` creates and completes a multipart upload, and `DELETE` aborts one. `s3Handler` signs only `Content-Type` beside the length, which browsers set themselves. With your own `sign`, add each header your backend signs to `AllowedHeaders`. Multipart uploads read the `ETag` of every part, so they fail without `ExposeHeaders`.

Add a lifecycle rule with `AbortIncompleteMultipartUpload` to the bucket. The browser cannot abort every multipart upload it starts. A tab closed mid-upload leaves one open, and so does a cancel while the create request is in flight. So does a `403` from an `s3Handler` route during a multipart upload: the browser forgets the refused grant, and with it the right to sign the abort. S3 keeps the parts of an open upload, and bills for them, until something aborts it. One `s3Handler` grant can also open more than one multipart upload until it expires, and the rule aborts those too.

## Upload to a tus server

`tusUpload` sends each file to a [tus](https://tus.io) server through tus-js-client. It runs in the browser only.

```ts
import { tusUpload } from "sendwich/client";

const videos = tusUpload({
  endpoint: "https://tus.example.com/files/",
  chunkSize: 5_000_000,
});

const { completed } = await videos.upload(input.files);
```

A complete file resolves to `{ url }`, the upload's URL on the server. `headers` and `metadata` take the file's context, as `headers` does in `httpUpload`. `chunkSize` sends the file in one `PATCH` per chunk. Without it, one `PATCH` sends the whole file. `accept`, `maxSize`, `maxFiles` and `messages` work as in `httpUpload`.

`tusUpload` makes 3 attempts by default, and each one continues at the offset the server holds:

- `pause(id)` stops the file's request and frees its `concurrency` slot. `resume(id)` continues at the server's offset.
- `cancel(id)` keeps the partial upload on the server, and `retry(id)` continues it. The server's expiration removes the uploads nobody continues.
- After a page reload, the same file picked again continues its upload. sendwich matches it by name, type, size, last-modified time, folder path, endpoint and a SHA-256 of its first and last 64 KiB, then by equal metadata, so a file whose metadata changed starts a new upload. The upload's URL is stored in `localStorage`, and the entry is removed when the upload succeeds or when the server no longer knows the upload. A page served over plain HTTP from another host than `localhost` has no `crypto.subtle`, so its uploads store nothing and do not resume. When `localStorage` is full or blocked, the upload still completes, and does not resume.

## A stateful uploader in React

```tsx
import { httpUpload } from "sendwich/client";
import { resizeImage } from "sendwich/image";
import { useDropzone, useUploader } from "sendwich/react";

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
        <p role="alert">
          {file.error.message}
          <button onClick={() => uploader.retry(file.id)}>Retry</button>
        </p>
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

`useDropzone` returns `rootProps` and `inputProps` to spread on the zone and its input, `isDragging`, and `open()` for a button of your own. A click on a button, link, label or form field inside the zone goes to that control and does not open the picker, so a Retry button can sit inside the zone. Vue and Svelte take the same markup through the returned object: `v-bind="dz.rootProps"` in Vue, and `{...dz.rootProps}` in Svelte.

Every binding reads `input` at each batch, `meta`, `onBeforeAdd`, `onBeforeUpload` and `onFileComplete` at each call, and each dropzone option when it changes. It reads the other uploader options, such as `autoUpload`, `transform` and `files`, once, when the hook first runs. In React, pass the options as an object on each render. In Vue, pass `input` and each dropzone option as a value, a ref or a getter. In Svelte, pass the options of both hooks as a getter, such as `useUploader(attachments, () => ({ input: { ticketId } }))` and `useDropzone(uploader, () => ({ disabled }))`. Without a binding, `handle.uploader(() => options)` follows the same rule.

In Vue and Svelte, keep the returned objects whole. `uploader.files` and `dz.rootProps` stay current, but a destructured value is a copy that stops updating. In Vue, `toRefs(uploader)` gives refs you can destructure. React renders again on each change, so destructuring works there.

With `paste: true`, the zone adds files pasted inside it: after a click in the zone, or while a text field inside it has focus. A paste that another handler already took, with `preventDefault()`, adds nothing. To take a file pasted anywhere on the page, call `paste(document, uploader)` from `sendwich/dom`, and call the function it returns to stop.

`transform` runs on each added file before it uploads, as `resizeImage` does above. The handle's `accept` and `maxSize` check the file the transform returns. To check the picked file before its transform runs, pass `source: { accept, maxSize }` to the uploader, such as `source: { accept: ["image/*"], maxSize: "40MB" }`. A picked file that breaks `source` gets a `type` or `size` rejection and is never decoded. The file picker offers `source.accept` when it is set. Without `source.accept`, the picked file must match the handle's `accept`, so set `source.accept` when the transform changes the format. A handle with `accept: ["image/webp"]` and a transform to WebP refuses every PNG until `source.accept` takes it. Without a transform, a file must pass both `source` and the handle's restrictions.

`onBeforeAdd` decides whether a picked file enters the list, and as which file. Use it for a step that waits for the person, such as a crop dialog. It may return a promise. The file enters the list once the promise resolves, as the file the hook returned, and its preview is made from that file. When the hook resolves `false`, for example because the person canceled the crop, the file never enters the list. Use `transform` for work on a file that is already listed and needs no answer, such as `resizeImage`. A transform that throws fails its file.

```ts
const uploader = avatar.uploader({
  preview: true,
  onBeforeAdd: (file, { signal }) => openCropDialog(file, { signal }),
});
```

Here `openCropDialog` is your own dialog. It resolves the cropped `File`, or `false` when the person cancels. One `add()` waits for every hook it called, then lists its files together, in the order they were passed. With `autoUpload`, they upload as one batch. `upload()` waits for open hooks, so a file whose dialog is open when `upload()` is called uploads with that batch. The `signal` aborts when the uploader is destroyed, and with `maxFiles: 1` when a later pick replaces the file. Close the dialog then: the uploader has stopped waiting for it. A hook that throws or rejects drops its file, and its error is rethrown, the way a listener's error is. The duplicate check runs again when the hook resolves, so a file picked again while its dialog was open gets a `duplicate` rejection.

Each file in `uploader.files` has a `status`: `idle`, `preparing`, `queued`, `uploading`, `paused`, `complete`, `failed` or `canceled`. A complete file carries the `result`, as described under each uploader. A paused file keeps the `progress` its upload reached. A file reads `queued` only until its first attempt starts. After that it reads `uploading` between attempts too, during a backoff and while a resumed file waits for `onBeforeUpload` or a free slot, with the `progress` it last reached, `bytesPerSecond` 0 and `eta` `null`, so a progress bar stays in place. An uploading file's `progress.percent` counts the bytes sent, so it can read 100 while the backend is still answering.

The uploader has a `status` of its own: `idle`, `uploading`, `paused`, `success` or `error`. Canceled files do not count, and the first rule that matches wins:

- `uploading`: a file is queued or uploading, or a preparing or idle file will upload once its batch starts. Such a file will upload with `autoUpload`, after `retry(id)`, or while an `upload()` call waits for it.
- `paused`: a file is paused.
- `idle`: a file waits for `upload()`, including a preparing file that nothing will upload yet and a file whose batch `onBeforeUpload` refused, an `onBeforeAdd` hook that has not resolved, or no file is left.
- `error`: a file failed. `uploader.failed` lists the failed files.
- `success`: every file left is stored.

Before a form submits, check that every file is stored:

```tsx
const ready = uploader.status === "success";
```

After a cancel of every file, `status` is `idle`, so the form cannot submit without files.

`upload()` sends the idle files and the failed ones, so a person who fixes what the backend refused, such as a missing caption, can press Upload again. `upload()` resolves like the one-shot `upload`, with each file in `completed`, `failed` or `canceled`. `retry()` sends again only the failed files whose `error.retryable` is true. `retry(id)` sends any failed or canceled file again. A file whose transform failed is prepared again only by `retry(id)`. `cancel(id)` stops a preparing, queued, uploading or paused file, and an idle file that will upload once its batch starts. `cancel()` stops every one. `cancel()` never queues a file again: a cancel is the person's choice, so `retry()` and `upload()` leave canceled files alone.

`pause(id)` stops a queued or uploading file, and an idle file that will upload once its batch starts. `pause()` stops every one. A paused file frees its `concurrency` slot for the next queued file. `resume(id)` and `resume()` queue paused files again, and `onBeforeUpload` runs for them as it does for a retry. `retry()` and `upload()` leave paused files alone, and `upload()` resolves once no file is uploading or paused. `uploader.resumable` is `true` when a resumed file continues at the bytes the server holds, as with `tusUpload`. It describes the handle, not the page, so it reads the same during server rendering: a `tusUpload` file on a page without `localStorage` or `crypto.subtle` starts again from byte 0. `httpUpload` sends a resumed file again from byte 0. `s3Upload` sends a single-part file again, and continues a multipart upload at the parts it has not sent within the page.

### Keep uploads running across pages

The component that calls `useUploader` owns the uploader. When it unmounts, sendwich cancels the open files, tells the listeners once, and resolves every pending `upload()` with the files in `canceled`, the result `cancel()` gives. A `finally` or a global spinner that awaited it always settles.

To keep an upload running when a modal closes or the route changes, call `useUploader` in a component that stays mounted: the page that owns the modal, or a layout. Pass the uploader down with your framework's context, and call `useDropzone` where the zone is. Layouts in Next.js, Nuxt and SvelteKit stay mounted across navigation. Do not create an uploader at module scope in a server-rendered app, because the server would share it between requests.

In React:

```tsx
"use client";

const useAttachments = () => useUploader(attachments, { autoUpload: true });

const Uploads = createContext<ReturnType<typeof useAttachments> | null>(null);

export const UploadsProvider = ({ children }: { children: ReactNode }) => (
  <Uploads value={useAttachments()}>{children}</Uploads>
);

export const useUploads = () => {
  const uploader = use(Uploads);

  if (uploader === null) {
    throw new Error("useUploads needs an UploadsProvider above it");
  }

  return uploader;
};
```

In Vue, put the hook and an injection key in a module:

```ts
export const useAttachments = () =>
  useUploader(attachments, { autoUpload: true });

export const uploadsKey: InjectionKey<ReturnType<typeof useAttachments>> =
  Symbol("uploads");
```

Then `provide(uploadsKey, useAttachments())` in the layout, and in the page:

```ts
const uploader = inject(uploadsKey);

if (uploader === undefined) {
  throw new Error("This page needs the layout that provides the uploads");
}

const dz = useDropzone(uploader);
```

In Svelte, make a typed context in a module:

```ts
export const useAttachments = () =>
  useUploader(attachments, () => ({ autoUpload: true }));

export const [getUploads, setUploads] =
  createContext<ReturnType<typeof useAttachments>>();
```

Then `setUploads(useAttachments())` in `+layout.svelte`, and `const dz = useDropzone(getUploads())` in the page.

## Errors

A failed file carries `error: { code, message, detail, retryable }`. When the backend refuses a whole batch, or sendwich cannot build its requests, each file of the batch fails with the batch's error. `message` is safe to show the person who uploads: it names no option, URL or status. sendwich writes it, unless the app did. `errorMessage` on `httpUpload` returns the text to show for a refused response, a `deny` from `authorize` is the message of an `s3Handler` refusal, and a `deny` from `sign` is the message of a refused S3 request. When `errorMessage` throws, sendwich shows its own message, and `detail` says that `errorMessage` threw and why. `detail` is for you: it names the endpoint, what it answered and how to fix it. Log it, and do not show it. The `message` or `error` field of a JSON body your backend answers goes in `detail` too. To show it, return it from `errorMessage`. The backend's status code picks the code:

| Status   | `code`                                           | Retried |
| -------- | ------------------------------------------------ | ------- |
| 400, 422 | `bad_input`, with the parsed JSON body as `data` | no      |
| 401, 403 | `forbidden`, with the parsed JSON body as `data` | no      |
| 408      | `timeout`                                        | yes     |
| 413      | `too_large`                                      | no      |
| 415      | `invalid_type`                                   | no      |
| 429, 5xx | `server`                                         | yes     |
| other    | `server`                                         | no      |

A `bad_input` or `forbidden` error carries `data`, and its shape depends on what refused the file. From `httpUpload`, it is the JSON body your backend answered. From an `s3Handler` route, or a `key` that names two files of a batch the same, it is `{ code, detail, message }`, plus `issues` when the route refused meta or input. From `sign`, it is the `{ deny }` it returned. From S3, it is the text of the XML error S3 answered.

A lost connection is `network`, and a transform that throws is `transform`. A `server` error that is not retried reads "This file could not be uploaded.", because trying again later will not help.

`retry: { attempts }` counts every attempt, the first one included, and retries the codes marked yes with exponential backoff from one second. A file that waits out its backoff reads `uploading` with the `progress` it reached, but gives up its upload slot, so another file can start meanwhile and more than `concurrency` files can read `uploading`. When it is sent again, its `progress` moves to the bytes the new attempt reports: the bytes the server holds for `tusUpload` and a multipart `s3Upload`, and 0 for `httpUpload` and a single-part `s3Upload`, which send the whole file again. The request that starts a batch, such as the start request to an `s3Handler` route, retries the same way. `httpUpload` makes 1 attempt by default, so it never retries. A repeated `POST` can create a second record on a backend that ignores the `idempotency-key` header, so retry `httpUpload` only when your backend deduplicates. `s3Upload` makes 3 attempts by default, because S3 stores the object at its key, so a repeated request overwrites rather than duplicates. Set `retry` on the uploader, or pass it to `upload(files, { retry })`. Both also take `concurrency`, the number of files that upload at once, which is 3 by default.

## Working on sendwich

Read `AGENTS.md` first. The gate is `pnpm check && pnpm test && pnpm build`. The playgrounds in `examples/` each pair a binding with a minimal receiver in the same framework. In the Next, SvelteKit and Nuxt playgrounds, the avatar goes to S3 through an `s3Handler` route, so start the bucket first:

```sh
docker compose -f examples/compose.minio.yaml up -d
```

It serves a private `playground` bucket on port 9010. Each avatar route records the avatar in `onUploaded`, logs `saved avatar <key> for <owner>`, and answers a `url` that the component shows. A `signed-out=1` cookie makes the avatar routes deny.

The `s3Upload` tests start MinIO on port 9002 with Docker Compose. `pnpm test` skips them unless you set `PUPPY_MINIO=1`. CI runs them in their own step, after the other tests:

```sh
PUPPY_MINIO=1 pnpm --filter sendwich exec vitest run test/s3
```
