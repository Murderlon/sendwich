# The S3 route

`s3Handler` (`packages/puppy/src/server/`) is puppy's one server piece. It runs in a TypeScript backend as one `POST` route, authorizes uploads to S3, and presigns them. It never receives bytes and stores nothing. It sends S3 two kinds of request itself, one to create each multipart upload and one `HEAD` per confirmed upload or `verify`, so it runs on serverless and edge runtimes. It calls the app's `onUploaded` to record each finished upload. `s3Upload({ endpoint })` (`packages/puppy/src/client/s3-upload.ts`) is its client.

## Why it exists

`s3Upload({ sign })` asks the app to write a signing endpoint. A correct one must:

- authenticate the user;
- check every key the browser proposes;
- enforce sizes and types.

A URL presigned for `host` alone enforces neither size nor type, so most hand-written endpoints let a client store any object at any size. `s3Handler` is that endpoint written once. `sign` stays for backends in other languages and for browsers signing with STS credentials.

## Shape

Four JSON messages reach one route. `#protocol` (`packages/puppy/src/protocol/endpoint.ts`) defines them, and both ends parse them with the same schemas.

- **Start.** `{ type: "start", files: [{ name, size, type }], input? }`. The route:
  - parses each type to its bare media type;
  - checks `accept`, `maxSize` and `maxFiles`;
  - parses `input` with the optional Standard Schema;
  - runs `authorize` once for the batch.

  `authorize` returns `{ owner, key }` or `{ deny }`. Each file gets `{ key, grant, partSize }`, and the answer says `complete: true` when the route has `onUploaded`. A refusal answers `{ code, detail, message }`. A refused input or meta adds `issues: { file, path, message }[]`, with `file` the file's name for a meta issue and `null` for an input issue, so the app can point at the field to fix.
- **Open.** `{ type: "open", grant }`. The route creates the multipart upload at S3 itself, with the granted content type, and answers `{ uploadId, grant }`. The new grant also names the upload id.
- **Sign.** `{ type: "sign", grant, operation, uploadId?, partNumber? }`. The route verifies the grant and presigns one operation on the granted key, for 15 minutes or the grant's remaining life, whichever is shorter. It answers `{ url, headers }`. Parts, completion and abort need a grant that names their `uploadId`.
- **Complete.** `{ type: "complete", grant }`, sent only when the start answer said `complete: true`, after S3 accepts the bytes. The route opens the grant, sends one `HEAD`, compares the size and type, and calls `onUploaded` with the stored object, the grant's owner, the request, and `url`. It answers `{ data }` with what the hook returned. An invalid or expired grant answers 403 `forbidden`. A missing or replaced object answers 409 `not_stored`. A route without the hook answers 400 `bad_input`.

A grant is `base64url(JSON { key, owner, size, type, partSize, expires })`, a dot, and an HMAC-SHA256 over `puppy-grant-v1`, the route's scope and the payload, keyed by the route's `secret`. The scope is the route's `name`, the bucket endpoint, and the route's per-file rules: the `accept` list, normalized and sorted, and `maxSize` in bytes. It is signed, not encrypted, so the owner must not be secret. Binding the grant to the endpoint stops a grant sealed for one bucket from signing into another. Binding it to the rules stops a grant from a lax route from passing `sign`, `open` or `verify` at a strict one. Binding it to the name keeps one route's grant from another route's hook and `verify`. Complete never runs `authorize`, so without the name an open route's grant would run the hook of an admin-only route with the same rules over the same bucket. Routes share grants only when they share a name, a bucket and a secret, and have the same rules. `maxFiles` is a batch rule, so it stays out of the scope.

The grant is how S3 enforces the upload:

| Operation | Signed beside `host` | Limit |
| --- | --- | --- |
| `putObject` | `content-length` = size, `content-type` = type | refused over 5 GiB, pointing to multipart |
| `uploadPart` | `content-length` = that part's length | part number at most `ceil(size / partSize)` |
| `completeMultipartUpload`, `abortMultipartUpload` | nothing more | the grant's upload id |

A client holding a grant can therefore write at most the granted bytes, with the granted type, at the granted key. MinIO enforces this. `test/s3/s3-handler.test.ts` shows a PUT one byte long, one byte short, or with another content type refused with `SignatureDoesNotMatch`.

## Content type

The route signs the media type without parameters when an `accept` entry names it exactly. A type that a wildcard matches, or that a route without `accept` takes, is signed as itself only when it is in `inertTypes` in `protocol/restrictions.ts`: image, audio and video types, PDF, plain text, CSV and JSON that browsers show without running script. Every other type, a file that `accept` takes only by extension, and a file with no valid media type are signed `application/octet-stream`. A `type/*` wildcard never matches `text/html`, `text/xsl` or an XML type, so `image/*` refuses an SVG.

Signing the claimed type as is was the original design. The first review broke it. `accept` compared a cut-down type, while the raw claim was signed, so `image/a,text/html` passed `image/*`, and browsers render a listed Content-Type as its last valid entry. That allowed stored HTML on an images-only route.

Issue #31 found that a wildcard and a route without `accept` still signed SVG and HTML. A list of script types to refuse was tried first, and review broke it. `text/xsl` runs script in Chromium, and S3 sends no `nosniff`, so Chromium reads `unknown/unknown` and `application/unknown` as HTML, and Firefox does the same with `application/x-unknown-content-type`. A list of types that are safe to sign does not depend on finding every type that runs script.

## Binding uploads to grants

The first design let the browser create the multipart upload with a presigned URL, so the route never saw the upload id. The second review broke that. With a key that repeats across grants, such as `avatars/<user id>`, a browser could open an upload under a large grant, then complete it with a later grant for one byte of another type. The route now creates every multipart upload, which costs one request from the route to S3 per multipart file, and seals the upload id into the grant.

## Client side

The client's strategy seam (`packages/puppy/src/client/strategy.ts`) already matched this split:

- `prepare(batch)` runs once per batch and sends the start message;
- a multipart file sends the open message and keeps the grant it answers for its parts, completion and abort;
- each file's plan signs one request at a time, so retry and multipart resume work unchanged.

A held file keeps its grant across retries, and its stage: fresh, open with the parts S3 acknowledged, or stored. A stored file's next attempt sends only the complete message. When the route refuses a grant with 403, or answers `not_stored` at complete, the file forgets its grant and stage. Each attempt looks the held file up again, so the next attempt, automatic or `retry(id)`, starts that file over with a new start message. The signed headers the route answers override the client's own, so the browser sends the content type the grant signed.

## Confirming an upload

S3 does not call back when an upload finishes, and the browser's report that it did proves nothing. The route therefore checks the object itself before it calls `onUploaded`. The check is the one `verify` runs: open the grant with the route's secret and scope, send S3 one `HEAD` request presigned for 60 seconds, and compare the stored size and type with the grant. The owner comes from the grant, so the app passes it nowhere. The check ignores the upload id, so the client sends the start grant for a multipart file too.

The first design kept the route out of saving. Its premise was that the app records the upload in its own endpoint. That premise produced, for each upload kind:

- a `token` on every result;
- the owner passed twice, once from `authorize` and once to `verify`;
- a second endpoint that called `verify` and `url`;
- a hand-written `fetch` to it, with a hand-typed answer;
- an effect in each component, with a ref that kept a re-render from saving twice.

The playgrounds showed all five in all three frameworks. Moving the save into the route that authorized the upload deletes them. The client gets the hook's return value typed from `typeof handler`, and the component reads `file.result`, as it does with `httpUpload`: in both, `result` is what the app's server answered. The hook's value replaces `key` and `token` rather than sitting beside them, so the hook decides what the page gets. The value crossed JSON, so its type is the JSON round trip of the hook's return: a `Date` arrives as a string, and functions and `undefined` drop out of objects. The input type is what the route's schema accepts, not what it parses to, because the browser sends it before the route parses it.

The route has no state, so it cannot tell a first complete message from a replay. The client can send complete again with the same grant until it expires, after a lost answer or on purpose. `onUploaded` must therefore be idempotent, keyed on `object.key`. A browser that closes after S3 stores the bytes never sends complete, so the hook never runs for that object. The app cleans up objects that no record names.

`verify` and `token` stay for routes without a hook, because the two answer at different moments. `onUploaded` runs when the file lands, which fits a record that exists already. `verify` runs when the record is about to exist, as in a form that submits the token with its other fields, or a backend in another language behind the TypeScript route. The same form through a hook needs a table of unattached files, an upsert, and an ownership check the app writes itself, while `verify` takes the owner as a required argument and needs one column. `verify` answers what S3 holds at the moment it runs, and so does the check before the hook. Neither closes the window in which a grant holder can upload to the key again, so an app that processes the object still copies it to a final key first.

`url(key)` presigns a `GET` for an hour by default, so the app reads a private object without a public bucket. It signs any key in the bucket, which leaves the read check to the app. The hook receives `url` as an argument, because a handler whose `onUploaded` calls its own `url` fails to typecheck with TS7022.

## Decisions and their alternatives

| Alternative | Why not |
| --- | --- |
| A builder and router keyed by upload name, as in uploadthing | Each upload kind gets its own route file, so the framework already routes by name. uploadthing's client reads restrictions from a GET config endpoint, which puppy removed in 087f854 so the store could admit files synchronously. A rules object both sides import carries the restrictions at runtime and in types. |
| Client helpers generated from the router's type, as uploadthing's `generateReactHelpers<typeof router>()` | The route is already one value per upload kind, so `s3Upload<typeof avatars>` reads its input and hook types with one generic. A generated helper set would add a second entry point per framework and still need the rules object for synchronous restrictions. |
| The request path as the route's name in the scope | `verify` runs in another endpoint, such as a form's handler, with no request to the route. The name is an option, so both see the same scope. |
| A required `onUploaded`, with no `verify` or `token` | One path is simpler, but a form then needs a row per unattached file and a hand-written ownership check. A hook still wins where a file may attach once, or where abandoned uploads should be found from the app's tables, and the app can choose it. |
| The hook's value at `file.result.data`, beside `key` and `token` | `file.result` would mean the server's answer in `httpUpload` and a wrapper around it here. A hook that wants the key returns it. |
| A `target` option for storages other than S3 | puppy never receives bytes, so a tus server would be the app's own. A second target can get its own function. |
| Presign every request at start, with no grant | The route would presign up to 10,000 part URLs in one answer. Expired URLs would end long uploads, and retry could no longer resume. |
| Run authorize on every sign, with the key the client proposes | Authorization would become a key-prefix check, and auth would run once per part. Nothing would bind the size. |
| Derive the HMAC key from the S3 secret | Role credentials rotate, which would invalidate grants mid-upload. |
| Sign `If-None-Match: *` so a grant writes only once | Apps that overwrite a fixed key, such as `avatars/<user id>`, could no longer replace the object. The README says instead that a grant holder can rewrite its key until the grant expires. |
| Record uploads only in an app endpoint that calls `verify`, with no hook in the route | This was the first design, and it was reversed. The objections to the hook were that it runs before a form's record exists, that a hook failing after the bytes are stored needs a new uploader state, and that its return value needs typing from route to client. A form flow has the hook insert a file row that no record owns yet and return its id. The failed-hook state is the held file's stored stage, whose retry sends only the complete message. The typing is one generic on `s3Upload`. Keeping the endpoint cost each app the five pieces listed in Confirming an upload. |
| Deduplicate replayed complete messages in the route | The route stores nothing, so it has no record of grants it already confirmed. Marking a grant used would need a store shared by every instance. The hook is idempotent instead, keyed on `object.key`. |
| Verify a key the client claims, by checking a key prefix and sending a `HEAD` | Its safety rests on a key convention, such as `avatars/<user id>/`, that puppy cannot enforce. The token carries the key, the owner, the size and the type under the route's signature. |

## What the route does not do

- **No server piece for `httpUpload`.** Its receiver is the app's backend, in any language, which authenticates the request itself. A token minted by a TypeScript route would make puppy own a token format every language must verify. A JWT or the app's session already does that job.
