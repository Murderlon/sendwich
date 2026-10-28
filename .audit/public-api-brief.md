# Public API redesign: migration brief for test and example code

The source under `packages/*/src` already has the new API and passes typecheck and lint. Your job is to migrate the files you own to it. Do not edit anything under `packages/*/src`. If the source looks wrong, stop and report it instead of working around it.

Read `AGENTS.md` first. Its project law applies, in particular: no comments in code, tests call the code the way a user does and assert exact results, and every lint or diagnostic override names its rule with `-- <reason>`.

## What changed

### Server (`puppy/server`)

- `createPuppy<Context>(options)` is one call. The curried `createPuppy<Context>()(options)` is gone.
- A route is one object. The `.authorize().key().onUploaded().onError()` chain is gone.

  ```ts
  p.route({
    accept: ["image/*"],
    maxSize: "4MB",
    maxFiles: 1,
    input: Schema.toStandardSchemaV1(TicketInput),
    meta: Schema.toStandardSchemaV1(CaptionMeta),
    authorize: ({ context, input, files, request }) => ({
      userId: context.user.id,
    }),
    read: "public",
    key: ({ claims, input, file }) => `${claims.userId}/${file.id}${file.ext}`,
    onUploaded: ({ claims, input, file, request }) => ({ avatarKey: file.key }),
    onError: ({ claims, input, file, error }) => {},
  });
  ```

  Keep object keys sorted, because the lint sorts them. `authorize` is required. `p.route` throws a `TypeError` at definition time when `authorize` is not a function, with a message starting `puppy route options are not valid:`. A value that `p.route` did not build makes `p.router` throw `Route "<name>" was not built by p.route(...). Pass the value p.route returned.`

- `fileMeta` is renamed to `meta`. The hook argument `ctx` is renamed to `context`.
- `publicAccess` and `PublicAccess` are gone. A public upload uses `authorize: () => ({})`. Its claims type is `{}`.
- The read rule moved onto the route as `read: "public" | (({ context, claims }) => boolean | Promise<boolean>)`. A route without `read` never serves its files (404). `p.router` throws when a route sets `read` but its storage has no mount: `Route "<name>" sets read, but its storage "<id>" has no mount, so no URL path reaches its files. ...`.
- `router.serve`, `ServeOptions` and `ServeRule` are gone. `router.fetch(request, { context })` now also serves files. A GET or HEAD whose path is under a storage mount of a route with `read` is a file read. Every other request goes to the upload endpoint as before.
- `toNextFileHandler` and `toNodeFileHandler` are gone. Mount the same `toNextHandler` or `toNodeHandler` at the file path, such as `app.use("/files", toNodeHandler(router, { context }))`, or `export const { GET } = toNextHandler(router, { context })` in `app/files/[...path]/route.ts`.
- `puppyFastify` takes `{ router, context }` and the register `prefix`. The `serve` option is gone. It answers the upload endpoint at the prefix and file GET/HEAD under `<prefix>/*`. Register the plugin a second time with the storage mount as the prefix to serve files, such as `app.register(puppyFastify, { prefix: "/files", router, context })`.
- Error data has no type parameter. `Router<Context, Routes>`, `Puppy<Context>`, `PuppyOptions` (no generic). `$types` has `context` and `routes`, no `errorData`. Apps declare a custom error shape with module augmentation:

  ```ts
  declare module "puppy/server" {
    interface Register {
      errorData: { message: string; field: string | null };
    }
  }
  ```

  Do not add such an augmentation inside the package tests, because it is global to the whole typecheck program and changes every test. `formatError` must now return `ErrorData`, which defaults to `{ message: string }`.

- `Storage.put` resolves `"written"` or `"exists"` (exported type `PutOutcome`) instead of throwing `AlreadyExists`. With `ifAbsent: true` and a taken key it resolves `"exists"`. `AlreadyExists` is gone. `router.files.<route>.put` on a taken key now rejects with `PuppyError` code `"bad_input"`, field `"key"`, message `An object already exists at "<key>". Choose another key.`.
- `defineStorage` is no longer exported. Write a storage as a plain object checked with `satisfies Storage`. `createPuppy` and `p.route` still validate it at runtime.
- `memoryStorage({ id?, publicUrl? })`. The option `mount` is renamed `publicUrl`. `fsStorage` keeps `publicUrl`.
- `RestrictionConfig` is renamed `RouteConfig` (one route's limits). The old map type `RouteConfig<Router>` is renamed `RouterConfig<Router>`. `routeConfig(router)` is unchanged at runtime.
- No longer exported from `puppy/server`: `MaybePromise`, `JsonSafe`, `StandardSchemaV1`, `DefaultErrorData`, `RouteBuilder`, `AuthorizedRoute`, `RouteOptions`. New exports: `Register`, `ErrorData`, `ReadRule`, `RouteDefinition`, `PutOutcome`, `RouterConfig`.
- An async `authorize` now infers its claims correctly. Add a type test for it.

### Client (`puppy/client`) and DOM

- The `Data` type parameter is gone everywhere: `UploadError`, `FailedFile<Meta>`, `UploadFile<Result, Meta>`, `UploaderSnapshot<Result, Meta>`, `UploadResult<Result, Meta>`, `Uploader<Result, Meta>`, `UploaderOptions<T>`, `RouteClient<T>`.
- `clearRejections()` is gone. `dismissRejection(id?)` with no id clears every rejection.
- The uploader's overall `status` is `"idle" | "busy" | "complete"`. `"done"` is now `"complete"`.
- A canceled file has its own type `CanceledFile` (status `"canceled"`). `WaitingFile` is `"idle" | "preparing" | "queued"`.
- `UploadFiles` is gone. `upload(files)` takes `Iterable<File | DroppedFile>`.
- `retry.backoff` is gone.
- `Uploader.sourceAccept` is gone. The snapshot has `accept: readonly string[]`, the picker's types: the `sourceAccept` option when given, else the route config's patterns, else `[]`.
- `BoundUploader<Result, Meta>` replaces `ReactUploader`, `VueUploader` and `SvelteUploader`.
- `puppy/client` re-exports `RouteConfig` and `ErrorHint`, and exports `CanceledFile`.
- `DropzoneOptions` now has `paste?: boolean`. `ReactDropzoneOptions`, `VueDropzoneOptions` and `SvelteDropzoneOptions` are gone. `DropzoneUploader` is `Pick<Uploader, "add" | "getSnapshot" | "subscribe">`.
- Vue's `useDropzone` returns the named `VueDropzone`.

## How to work

1. Typecheck the package you are in with `timeout 300 npx tsc --noEmit -p <tsconfig>` and filter the output to your files. In `packages/puppy` the configs are `tsconfig.json`, `test/dom` and `test/image`. In the bindings use the package `typecheck` script's configs.
2. Run only your test files, such as `pnpm exec vitest run test/server` from the package directory. Other agents are running other test files in the same checkout at the same time.
3. Keep each test's behavior. When a test asserted on a removed API, rewrite it to prove the same behavior through the new API, such as `router.serve` tests through `router.fetch`. Delete a test only when the behavior it proved no longer exists, such as the builder's stage ordering, and say so in your report.
4. Add tests for the new behavior in your area, listed in your brief. Plant a bug in the source to see each new test fail, then revert the plant.
5. Format with `pnpm exec oxfmt <your paths>` and lint with `pnpm exec ultracite check <your paths>` from the repo root.
6. Do not commit. Report each file you changed, each test you deleted and why, each new test, and the final typecheck, lint and test output for your files.
