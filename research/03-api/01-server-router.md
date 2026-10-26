# Server: defining upload routes

## Setup and a typical router

```ts
// server/uploads.ts
import { createPuppy, PuppyError, publicAccess } from "puppy/server"
import { fsStorage } from "puppy/storage/fs"
import * as v from "valibot"             // any Standard Schema: zod, valibot, arktype (Effect Schema via Schema.toStandardSchemaV1)

type Context = { user: User | null }

const p = createPuppy<Context>()({                           // curried: Context explicit, formatError's return inferred
  storage: fsStorage({ directory: "./uploads" }),            // private by default: url is null unless you serve it
  secret: process.env.PUPPY_SECRET,                          // throws at startup if missing or < 32 bytes. [current, previous] rotates
  formatError: ({ error }) => ({ message: error.message, field: error.field ?? null }),   // typed `data` on client errors
})

export const uploadRouter = p.router({
  avatar: p
    .route({ accept: ["image/*"], maxSize: "4MB", maxFiles: 1 })   // static config, also what the client sees
    .authorize(({ ctx }) => {
      if (!ctx.user) throw new PuppyError("forbidden", "Sign in to change your avatar")
      return { userId: ctx.user.id }                               // claims: JSON, signed into the token
    })
    .key(({ claims, file }) => `avatars/${claims.userId}/${file.id}${file.ext}`)
    .onUploaded(async ({ claims, file }) => {
      await db.user.update({ where: { id: claims.userId }, data: { avatarKey: file.key } })
      return { avatarKey: file.key }                               // typed `result` on the client
    }),

  attachments: p
    .route({
      accept: { "image/*": { maxSize: "8MB" }, "application/pdf": { maxSize: "32MB" } },
      maxFiles: 10,                                                // per batch, not a quota
      input: v.object({ ticketId: v.string() }),                   // per request, required on the client
      fileMeta: v.object({ caption: v.optional(v.pipe(v.string(), v.maxLength(200))) }),
    })
    .authorize(async ({ ctx, input }) => {
      if (!ctx.user) throw new PuppyError("forbidden")
      const ticket = await db.ticket.find(input.ticketId)
      if (!ticket || ticket.ownerId !== ctx.user.id) throw new PuppyError("forbidden")
      return { ticketId: ticket.id, userId: ctx.user.id }
    })
    .onUploaded(async ({ claims, file }) => {
      const row = await db.attachment.upsert({                     // at-least-once: upsert on file.id
        where: { uploadId: file.id },
        create: { uploadId: file.id, ticketId: claims.ticketId, key: file.key, caption: file.meta.caption },
        update: {},
      })
      return { attachmentId: row.id }
    })
    .onError(({ error, claims, file }) => log.warn("upload failed", { error, claims, file })),

  publicLogo: p
    .route({ accept: ["image/png", "image/svg+xml"], maxSize: "1MB", maxFiles: 1 })
    .authorize(publicAccess),                                      // explicit and greppable. Save via form ref, no hooks
})

export type UploadRouter = typeof uploadRouter
```

Hook arguments:

```ts
authorize({ ctx, request, input, files })        // once per batch, before any byte moves
  files: { name, size, type, meta, relativePath }[]   // declared by client, re-checked while streaming
key({ claims, input, file })                      // runs at POST, before bytes exist. Default: `${file.id}${file.ext}`
onUploaded({ request, claims, input, file })      // per file, after bytes are stored. At-least-once
onError({ error, claims, input, file })
  file: { id, key, url, name, size, type, ext, meta }
  //  id:   server-minted, stable across retries
  //  type: the declared type, accepted at POST and verified by sniffing the first chunk at PUT
  //  ext:  derived from that type, never from the client's file name
```

Rules core enforces for every storage:
- `"image/*"` means raster images only. SVG (active content) must be listed as `"image/svg+xml"`.
- `key()` output with `..`, a leading `/`, `\`, NUL or control characters is rejected before `put`.
- Sizes: `"4MB"` = 4,000,000 bytes, `"4MiB"` = 4,194,304, or a plain number of bytes.
- `input` and `fileMeta`: the client is typed with `InferInput` and the hooks with `InferOutput`. Claims, input and results must be JSON-safe, checked with a mapped `JsonSafe<T>` so interfaces work too. A `Date` is a type error, and a `void` result becomes `null`.
- Keys under `.puppy/` are reserved for receipts.

**Pros**
- `authorize` is a required stage, so a route without it is not assignable to `p.router`. Public routes say `publicAccess` out loud.
- The staged chain infers `claims` from `authorize` into `key`, `onUploaded` and `onError` regardless of the order you write them in. Both reviewers verified with `tsc` that the single-object form breaks when reordered.
- `.route({...})` holds the static config. `routeConfig()` sends only its restriction data to the client (accept, sizes, counts, whether input is required), never schemas or storage. Behavior lives in the stages.
- `claims` (signed token data) and per-file `meta` have distinct names, unlike uploadthing's overloaded `metadata`.
- Server-minted ids, ext from the accepted type, a sniff check on the first chunk, and key sanitization close the path-traversal and stored-XSS holes by default. Because the key is fixed at POST, the same flow works for presigned uploads later.
- `.key()` gives you control over storage layout, which uploadthing hides.

**Cons**
- Five method names to learn (`route`, `authorize`, `key`, `onUploaded`, `onError`), and it reads close to uploadthing's builder.
- `createPuppy<Context>()({...})` is curried, an odd shape that exists only so TypeScript can infer `formatError` while you name `Context`.
- Claims must be small and JSON, because they ride in the token.
- `ctx` isn't available after authorize (PUTs carry a token, not a session). Anything later hooks need goes into claims.
- At-least-once `onUploaded` pushes idempotency onto the user (upsert on `file.id`).

**Alternatives**
- One object per route (`p.route({ accept, authorize, onUploaded })`). It's more compact and greppable, but inference silently depends on property order.
- Optional `authorize` with public as the default. It's less typing for demos, and both reviewers rejected it as a footgun.
- Store claims server-side keyed by token. That allows large claims but needs a store, which costs the zero-infra setup.
