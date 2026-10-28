# Server: defining upload routes

## Setup and a typical router

```ts
// server/uploads.ts
import { createPuppy, PuppyError } from "puppy/server"
import { fsStorage } from "puppy/storage/fs"
import * as v from "valibot"             // any Standard Schema: zod, valibot, arktype (Effect Schema via Schema.toStandardSchemaV1)

type Context = { user: User | null }

declare module "puppy/server" {
  interface Register {
    errorData: { message: string; field: string | null }    // typed `data` on client errors, app-wide
  }
}

const p = createPuppy<Context>({
  formatError: ({ error }) => ({ message: error.message, field: error.field ?? null }),   // must return the registered shape
  secret: process.env.PUPPY_SECRET,                          // throws at startup if missing or < 32 bytes. [current, previous] rotates
  storage: fsStorage({ directory: "./uploads", publicUrl: "/files" }),   // publicUrl: the mount where the router serves files
})

export const uploadRouter = p.router({
  avatar: p.route({
    accept: ["image/*"],                                     // static config, also what the client sees
    authorize: ({ context }) => {
      if (!context.user) throw new PuppyError("forbidden", "Sign in to change your avatar")
      return { userId: context.user.id }                     // claims: JSON, signed into the token
    },
    key: ({ claims, file }) => `avatars/${claims.userId}/${file.id}${file.ext}`,
    maxFiles: 1,
    maxSize: "4MB",
    onUploaded: async ({ claims, file }) => {
      await db.user.update({ where: { id: claims.userId }, data: { avatarKey: file.key } })
      return { avatarKey: file.key }                         // typed `result` on the client
    },
    read: "public",                                          // anyone may GET /files/avatars/...
  }),

  attachments: p.route({
    accept: { "image/*": { maxSize: "8MB" }, "application/pdf": { maxSize: "32MB" } },
    authorize: async ({ context, input }) => {
      if (!context.user) throw new PuppyError("forbidden")
      const ticket = await db.ticket.find(input.ticketId)
      if (!ticket || ticket.ownerId !== context.user.id) throw new PuppyError("forbidden")
      return { ticketId: ticket.id, userId: context.user.id }
    },
    input: v.object({ ticketId: v.string() }),               // per request, required on the client
    maxFiles: 10,                                            // per batch, not a quota
    meta: v.object({ caption: v.optional(v.pipe(v.string(), v.maxLength(200))) }),
    onError: ({ error, claims, file }) => log.warn("upload failed", { error, claims, file }),
    onUploaded: async ({ claims, file }) => {
      const row = await db.attachment.upsert({               // at-least-once: upsert on file.id
        where: { uploadId: file.id },
        create: { uploadId: file.id, ticketId: claims.ticketId, key: file.key, caption: file.meta.caption },
        update: {},
      })
      return { attachmentId: row.id }
    },
    read: ({ context, claims }) => claims.userId === context.user?.id,   // claims typed from authorize, no DB lookup
  }),

  publicLogo: p.route({
    accept: ["image/png", "image/svg+xml"],
    authorize: () => ({}),                                   // public upload, explicit and greppable. Save via form ref, no hooks
    maxFiles: 1,
    maxSize: "1MB",
  }),
})

export type UploadRouter = typeof uploadRouter
```

Keys are sorted, because the lint sorts them. `authorize` sorts before `key`, `onError`, `onUploaded` and `read`, which is the order TypeScript needs to infer `claims` into them.

Hook arguments:

```ts
authorize({ context, request, input, files })     // once per batch, before any byte moves
  files: { name, size, type, meta, relativePath }[]   // declared by client, re-checked while streaming
key({ claims, input, file })                      // runs at POST, before bytes exist. Default: `${file.id}${file.ext}`
onUploaded({ request, claims, input, file })      // per file, after bytes are stored. At-least-once
onError({ error, claims, input, file })
  file: { id, key, url, name, size, type, ext, meta }
  //  id:   server-minted, stable across retries
  //  type: the declared type, accepted at POST and verified by sniffing the first chunk at PUT
  //  ext:  derived from that type, never from the client's file name
read: "public" | ({ context, claims }) => boolean | Promise<boolean>   // per file GET under the storage's mount
  // no read: the route's files are never served (404). read on a storage with no mount: p.router throws
```

Rules core enforces for every storage:
- `"image/*"` means raster images only. SVG (active content) must be listed as `"image/svg+xml"`.
- `key()` output with `..`, a leading `/`, `\`, NUL or control characters is rejected before `put`.
- Sizes: `"4MB"` = 4,000,000 bytes, `"4MiB"` = 4,194,304, or a plain number of bytes.
- `input` and `meta`: the client is typed with `InferInput` and the hooks with `InferOutput`. Claims, input and results must be JSON-safe, checked with a mapped `JsonSafe<T>` so interfaces work too. A `Date` is a type error, and a `void` result becomes `null`.
- Keys under `.puppy/` are reserved for receipts.

**Pros**
- `authorize` is a required field, so a route without it is a type error, and `p.route` throws a `TypeError` for JavaScript callers. A public upload says `authorize: () => ({})` out loud, and its claims type is `{}`.
- A route is one object, so it has no stage order to learn and no runtime "no authorize stage" check. The staged chain existed only to carry inferred types between stages, and TypeScript's in-order inference over the object literal carries them the same way (`research/decisions.tsv`, phase `public-api`).
- The read rule sits on the route beside `authorize`, so `read` gets that route's `claims` typed with no second options object. Before, the write rule and the read rule lived in two files although the read rule takes the route's own claims.
- `routeConfig()` sends only the restriction data to the client (accept, sizes, counts, whether input is required), never schemas, storage or hooks.
- `claims` (signed token data) and per-file `meta` have distinct names, unlike uploadthing's overloaded `metadata`.
- Server-minted ids, ext from the accepted type, a sniff check on the first chunk, and key sanitization close the path-traversal and stored-XSS holes by default. Because the key is fixed at POST, the same flow works for presigned uploads later.
- `key` gives you control over storage layout, which uploadthing hides.

**Cons**
- Inference follows property order. A hook written above `authorize` sees `claims` as `unknown` and fails to typecheck. Sorted keys put `authorize` first, so the lint keeps the order, but an app without that lint must keep it by hand.
- Custom error data is declared once, by augmenting the `Register` interface of `puppy/server`. The augmentation is global to the program, so an app has one error shape for every router.
- Claims must be small and JSON, because they ride in the token.
- `context` isn't available to `key`, `onUploaded` or `onError` (PUTs carry a token, not a session). Anything those hooks need goes into claims. `read` gets the context of the request that reads the file.
- At-least-once `onUploaded` pushes idempotency onto the user (upsert on `file.id`).

**Alternatives**
- The staged builder (`p.route({...}).authorize(...).key(...)`), the previous design. It inferred `claims` in any order, but it had five method names that read close to uploadthing's builder, and it left the read rule to a separate serve map.
- An error data type parameter inferred from `formatError`. It threaded through 14 public types and forced the curried `createPuppy<Context>()({...})`, all for one app-wide shape.
- Optional `authorize` with public as the default. It's less typing for demos, and both reviewers rejected it as a footgun.
- Store claims server-side keyed by token. That allows large claims but needs a store, which costs the zero-infra setup.
