# Server: framework integrations

The puppy handler is the control plane: config, authorize, and completion. Bytes go wherever the route's storage says. With fs or memory storage they stream through this handler. With a storage that implements `presign` they go straight to the bucket or upload server, and this handler only sees JSON. Every integration below is the same in both cases.

The core is one web-standard function:

```ts
uploadRouter.fetch(request: Request, opts: { context: () => Context | Promise<Context> }): Promise<Response>
```

- `context` is lazy. It runs only on the authorize POST and on a file read that a `read` function guards, not on config GETs or byte PUTs (those carry a signed token).
- The same function serves stored files. A GET or HEAD under the storage mount of a route with `read` is a file read. Every other request goes to the upload endpoint.
- Same-origin by default. The POST requires a matching `Origin`, and cross-origin needs `cors: { origins: [...] }`.

## Next.js App Router

```ts
// app/api/upload/route.ts
import { toNextHandler } from "puppy/next"
import { uploadRouter } from "~/server/uploads"
import { auth } from "~/auth"

export const { GET, POST, PUT } = toNextHandler(uploadRouter, {
  context: async () => ({ user: (await auth())?.user ?? null }),
})
```

## Next.js Pages Router

```ts
// pages/api/upload.ts
import { toNodeHandler } from "puppy/node"
export const config = { api: { bodyParser: false } }     // the PUT is a raw stream
export default toNodeHandler(uploadRouter, {
  context: async (req, res) => ({ user: await getSessionUser(req, res) }),
})
```

## SvelteKit

```ts
// src/routes/api/upload/+server.ts
import type { RequestHandler } from "./$types"
import { uploadRouter } from "$lib/server/uploads"

export const fallback: RequestHandler = ({ request, locals }) =>
  uploadRouter.fetch(request, { context: () => ({ user: locals.user }) })
// adapter-node: BODY_SIZE_LIMIT defaults to 512K. Raise it, or uploads fail with code "too_large", hint "BODY_SIZE_LIMIT"
```

## Nuxt / Nitro / h3

```ts
// server/api/upload.ts
export default defineEventHandler((event) =>
  uploadRouter.fetch(toWebRequest(event), { context: () => ({ user: event.context.user }) }),   // h3 v2: event.req
)
```

## React Router v7 / Remix

```ts
// app/routes/api.upload.ts
import type { Route } from "./+types/api.upload"

export const loader = ({ request, context }: Route.LoaderArgs) =>
  uploadRouter.fetch(request, { context: () => ({ user: context.user }) })
export const action = loader
```

## Astro

```ts
// src/pages/api/upload.ts
import type { APIRoute } from "astro"
export const prerender = false                         // required under output: "static"
export const ALL: APIRoute = ({ request, locals }) =>
  uploadRouter.fetch(request, { context: () => ({ user: locals.user }) })
```

## TanStack Start

```ts
// src/routes/api/upload.ts
const handle = ({ request }: { request: Request }) =>
  uploadRouter.fetch(request, { context: async () => ({ user: await getUserFromSession() }) })

export const Route = createFileRoute("/api/upload")({
  server: { handlers: { GET: handle, POST: handle, PUT: handle } },
})
```

## SolidStart

```ts
// src/routes/api/upload.ts
import type { APIEvent } from "@solidjs/start/server"
const handle = ({ request, locals }: APIEvent) =>
  uploadRouter.fetch(request, { context: () => ({ user: locals.user }) })
export { handle as GET, handle as POST, handle as PUT }
```

## Express

```ts
import { toNodeHandler } from "puppy/node"
app.use("/api/upload", toNodeHandler(uploadRouter, {
  context: (req) => ({ user: req.user ?? null }),           // passport, express-session, …
}))
```

## Fastify

```ts
import { puppyFastify } from "puppy/fastify"
await app.register(puppyFastify, {
  context: (req) => ({ user: req.user ?? null }),
  prefix: "/api/upload",                                    // Fastify only honors prefix in register options
  router: uploadRouter,
})
// registers its own content-type parser in its encapsulation context, so bodyLimit doesn't buffer the PUT
// answers every method at the prefix, and GET and HEAD under <prefix>/*. Register it again per storage mount to serve files
```

## Hono, Bun, Deno, Cloudflare Workers

```ts
app.all("/api/upload", (c) => uploadRouter.fetch(c.req.raw, { context: () => ({ user: c.get("user") }) }))
// Bun.serve({ fetch: (req) => uploadRouter.fetch(req, { context }) })
```

## Serving stored files (only when storage has no CDN)

Mount the same handler a second time, at the storage's `publicUrl` path. Core reads `.puppy/receipts/<key>.json` to find the key's route and claims, then applies that route's `read` rule from `01-server-router.md`. A route without `read`, or a key without a receipt, gets a 404.

```ts
// SvelteKit: src/routes/files/[...path]/+server.ts
export const GET: RequestHandler = ({ request, locals }) =>
  uploadRouter.fetch(request, { context: () => ({ user: locals.user }) })

// Next.js: app/files/[...path]/route.ts
export const { GET } = toNextHandler(uploadRouter, {
  context: async () => ({ user: (await auth())?.user ?? null }),
})

// Express
app.use("/files", toNodeHandler(uploadRouter, {
  context: (req) => ({ user: req.user ?? null }),
}))

// Fastify
await app.register(puppyFastify, {
  context: (req) => ({ user: req.user ?? null }),
  prefix: "/files",
  router: uploadRouter,
})

// Hono. A Bun.serve or Worker fetch that takes every path covers the mount already
app.on(["GET", "HEAD"], "/files/*", (c) => uploadRouter.fetch(c.req.raw, { context: () => ({ user: c.get("user") }) }))
```

The rule lives on the route, so each adapter passes only its framework's `context`. `claims` in `read` are typed from that route's `authorize`, with no options object to keep inline.

Every served file gets `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`. It is sent `Content-Disposition: attachment` unless its type is on the inline allowlist (raster images, audio, video). PDF stays off the default list until its rendering under `sandbox` is tested. Range requests and ETag are supported. `url` on completed files is non-null once the storage declares where it is mounted (`fsStorage({ directory, publicUrl: "/files" })`). `p.router` throws when a route sets `read` but its storage has no mount, because no URL path reaches its files.

## Skip the config fetch (SSR, every framework)

```ts
// any server loader: Next RSC, SvelteKit load, Nuxt, React Router loader, Astro frontmatter
import { routeConfig } from "puppy/server"
const uploadConfig = routeConfig(uploadRouter)       // RouterConfig<UploadRouter>: a RouteConfig per route
// pass uploadConfig.avatar to useUploader(upload.avatar, { config }) on the client
```

**Pros**
- `context` comes from each framework's own way of getting the user (`locals`, `event.context`, `req.user`, `auth()`), with no puppy-specific auth plumbing.
- Fetch-native frameworks need zero adapter code. Adapters exist only for Node, Fastify and Next's named exports, and h3 uses its own `toWebRequest`.
- One URL with query-string dispatch, so each file-based router needs a single route file and no catch-all.
- File serving is private unless you say otherwise. A route serves its files only when it sets `read`, and every file gets safe headers, so stored XSS from user uploads is off by default.
- One handler answers uploads and file reads, because the router already knows every storage mount. There is no `serve` method, no file-handler export per adapter, and no second options type (`research/decisions.tsv`, phase `public-api`).
- `routeConfig()` works in every SSR framework. uploadthing's equivalent is Next-only.
- Routes never import framework types, so one router can serve a Next app and a Hono worker.

**Cons**
- Only with a storage that has no `presign` (fs, memory): the bytes must reach that disk through your server, so they inherit its body limits (Vercel about 4.5 MB, SvelteKit adapter-node 512 KB by default). puppy reports these as `too_large` with a `hint`. With a presign-capable storage the adapter only handles small JSON requests (authorize, complete) and bytes go straight to the bucket or upload server.
- Next.js needs `GET, POST, PUT`. Forgetting `PUT` gives a 405 at upload time, not at build time.
- Astro needs `prerender = false` and SvelteKit needs `BODY_SIZE_LIMIT`. These are framework gotchas the docs must surface on each page.
- Serving from your app origin remains a second-best path even with safe headers. A separate file domain or CDN is better.
- The handler tells a file read from an upload request by path. A GET or HEAD outside every mount reaches the upload endpoint, so a path the URL parser normalizes out of the mount (`/files/%2e%2e/x`) answers the public route config instead of a 404.
- Fastify needs one registration per prefix, because a plugin cannot register routes outside its prefix or read the router's mounts through the public type.

**Alternatives**
- uploadthing-style per-framework builders, so hooks receive native `req`/`event`. More native types, but the router is locked to one framework.
- Path-based protocol (`/api/upload/avatar/…`). Nicer logs, but needs catch-all routes in Next, SvelteKit, Nuxt, Astro and React Router.
- A Nuxt module that auto-registers the route and auto-imports composables. Post-MVP.
