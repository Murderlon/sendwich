# Server: storage and the files API

## Storage is an interface, not a service

```ts
import { fsStorage } from "puppy/storage/fs"
import { memoryStorage } from "puppy/storage/memory"

fsStorage({ directory: "./uploads" })                                 // private: file.url is null. id defaults to "fs:./uploads"
fsStorage({ directory: "./public-uploads", publicUrl: "/files" })     // you mount the router's handler at /files too
memoryStorage()                                                       // tests. { publicUrl: "/files" } gives URLs and a mount

// Per-route override: public avatars here, private docs there
p.route({ accept: ["application/pdf"], authorize: () => ({}), storage: privateDocs })
```

Write your own as a plain object, checked with `satisfies Storage`. `createPuppy` and `p.route` validate it again at runtime.

```ts
import type { Storage } from "puppy/server"

export const myStorage = {
  id: "r2-main",                                               // stable identity, bound into tokens and refs
  put:    async (key, body /* ReadableStream */, { size, type, signal, ifAbsent, uploadId }) => { ...; return "written" },
          // ifAbsent and the key is taken: keep the existing object and resolve "exists" instead of overwriting.
          // Publish bytes and uploadId together, atomically and durably: nothing visible if body errors or signal aborts
  get:    async (key, { range } = {}) => ({ body, size, type, uploadId }) /* or null. range support optional. uploadId: the one put stored with these bytes */,
  head:   async (key) => ({ size, type, uploadId }) /* or null. uploadId: null for objects written without one */,
  delete: async (key) => { ... },
  url:    async (key, { expiresIn } = {}) => `https://cdn.example.com/${key}` /* or null when private */,
  mount:  "/files",                                            // optional: the URL path where the router serves this storage's files
} satisfies Storage
```

## Direct uploads: implement `presign` with your own SDK

A storage with `presign` makes every route on it upload straight to the bucket: authorize returns a `direct` target, the client PUTs the file to its URL with exactly the headers `presign` returned, and then posts `?route=<name>&action=complete` with the token. `presign(key, { size, type, uploadId, expiresIn, signal })` resolves `{ url, method: "PUT", headers }`. `expiresIn` is in seconds: the direct token's remaining lifetime, 3600 at authorize. puppy calls `presign` with the storage as `this`. The URL must be absolute http(s) without a username or password, and `headers` are the ones the browser sends with the PUT, so they cannot include `content-length`, `user-agent`, a method-override header, `x-puppy-token` or any other browser-forbidden header; sign those into the URL instead. puppy presigns before it reserves the key, so a rejected `presign` reserves nothing. A rejected `presign` fails authorize with a retryable `server` error, and a result outside this contract is a storage defect.

The signature must bind the exact size, the `Content-Type`, the `uploadId` metadata and a create-only precondition (`If-None-Match: *`), so the bucket refuses other bytes and never overwrites. `complete` verifies size, type, `uploadId` and a sniff of the first bytes again; a mismatch records a terminal rejected verdict and leaves the object in place (06-architecture D1), so take direct uploads under a prefix that is not served publicly. A client that never posts complete leaves an object with no hook run, which needs a sweeper.

No AWS adapter ships, but any presigned-URL backend is about 10 lines:

```ts
import { S3Client, PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3"   // works for S3, R2, MinIO
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import type { Storage } from "puppy/server"

const s3 = new S3Client({ region: "auto", endpoint: process.env.R2_ENDPOINT })
const Bucket = "uploads"

export const r2 = {
  id: "r2:uploads",
  presign: async (key, { size, type, uploadId, expiresIn }) => {
    const cmd = new PutObjectCommand({ Bucket, Key: key, ContentLength: size, ContentType: type,
                                       Metadata: { "puppy-upload-id": uploadId }, IfNoneMatch: "*" })
    const url = await getSignedUrl(s3, cmd, { expiresIn, signableHeaders: new Set(["content-length", "content-type", "if-none-match"]) })
    return { url, method: "PUT", headers: { "content-type": type, "x-amz-meta-puppy-upload-id": uploadId, "if-none-match": "*" } }
  },
  head: async (key) => { const o = await s3.send(new HeadObjectCommand({ Bucket, Key: key })).catch(() => null)
                         return o && { size: o.ContentLength!, type: o.ContentType!, uploadId: o.Metadata?.["puppy-upload-id"] ?? null } },
  put, get, delete: del, url,     // same SDK, used for receipts, files.put and serving
} satisfies Storage
```

Your own upload server works the same way. `presign` returns a URL on that server (for example a Node box running `toNodeHandler` with fs storage), signed with the shared `secret`. Your hooks keep running on serverless.

**Pros**
- Five methods, Promise-based, `ReadableStream` in and out. Any backend (disk, an R2 binding, Supabase, the GCS SDK, a DB blob column) fits without an SDK of ours.
- Create-only `put`, atomic publish with a per-object `uploadId` (object metadata, such as `x-amz-meta-*` on S3), and a stable `id` are the whole contract. A taken key is a value, `put` resolving `"exists"`, not a thrown class, so the check still works when a storage package bundles its own copy of puppy. Core keeps its receipts in the same storage under `.puppy/`, so retries are safe on any backend with no extra methods.
- When a storage has `presign`, clients upload straight to the bucket and the handler only sees JSON, so serverless body limits stop mattering. Without it, bytes go through the handler. Client code is the same either way.
- `url → null` represents private storage honestly instead of handing out a URL that 404s or leaks.

**Cons**
- Custom storages must implement create-only writes and atomic publish. Most object stores have both (`If-None-Match: *`, and objects only appear when the upload completes). A naive disk implementation gets them wrong, which the adapter test kit has to catch.
- Direct uploads need CORS on the bucket (allow `PUT` from your origin with the presigned headers, expose `ETag`). That's a classic first-run failure, so the client's `network` error and the final `server` error on a bucket 403 both name the bucket's CORS rules and URL expiry.
- If the client never calls `complete` (tab closed), the object sits in the bucket without a hook having run. That's the same orphan problem as unsubmitted refs, and it needs a sweeper later.
- Whether the bucket enforces signed `Content-Length` and `If-None-Match` varies by provider. `complete` re-checks, and a mismatched object stays, unreachable through puppy, until a sweeper removes it.
- fs storage needs the router's handler mounted at its `publicUrl` for any URL at all. That's one more route file in Next, though safer than `public/` (which Next only serves for files present at build time).

**Alternatives**
- Bind to an existing abstraction (unstorage, flydrive). Free drivers, but no streaming size enforcement, create-only, or presign hook.
- A `defineStorage` helper, the previous design. It ran the same check `createPuppy` already runs, so it only duplicated `satisfies Storage`.
- Ship an S3 adapter in the MVP. You deferred it, and the interface leaves room for it.

## The files API (server SDK), scoped by route

```ts
const avatars = uploadRouter.files.avatar                 // storage, key rules and type sniffing of that route

await avatars.put("imports/logo.png", await fetch(remoteUrl), { type: "image/png" })  // ReadableStream | Blob | Uint8Array | Response
// a taken key rejects with PuppyError "bad_input", field "key"
await avatars.url(key, { expiresIn: "5m" })               // string | null
await avatars.head(key)                                    // { size, type } | null
await avatars.delete(key)
```

## Trusting what a form submits: file refs

Every completed upload returns a `ref`: an opaque, signed string binding route, storage id, key, claims and expiry. A form or server action posts refs, never raw keys or URLs.

```ts
// server action / form handler
const session = await requireSession()

const avatar = await uploadRouter.files.avatar.verify(form.get("avatar"))          // FormDataEntryValue | null
//    ^? { id; key; url: string | null; size; type; claims: { userId: string }; delete(): Promise<void> }
if (avatar.claims.userId !== session.userId) throw forbidden()

const docs = await uploadRouter.files.attachments.verifyAll(form.getAll("attachments"), { min: 1, max: 10 })
// throws RefError { code: "missing" | "invalid" | "expired" | "wrong_route" | "count" }
```

**Pros**
- Closes the classic hole where a form posts `avatarUrl=https://evil…` or another user's key. uploadthing leaves this to you.
- Lets you skip `onUploaded` and save on submit, which is how most CRUD apps want to work: upload first, persist with the form.
- `verify` lives on the route, so `claims` come back typed and a ref from another route fails with `wrong_route`.
- `verify` / `verifyAll` take exactly what `FormData.get` / `getAll` return.

**Cons**
- Refs expire (default 1 hour). A form left open overnight fails on submit, and the error must say so clearly.
- There are two ways to persist (in `onUploaded`, or on submit), so the docs must say when to use which.
- Uploaded-but-never-submitted files become orphans. The MVP has no sweeper, only `delete`.

**Alternatives**
- Return raw keys and tell users to check ownership. It's simpler, but insecure by default.
- `uploadRouter.files.for("avatar")` instead of property access. It avoids reserved names, but it's inconsistent with the client's `upload.avatar`.
- Orphan sweeping via a `pending/` prefix promoted by `verify(ref, { commit: true })`. A good post-MVP candidate.
