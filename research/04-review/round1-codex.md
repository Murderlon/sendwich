# Codex round 1

## Verdict per file

| file | verdict (APPROVE / CHANGE) | one-line reason |
|---|---|---|
| 00-overview.md | CHANGE | VERIFIED in draft. Retry, token, and wire-type contracts are incomplete. |
| 01-server-router.md | CHANGE | VERIFIED in draft and inference probe. Authorization is optional and inference depends on property order. |
| 02-server-adapters.md | CHANGE | VERIFIED in draft. File-serving examples lack an explicit access policy. |
| 03-storage-and-files.md | CHANGE | VERIFIED in draft. Private URLs, storage selection, and atomic writes need defined contracts. |
| 04-client-vanilla.md | CHANGE | VERIFIED in draft. Shared setup reads window, and approved client hooks are missing. |
| 05-react.md | CHANGE | VERIFIED in draft. Form refs have incompatible cardinality and the save example omits ownership validation. |
| 06-vue.md | APPROVE | VERIFIED against Vue docs. Getter inputs and the reactive return are viable; ref returns are an optional improvement. |
| 07-svelte.md | APPROVE | VERIFIED against Svelte docs. Attachment factories and state-backed getters fit Svelte 5.29+. |
| 08-image-processing.md | CHANGE | VERIFIED across drafts. Source-type filtering and final transformed-file validation conflict. |

APPROVE covers the framework-specific design, subject to shared-core changes below. VERIFIED identifies inspected draft facts, cited documentation, or a stated probe. UNVERIFIED identifies behavior that cannot be tested without puppy declarations or implementation. Snippets below are proposed APIs.

## Required changes (blocking, max 10, ranked)

1. `00-overview.md`, `01-server-router.md`, `03-storage-and-files.md`: Make retries preserve an immutable upload. VERIFIED in draft. PUT runs `onUploaded`, retries are enabled, and neither token reuse nor interrupted writes have a defined outcome. UNVERIFIED implementation risk. A lost response could cause another DB insert, and a reused token could replace bytes referenced by an existing ref. Proposal: mint a server-owned `uploadId`, bind the token to route, storage, key, validated descriptors, metadata, and expiry, and distinguish upload tokens from form refs. Require atomic create-only storage writes, cleanup on abort or validation failure, and reuse only when a receipt identifies the same upload. Enforce actual size and detected type before publishing bytes. Document completion hooks as at-least-once with a stable id, including callback failure after successful storage.

   ```ts
   put(key, body, { size, type, signal, uploadId, ifAbsent: true })
   onUploaded: ({ uploadId, file }) => db.attachment.upsert({
   	where: { uploadId }, create: { uploadId, key: file.key }, update: {},
   })
   ```

   Proposal: default fs and memory adapters own the small upload receipts; claims can remain in signed tokens without a separate database. Explicitly reject unrelated key collisions.

2. `01-server-router.md`, `02-server-adapters.md`, `05-react.md`: Require explicit authorization decisions. VERIFIED in draft. Omitted `authorize` makes a route public, and React's `saveProfile` omits the ownership check shown in `03-storage-and-files.md`. Proposal: require `authorize`, with an explicit `allowAnyone` helper for public routes. Every ref-consumption example must authenticate and authorize the current operation. Also specify the handler's default same-origin policy and explicit cross-origin configuration; an arbitrary `x-csrf` header has no protection unless the server validates it. VERIFIED against [OWASP's CSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).

   ```ts
   p.route({ accept: ["image/png"], maxFiles: 1 }).authorize(allowAnyone)
   const session = await requireSession()
   const avatar = await uploadRouter.files.verify(form.get("avatar"), { route: "avatar" })
   if (avatar.claims.userId !== session.userId) throw forbidden()
   ```

3. `01-server-router.md`: Use separate inference phases. VERIFIED with TypeScript 5.4.5 and a minimal modeled signature. The ordered example inferred `string`; moving the consuming callback first produced TS18046, `claims is of type unknown`. The staged async version inferred `string`. VERIFIED against [TypeScript's inference documentation](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-7#improved-function-inference-in-objects-and-methods). UNVERIFIED for puppy itself because declarations do not exist. Proposal: infer schemas, then claims, then completion output in separate calls. Require a declaration-level compile example for async authorization, schema transforms, client input requirements, and inferred results before accepting a different shape.

   ```ts
   p.route({ accept: ["image/*"], maxFiles: 1, input: inputSchema })
   	.authorize(async ({ ctx, input }) => ({ userId: requireUser(ctx).id }))
   	.handle({ key: ({ claims, file }) => `${claims.userId}/${file.id}`,
   		onUploaded: async ({ file }) => ({ key: file.key }) })
   ```

4. `02-server-adapters.md`, `03-storage-and-files.md`, `00-overview.md`: Make private delivery representable and public delivery deliberate. VERIFIED in draft. Fs publishes everything under `publicPath`, completed files always have a URL, and file handlers have no authorization argument. VERIFIED against [OWASP's upload guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html), which covers unauthorized retrieval and active uploaded content. Proposal: allow storage without a public URL, represent that as `url: null`, and require explicit public serving or a download authorization callback. Default downloads to attachment disposition with `nosniff`; permit inline rendering only through an explicit safe policy.

   ```ts
   fsStorage({ directory: "./private-uploads" })
   url(key, options): Promise<string | null>
   toNextFileHandler(uploadRouter, {
   	route: "attachments", context,
   	authorize: ({ ctx, key }) => canReadAttachment(ctx.user, key),
   })
   ```

5. `03-storage-and-files.md`: Address the storage backend in the files SDK. VERIFIED in draft. Routes can override storage, while `files.delete(key)`, `head(key)`, and `url(key)` carry only a key. No selection rule is specified. Proposal: make operations route-scoped, and bind refs and upload receipts to that route's stable storage identity. Define what happens when a route's storage configuration changes.

   ```ts
   const attachments = uploadRouter.files.for("attachments")
   await attachments.delete(key)
   await attachments.head(key)
   await attachments.url(key, { expiresIn: "5m" })
   ```

6. `00-overview.md`, `01-server-router.md`, `04-client-vanilla.md`: Define the JSON boundary and schema input/output types. VERIFIED against [Standard Schema](https://standardschema.dev/). Schema inputs and validated outputs can differ, and validation can be async. VERIFIED in a Node probe. JSON changes a `Date` into a string and rejects `bigint`. VERIFIED in draft. Parsed input travels in tokens, but its encoding and completion-result restrictions are unspecified. Proposal: use schema input types for client input and editable metadata, schema output types in server hooks and validated completed metadata, and await validation. For MVP, require JSON-safe wire values, claims, parsed token payloads, and results; reject unsupported values rather than advertising false client types. Normalize a void completion result to `null`.

   ```ts
   type ClientInput<S extends StandardSchemaV1> = StandardSchemaV1.InferInput<S>
   type HookInput<S extends StandardSchemaV1> = StandardSchemaV1.InferOutput<S>
   onUploaded: ({ file }) => ({ createdAt: new Date().toISOString() })
   ```

7. `03-storage-and-files.md`, `05-react.md`: Make form refs round-trip with the right cardinality. VERIFIED in draft. `refInputProps` comma-joins several refs, but `files.verify` accepts one opaque ref and no list decoder exists. VERIFIED in a Node `FormData` probe and the [FormData documentation](https://developer.mozilla.org/en-US/docs/Web/API/FormData/getAll). Repeated names round-trip as separate values. Proposal: expose completed refs and render repeated hidden inputs, with a matching `verifyMany` API. Validate required count and route on the server, and document waiting for upload completion before submission. Provide `isBusy` covering preparation and upload so forms can gate submission.

   ```tsx
   {uploader.refs.map(ref => <input key={ref} type="hidden" name="attachments" value={ref} />)}
   <button disabled={uploader.isBusy}>Save</button>
   ```

   ```ts
   const attachments = await uploadRouter.files.verifyMany(form.getAll("attachments"), {
   	route: "attachments", min: 1, max: 10,
   })
   ```

8. `04-client-vanilla.md`, `05-react.md`: Make shared setup safe during SSR. VERIFIED in a Node probe. The module's `window.__PUPPY_CONFIG__` access throws `ReferenceError` outside the browser. VERIFIED against [React's external-store contract](https://react.dev/reference/react/useSyncExternalStore). SSR requires a matching server snapshot. Proposal: show a per-app client created from framework-provided config, without browser globals or server-side network work. Specify cached immutable snapshots and matching empty server/client initial uploader state. Specify lifecycle behavior under [React's development setup/cleanup replay](https://react.dev/reference/react/useEffect); UNVERIFIED whether the eventual binding handles it.

   ```tsx
   const [upload] = useState(() => createClient<UploadRouter>({ url: "/api/upload", config }))
   const uploader = useUploader(upload.attachments, { input: { ticketId } })
   ```

9. `00-overview.md`, `01-server-router.md`, `04-client-vanilla.md`: Restore the approved hooks and error contract. VERIFIED against `02-mvp-scope.md` and all nine drafts. Before-upload hooks, overridable messages, and a server error formatter are approved but have no API; `ErrorShape` is referenced without a definition. Proposal: expose an async cancellable batch hook, message overrides, and a formatter whose JSON return is inferred into client errors. Keep internal exceptions redacted by default. Define a snapshot-level error for config and authorization failures before a per-file PUT, and a per-file processing error for transform failures. Define which failures reject `upload()` and which enter its result.

   ```ts
   createPuppy<Context>()({ storage, secret, formatError: publicUploadError })
   upload.attachments.uploader({
   	onBeforeUpload: async ({ files, input, signal }) => validateBatch(files, input, signal),
   	messages: { size: ({ maxSize }) => `Choose a file smaller than ${maxSize}` },
   })
   type UploaderSnapshotError<E> = UploadError<E> | null
   ```

10. `04-client-vanilla.md`, `08-image-processing.md`: Validate the transformed file coherently. VERIFIED in draft. Type checks run before transformation and only size is explicitly rechecked afterward, although transforms can change MIME type. Thus the documented order rejects JPEG sources for a WebP-only destination. VERIFIED against the [HTML canvas specification](https://html.spec.whatwg.org/multipage/canvas.html). Unsupported encoding requests can produce PNG. Proposal: distinguish optional source-picker restrictions from destination restrictions; always validate final type and size before authorization. Normalize Blob results to a File with the actual MIME type and matching extension, preserve the uploader id and metadata, and define unsupported-format and transform-failure behavior.

   ```ts
   upload.avatar.uploader({
   	sourceAccept: ["image/jpeg", "image/png"],
   	transform: resizeImage({ format: "webp", unsupportedFormat: "error" }),
   })
   ```

## Suggestions (non-blocking, max 8)

- Prefer a plain object of refs in Vue, optionally wrapped in `reactive()` by callers. VERIFIED against [Vue's composable conventions](https://vuejs.org/guide/reusability/composables). Both shapes work, but refs retain reactivity when destructured.
- Specify keyboard behavior, accessible labeling, event/ref composition, and ignoring clicks on nested interactive controls for every headless binding. VERIFIED in draft. These contracts are not described. Getter functions such as `getRootProps(userProps)` would make composition explicit.
- Add `relativePath` to folder-derived descriptors and document whether folders are flattened. VERIFIED in draft. Folder drops are promised but paths are absent from the shown shapes. Treat paths as untrusted input, never as storage keys.
- Define single-file replacement and whether completed files count toward `maxFiles`. VERIFIED in draft. The auto-upload avatar example retains its completed file and shows no replacement operation.
- Consider optional Range support for custom storage, with file handlers advertising it only when supported. VERIFIED in draft. Custom storage currently must support Range.
- Keep the current framework route shapes. VERIFIED against official docs for [TanStack Start](https://tanstack.com/start/latest/docs/framework/react/guide/server-routes), [SvelteKit fallback handlers](https://svelte.dev/docs/kit/routing#server-Fallback-method-handler), [React Router resource methods](https://reactrouter.com/how-to/resource-routes), and [SolidStart APIEvent](https://docs.solidjs.com/solid-start/v2/building-your-application/api-routes). Add imports and declared version floors when examples become runnable.

## Things the draft gets right (keep)

- VERIFIED in draft. Plain Promises, callbacks, and framework-native state keep Effect out of the public API.
- VERIFIED in draft. One shared typed client and a fetch-style handler avoid framework-specific route definitions.
- VERIFIED in draft. Per-request input, per-file metadata, and signed authorization claims have distinct names and roles.
- VERIFIED in draft. Discriminated file states separate completed results from failures, and the one-shot API complements the stateful uploader.
- VERIFIED against [Svelte's attachment documentation](https://svelte.dev/docs/svelte/@attach). Attachment factories with cleanup are an appropriate Svelte 5.29+ choice.
- VERIFIED against the confirmed scope. Headless UI, fs and memory adapters, and deferred tus/S3 keep this MVP focused.
