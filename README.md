<h1 align="center">
  <img src="docs/logo.webp" alt="sendwich" width="500">
</h1>

**File uploads that hold up in production, into storage you own.**

> **A note from the author:** Hi, I'm Merlijn. I spent four years working on Uppy and tus, the resumable upload protocol. sendwich stacks what I learned there with the best ideas from libraries that pushed upload DX forward, like uploadthing. A sandwich of ideas, if you will: mine and theirs.

Drag, drop, paste or pick. sendwich gives you previews, image resizing, progress, retries, pause and resume, and sends every file straight to your own API or your own S3 bucket. No hosted service, no webhook, no per-gigabyte bill. Headless hooks for React, Vue and Svelte, typed all the way from your server route to the `<img src>` in your component.

## Contents

- [What is this?](#what-is-this)
- [When should I use this?](#when-should-i-use-this)
- [Can't my AI one-shot this?](#cant-my-ai-one-shot-this)
- [Install](#install)
- [Use](#use)
- [Overview](#overview)
- [Examples](#examples)
  - [A dropzone in Vue, Svelte or plain JS](#a-dropzone-in-vue-svelte-or-plain-js)
  - [Upload straight to S3](#upload-straight-to-s3)
  - [Attach uploads to a form](#attach-uploads-to-a-form)
  - [Edit a record that already has files](#edit-a-record-that-already-has-files)
  - [Show a private file](#show-a-private-file)
  - [Replace and delete files](#replace-and-delete-files)
  - [Captions and other per-file data](#captions-and-other-per-file-data)
  - [Resize images before upload](#resize-images-before-upload)
  - [Crop before the file is added](#crop-before-the-file-is-added)
  - [Big files, pause and resume](#big-files-pause-and-resume)
  - [Resume after a page reload with tus](#resume-after-a-page-reload-with-tus)
  - [Your backend is not JavaScript](#your-backend-is-not-javascript)
  - [Keep uploads running across pages](#keep-uploads-running-across-pages)
  - [Paste anywhere on the page](#paste-anywhere-on-the-page)
  - [Handle errors](#handle-errors)
- [Compatibility](#compatibility)
- [Security](#security)
- [Compared to uploadthing and Uppy](#compared-to-uploadthing-and-uppy)
- [Contribute](#contribute)
- [Acknowledgments](#acknowledgments)
- [License](#license)

## What is this?

sendwich does the hard parts of file uploads and leaves the look to you.

- **Your storage, your rules.** Upload to any backend in any language, or straight to S3, R2 or MinIO. Your files never pass through someone else's servers.
- **Typed end to end.** `s3Upload<typeof route>` reads the batch input, each file's meta and the upload result from your server route. Change the route, and TypeScript points at every component that no longer fits.
- **Safe by default.** The S3 route signs each file's exact size and type, checks the stored object before you record it, and stores HTML and SVG as downloads unless you allow them.
- **Built for bad networks.** Big files upload in parts, failed requests retry with backoff, and tus uploads resume after a page reload.
- **Headless, not bare.** No markup and no CSS, but drag and drop, paste, folders, previews, resizing, a crop hook and a keyboard-accessible dropzone are done.
- **Errors your users can read.** Every failure has a plain message for the user and a `detail` for you that says how to fix it.
- **The same in every framework.** One store holds every rule. The React, Vue and Svelte hooks only read it, so they never drift apart.

Pick where the files go:

| Your files go to | Use | Server side |
| --- | --- | --- |
| Your own API endpoint | `httpUpload` | Your route, any language |
| An S3-compatible bucket, JS/TS backend | `s3Upload` + `s3Handler` | One route from `sendwich/server` |
| An S3-compatible bucket, other backend | `s3Upload` with `sign` | Your backend presigns with its S3 SDK |
| A tus server | `tusUpload` | Your tus server |

## When should I use this?

- You build your own upload UI and want the behavior done for you.
- You want the files in storage you own: your API, or an S3, R2 or MinIO bucket.
- Your backend is not JavaScript. sendwich needs only an HTTP endpoint or presigned URLs.
- Your users upload big files, or upload over phones and train Wi-Fi.
- You want TypeScript to catch it when your server and your UI disagree.

## Can't my AI one-shot this?

It can one-shot a demo, and then you own upload code nobody tested. sendwich was built with frontier agents and is held to tests a one-shot never gets:

- **Thousands of random user sessions** on every test run, each step checked against a model of what the uploader should do.
- **Real browsers, real buckets.** CI uploads from Chromium to a live bucket, not a mock.
- **Your build, not ours.** A test installs sendwich into a fresh app and type-checks it the way yours will.

It's also built for the agent that uses it. Change a route and TypeScript points at every component that no longer fits. Every error's `detail` says how to fix it. Your agent writes one import instead of an upload stack.

## Install

```sh
npm install sendwich
```

sendwich is ESM only. React, Vue and Svelte are optional peer dependencies: install the one you use.

## Use

Send files to your API:

```ts
import { httpUpload } from "sendwich/client";

const photos = httpUpload<{ id: string }>({
  url: "/api/photos",
  accept: ["image/*"],
  maxSize: "8MB",
  maxFiles: 10,
  // same key on every attempt of a file, so your API can drop a repeat
  headers: ({ idempotencyKey }) => ({ "idempotency-key": idempotencyKey }),
  retry: { attempts: 3 },
});

const { completed, failed, rejections } = await photos.upload(input.files);

for (const { file, result } of completed) {
  console.log(file.name, result.id); // whatever your API answered, typed
}
```

Or render a dropzone with progress and retry, here in React:

```tsx
import { useDropzone, useUploader } from "sendwich/react";

const AvatarField = () => {
  const uploader = useUploader(photos, { autoUpload: true, preview: true });
  const dz = useDropzone(uploader, { paste: true });

  return (
    <div {...dz.rootProps}>
      <input {...dz.inputProps} />
      {dz.isDragging ? "Drop it!" : "Drop photos, or click"}

      {uploader.files.map((file) => (
        <div key={file.id}>
          {file.preview && <img src={file.preview} alt="" />}
          {file.status === "uploading" && (
            <progress value={file.progress.percent} max={100} />
          )}
          {file.status === "failed" && (
            <p role="alert">
              {file.error.message}
              <button onClick={() => uploader.retry(file.id)}>Retry</button>
            </p>
          )}
        </div>
      ))}

      {uploader.rejections.map((r) => (
        <p key={r.id} role="alert">
          {r.message}
        </p>
      ))}
    </div>
  );
};
```

## Overview

Five ideas cover the whole library.

**Handle.** `httpUpload`, `s3Upload` and `tusUpload` each return a handle. Make it once, at module scope. It has two methods: `upload(files)` sends one batch and resolves when it is done, and `uploader()` makes a stateful store for a UI.

**Uploader.** The store holds the file list, rejections, progress and an overall `status`. You call `add`, `upload`, `pause`, `cancel`, `retry` and `remove` on it. `useUploader` makes one in a component and destroys it on unmount. Every binding reads the same store, so React, Vue, Svelte and plain JS behave the same.

**File status.** Each file is in exactly one `status`:

```
preparing → idle → queued → uploading ⇄ paused
                                ↓
                   complete | failed | canceled
```

A file is `preparing` while its transform runs, and `idle` until something starts its batch.

TypeScript narrows on it: only `complete` has `result`, only `failed` has `error`, only `uploading` and `paused` have `progress`.

`cancel` sets a file aside as `canceled`, and `remove` takes it out of the list. Neither means something went wrong; only `failed` does. Save the files in `completed`, and show the errors when `failed` is not empty:

```ts
const { completed, failed } = await uploader.upload();
if (failed.length > 0) return; // show the errors, offer retry
save(completed.map((file) => file.result));
```

A file that `upload()` did not send, such as one in a batch that `onBeforeUpload` declined, is back to `idle` and in neither list.

**Input and meta.** Input belongs to a batch, such as an album id. Meta belongs to one file, such as a caption. An `s3Handler` route parses both with your schema, and the client takes their types from the route.

**Bucket.** `s3Bucket({ endpoint, region, credentials })` from `sendwich/server` holds the bucket's settings once. Every `s3Handler` route that stores in the bucket takes it, and your server code reads and deletes files through its `url` and `remove`.

**Grant.** For S3, the route gives each file a signed grant that lasts 24 hours. The grant fixes the file's key, name, owner, size and type. Every later request for that file carries it, and the route signs nothing outside it. Without `onUploaded`, the grant is the `token` you pass to `verify`.

## Examples

The examples skip imports you can guess and code that is yours, like `db` or `currentUser()`.

### A dropzone in Vue, Svelte or plain JS

```vue
<script setup>
const uploader = useUploader(photos, { autoUpload: true });
const dz = useDropzone(uploader);
</script>

<template>
  <div v-bind="dz.rootProps">
    <input v-bind="dz.inputProps" />
    {{ dz.isDragging ? "Drop it!" : "Drop photos, or click" }}
  </div>
</template>
```

```svelte
<script>
  const uploader = useUploader(photos, () => ({ autoUpload: true }));
  const dz = useDropzone(uploader);
</script>

<div {...dz.rootProps}>
  <input {...dz.inputProps} />
  {dz.isDragging ? "Drop it!" : "Drop photos, or click"}
</div>
```

```ts
import { dropzone } from "sendwich/dom";

const uploader = photos.uploader({ autoUpload: true });
const stop = dropzone(document.querySelector("#drop"), uploader);
uploader.subscribe(({ files }) => render(files));
```

In Vue and Svelte, keep `uploader` and `dz` whole. A destructured value stops updating.

### Upload straight to S3

Bytes go from the browser to your bucket. Your server only signs. Four small pieces:

```ts
// rules.ts: shared by both sides
export const avatarRules = {
  accept: ["image/*"],
  maxFiles: 1,
  maxSize: "4MB",
} as const;
```

```ts
// server: s3.ts
import { s3Bucket } from "sendwich/server";

export const bucket = s3Bucket({ endpoint, region, credentials });
```

```ts
// server: avatar-uploads.ts
import { s3Handler } from "sendwich/server";

export const avatars = s3Handler({
  ...avatarRules,
  name: "avatars",
  secret: process.env.SENDWICH_SECRET, // openssl rand -base64 32
  bucket,
  authorize: async () => {
    const user = await currentUser();
    if (!user) return { deny: "Sign in to upload an avatar." };
    return {
      owner: user.id,
      key: () => `avatars/${user.id}/${crypto.randomUUID()}`,
    };
  },
  onUploaded: async ({ object, owner }) => {
    await db.users.update(owner, { avatar: object.key });
    return { url: await bucket.url(object.key) }; // the browser gets this back
  },
});

// mount it on any fetch-style framework (Next, Hono, Bun, SvelteKit, Nuxt…)
export const POST = (request: Request) => avatars(request);
```

```ts
// client
import { s3Upload } from "sendwich/client";

import type { avatars } from "./avatar-uploads"; // type only: no server code ships

export const avatar = s3Upload<typeof avatars>({
  ...avatarRules,
  endpoint: "/api/uploads/avatar",
});

// later, in your component
if (file.status === "complete") file.result.url; // typed from onUploaded
```

The route checks the rules again, signs the exact size and type, and calls `onUploaded` only after S3 holds a matching object. Multipart kicks in above 100 MiB. It runs on serverless and edge.

### Attach uploads to a form

The record does not exist until the form is submitted? Leave out `onUploaded`. Each file then resolves to `{ key, token }`. Submit the token and check it on save:

```ts
// browser
form.append("attachment", file.result.token);

// server, in the form's handler
const upload = await attachments.verify(token, { owner: user.id });
await db.posts.insert({
  authorId: user.id,
  fileKey: upload.key,
  fileName: upload.name,
});
```

Never save a key the browser sends you. `verify` gives you the real one. `upload.name` is the file name the browser sent. Show it to people, and never use it as a path.

### Edit a record that already has files

```tsx
const uploader = useUploader(attachments, {
  files: post.files.map((f) => ({
    id: f.key,
    name: f.name,
    size: f.size,
    type: f.type,
    result: { key: f.key, token: null }, // null = already saved
  })),
});
```

Saved files show up as `complete` on the first render, server render included, and send no request.

### Show a private file

```tsx
<img src={await bucket.url(user.avatar)} alt="" />                // 1 hour
<a href={await bucket.url(key, { expiresIn: 86_400 })}>Open</a>     // 1 day
<a href={await bucket.url(key, { download: upload.name })}>Download</a>
```

`url` presigns a `GET` and sends no request. With `download`, the browser saves the file under that name instead of showing it. Check that the reader may see the file first.

### Replace and delete files

`bucket.remove` deletes one key or an array of keys. To replace a file, save the new key, then remove the old one:

```ts
onUploaded: async ({ object, owner }) => {
  // In one transaction: record object.key, and only if it is new,
  // point the avatar at it and answer the key it replaced.
  const previous = await db.avatars.replace(owner, object.key);
  if (previous) {
    await bucket.remove(previous).catch(reportError); // the new avatar is already saved
  }
  return { url: await bucket.url(await db.avatars.current(owner)) };
},
```

`onUploaded` can run twice for one file, and another upload can finish in between. A second run for a key you already recorded must change nothing and remove nothing. Comparing the key with the current avatar is not enough: the repeat would point the avatar back at a file the other upload removed, and then remove the newer one.

An error that `onUploaded` throws fails the upload in the browser. The record is saved by then, so catch a failed `remove` and report it.

When a form save drops attachments, check that the user may delete them, then remove their keys:

```ts
await bucket.remove(removedKeys);
```

A key the bucket no longer holds counts as removed, so calling `remove` again with the same keys is safe. When some keys fail, `remove` still tries the rest, then rejects with an error whose `detail` names the keys it did not remove.

### Captions and other per-file data

**Input** is per batch. **Meta** is per file. Both are parsed on the server with any Standard Schema (Zod, Valibot, Effect…):

```ts
// server: album-uploads.ts
export const albumPhotos = s3Handler({
  input: z.object({ albumId: z.string() }),
  meta: z.object({ caption: z.string().min(1) }),
  authorize: async ({ input, files }) => { /* files[i].meta.caption is typed */ },
  ...
});

// client: both are typed from the route
const photos = s3Upload<typeof albumPhotos>({ endpoint: "/api/uploads/album" });

const uploader = useUploader(photos, {
  input: { albumId },
  meta: (file) => ({ caption: file.name }),
});
uploader.setMeta(file.id, { caption: "Sunset" });
```

The browser sends each file's meta when its batch starts. While a file is `queued` or `uploading`, its `editable` is `false` and `setMeta` ignores the edit, so disable the field:

```tsx
<input
  value={file.meta.caption ?? ""}
  disabled={!file.editable}
  onChange={(event) =>
    uploader.setMeta(file.id, { caption: event.target.value })
  }
/>
```

`retry` and `resume` start a new batch, which reads the meta again. A `tusUpload` file that continues an upload it already created keeps the meta that upload started with. A `complete` file keeps edits in the browser, for an edit form that saves captions with the record. When only the upload carries the caption, also disable the field once the file is `complete`.

One bad caption refuses the whole batch with `bad_input`, and `error.data.issues` names each file and field to fix.

### Resize images before upload

```ts
import { resizeImage } from "sendwich/image";

useUploader(photos, {
  transform: resizeImage({ maxWidth: 2048, format: "webp", quality: 0.8 }),
  source: { accept: ["image/*"], maxSize: "40MB" }, // limits before the transform runs
});
```

`maxSize` limits the file that gets uploaded. `source.maxSize` limits the file the transform receives, which is the picked file, or the file `onBeforeAdd` returns in its place. Without `source.maxSize`, that file must fit `maxSize` too.

`sendwich/image` is its own entry, so apps that never resize ship no canvas code.

### Crop before the file is added

```ts
avatar.uploader({
  onBeforeAdd: (file, { signal }) => openCropDialog(file, { signal }), // resolve a File, or false to drop it
});
```

### Big files, pause and resume

```ts
const videos = s3Upload<typeof videoRoute>({ endpoint: "/api/uploads/video" });
const uploader = videos.uploader();

uploader.pause(id); // frees its slot for the next file
uploader.resume(id); // continues at the next part S3 does not have
uploader.cancel(id); // aborts the multipart upload
uploader.retry(); // sends every failed file that can be retried
```

Files above 100 MiB upload in parts. A failed file keeps its parts, so a retry does not start over.

### Resume after a page reload with tus

```ts
import { tusUpload } from "sendwich/client";

const videos = tusUpload({
  endpoint: "https://tus.example.com/files/",
  chunkSize: 5_000_000,
});
```

Close the tab halfway, pick the same file again, and it continues where it stopped. The browser keeps the upload's URL in `localStorage`, so this needs storage the browser allows.

### Your backend is not JavaScript

Keep the browser side. Presign each S3 request in your own backend:

```ts
const videos = s3Upload({
  sign: async (request, { signal }) => {
    // request = { operation: "putObject" | "uploadPart" | ..., key, contentType?, uploadId?, partNumber? }
    const res = await fetch("/api/s3/sign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      signal,
    });
    return res.json(); // { url, headers? } or { deny: "message for the user" }
  },
});
```

Or sign in the browser from short-lived STS credentials with `signWithCredentials`.

### Keep uploads running across pages

Uploads stop when the component that owns the uploader unmounts. Own it in a layout and pass it down:

```tsx
const Uploads = createContext(null);

export const UploadsProvider = ({ children }) => (
  <Uploads value={useUploader(attachments, { autoUpload: true })}>
    {children}
  </Uploads>
);

// any page under the layout
const dz = useDropzone(use(Uploads));
```

Vue uses `provide`/`inject`, Svelte uses `createContext`. Never create an uploader at module scope in a server-rendered app.

### Paste anywhere on the page

```ts
import { paste } from "sendwich/dom";

const stop = paste(document, uploader);
```

### Handle errors

```tsx
if (file.status === "failed") {
  showToUser(file.error.message); // "This file is too large." Safe to show.
  console.error(file.error.detail); // what went wrong and how to fix it. For you.
  if (file.error.retryable) uploader.retry(file.id);
}
```

To show the user your API's own words, refuse with a JSON body such as `{ "deny": "Sign in to attach files." }`. The status still sets `error.code`. Reword the client's own rejections with `messages`, or turn any other error body into text with `errorMessage`, which wins over `deny`:

```ts
httpUpload({
  url: "/api/photos",
  maxSize: "8MB",
  messages: { size: ({ file }) => `${file.name} is over 8 MB, sorry!` },
  errorMessage: async (response) => (await response.json()).message,
});
```

## Compatibility

- **Browsers:** current Chrome, Edge, Firefox and Safari. `tusUpload` resumes after a reload only on HTTPS or `localhost`, where `crypto.subtle` exists.
- **Server:** `s3Handler` is a fetch handler. It runs on Node.js 22 and later, Bun, and serverless and edge runtimes. Express and `node:http` need a fetch adapter.
- **Frameworks:** React 19, Vue 3.5 and Svelte 5.40 or later.
- **TypeScript:** the types check with `skipLibCheck` off, `lib` ES2022 and DOM, and no `@types/node`.
- **Modules:** ESM only.

## Security

- **Check again on the server.** `accept`, `maxSize` and `maxFiles` in the browser only save a request. `s3Handler` checks them again for you. Your own API must too. In a JavaScript route, `fileCheck(rules)` from `sendwich/server` matches each file the way the browser does:

  ```ts
  const check = fileCheck({ accept: ["image/*"], maxSize: "8MB" });
  const refusal = check(file); // null, { reason: "type", accept } or { reason: "size", maxSize }
  ```

- **Bucket CORS.** Allow your origin, `PUT`, `POST` and `DELETE`, the `Content-Type` header, and expose `ETag`. Multipart fails without the `ETag`.
- **Lifecycle rule.** Add `AbortIncompleteMultipartUpload` to the bucket. Closed tabs leave parts behind, and S3 bills for them.
- **Make `onUploaded` safe to run twice.** Upsert on `object.key`. When the hook also removes a file, a repeated call for a key it already recorded must change nothing.
- **Retry `httpUpload` only if your API deduplicates.** It makes 1 attempt by default, because a repeated `POST` can create a second record. Send `idempotencyKey` from `headers`, then set `retry: { attempts: 3 }`.
- **Let the credentials delete.** `bucket.remove` needs `s3:DeleteObject` on the credentials you pass to `s3Bucket`.
- **Clean up orphans.** A file uploaded and never saved stays in the bucket. sendwich does not list a bucket, so find those objects with your S3 client or your provider's inventory. Pass the keys your records do not know about to `bucket.remove` once they are older than a day, so a form the user has not submitted yet keeps its files.

The route signs each file's exact size and type, and stores types that run script in a browser, such as HTML and SVG, as downloads unless `accept` names them.

## Compared to uploadthing and Uppy

Checked against uploadthing `main` and Uppy 6.

### uploadthing

**Pick uploadthing** if you want hosted storage with nothing to set up, styled upload buttons, and a dashboard for your files.

**Pick sendwich** if any of these matter to you:

- **Your bucket, your bill.** sendwich uploads to any S3-compatible bucket you own: S3, R2, MinIO and others. uploadthing stores files only on its own storage, needs an `UPLOADTHING_TOKEN`, and keeps private files and regions for paid plans.
- **No webhook.** `onUploaded` runs inside the browser's own request to your route. uploadthing calls back a URL that must be publicly reachable, so testing a production build locally needs a tunnel.
- **Any backend.** `httpUpload` posts to any endpoint, and `sign` works with any S3 SDK. uploadthing's official SDK is JavaScript only, and its client always uploads to uploadthing, never to your API.
- **Big files that survive.** Files above 100 MiB upload in parts, retry with backoff, and continue from the last part. uploadthing sends each file as one `PUT` with no automatic retries.
- **Resume after a reload.** `tusUpload` picks up where a closed tab stopped. uploadthing can pause only while the page is open.
- **Data per file.** Each file carries its own typed `meta`, such as a caption, parsed by your schema on the server. uploadthing's `input` covers the whole request.
- **Images ready before upload.** Previews, `resizeImage` and a crop hook are built in. uploadthing leaves resizing to you.
- **Errors people can read.** Every failure has a `code`, a `message` safe to show, and a `detail` that tells you how to fix it. uploadthing shows a generic message unless you throw an `UploadThingError` yourself.

### Uppy

**Pick Uppy** if you want a complete ready-made UI, imports from Google Drive, Dropbox, a webcam or a screen recording, or translations into 40+ languages.

**Pick sendwich** if you build your own UI and want these:

- **One package.** `npm install sendwich` and import what you need. Uppy splits into about 40 `@uppy/*` packages to pick and keep in step.
- **Types from your server.** `s3Upload<typeof route>` reads the result, input and meta types from the route. In Uppy you write the response type by hand and hope it matches.
- **The server side is included.** `s3Handler` authorizes each batch, signs the exact size and type, checks the stored object before `onUploaded`, and gives you `verify` for forms. Uppy leaves that to your app, or to Companion, a separate Node server.
- **The same rules on both sides.** Share one `accept`/`maxSize`/`maxFiles` object between browser and route. Uppy's restrictions run in the browser only.
- **No duplicate records.** `httpUpload` does not retry until you opt in, and gives each file a stable `idempotencyKey` to send from `headers`. Uppy's `xhr-upload` retries every failed `POST` 3 times, a 400 included, with no idempotency key, so a flaky network can create two records.
- **Errors you can branch on.** Every failure has a `code` from one fixed list, a `message` for the user and a `detail` for you. A failed Uppy file holds one `error` string that joins both, with no code to `switch` on.
- **Full state in every framework.** `useUploader` returns reactive files and status in React, Vue and Svelte. Uppy's file state and event hooks are React only; Vue and Svelte get overall status and progress.

**How sendwich is built differently from Uppy:**

Uppy's plugins and events are what let it offer so many sources and UIs. The cost is that each uploader plugin handles cancel, pause, retry and remove itself. sendwich has no plugin system: you extend it through typed options such as `transform`, `onBeforeAdd` and `sign`.

- **Cancel works the same in every setup.** One store in `sendwich/client` holds every upload rule, and the React, Vue and Svelte hooks only subscribe to it. In Uppy, each uploader plugin listens on the core's emitter, which has more than 30 events, and handles cancel and remove in its own way. `xhr-upload` with `bundle` cannot cancel a single file at all.
- **A file is never in two states at once.** A file is in exactly one `status`, and TypeScript narrows on it: only `complete` has `result`, only `failed` has `error`. An Uppy file carries `isPaused`, `error`, `progress.uploadComplete` and `progress.complete` side by side, so the types allow a file that is paused and complete at once.
- **Stopping a file stops its work.** Every action is a pure step from one state to the next. The store compares the work each state needs, starts what is new and stops what is gone. Each piece of work runs as an [Effect](https://effect.website) fiber, so canceling, removing or unmounting interrupts it, which aborts its requests, its transform and the signal passed to your hooks. Uppy plugins listen for remove and cancel events and abort their own requests.
- **A wrong value tells you how to fix it.** Options, server answers, `sign` results and what your callbacks return are checked before they are used. A wrong option throws a `TypeError` that names it, and a wrong answer fails the file with a `detail` that names the problem. Uppy passes what `signRequest` returns straight into the request.
- **Tested with sessions nobody wrote by hand.** The uploader and the S3 upload have model tests: [fast-check](https://fast-check.dev) generates 5,000 random sequences of add, upload, pause, resume, cancel, retry and remove, and checks the store against a simple model after every step. The S3 test also fails if a part S3 acknowledged is sent again, or if a removed file leaves a multipart upload open. Uppy's tests are written case by case.

## Contribute

Read `AGENTS.md` first. The gate is `pnpm check && pnpm test && pnpm build`. `pnpm test` skips the S3 tests unless you set `SENDWICH_MINIO=1`; they then start their own MinIO in Docker.

The apps in [`examples/`](examples) show sendwich in Next.js, Nuxt, SvelteKit and plain TypeScript. [`examples/README.md`](examples/README.md) says how to run them.

## Acknowledgments

sendwich learns from [Uppy](https://github.com/transloadit/uppy) and [uploadthing](https://github.com/pingdotgg/uploadthing), which solved most of these problems first. It is built on [Effect](https://effect.website) and [tus-js-client](https://github.com/tus/tus-js-client), and tested with [fast-check](https://fast-check.dev).

## License

[MIT](LICENSE) © Merlijn Vos
