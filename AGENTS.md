# Agent instructions

sendwich is a client library for uploading files to the app's own backend or a bucket the app owns; it never receives an upload. `README.md` describes the product.

The gate before calling a change ready is `pnpm check && pnpm test && pnpm build`.

## Code

- Internals are Effect v4: fallible steps return an Effect, `Result` or `Option`, and failures are tagged errors. Effect Schema parses every server boundary. The zones that ship to the browser (`#protocol`, the client and every entry that imports it) never import Schema, and lint enforces it: they check with plain functions and `effect/Predicate` type guards the values that would fail silently or far from their cause, such as option values, what user callbacks return and the route reply fields later requests use. They skip what TypeScript already rejects, such as an option of the wrong type. The public API is plain JavaScript (Promises, callbacks, framework-native state) and no public export names an Effect type. Bundle budgets are never bought by removing Effect.
- Types a public export names live in modules that export no Effect value, such as `#protocol/types`, `client/types.ts` or `server/s3-handler.ts`, imported with `import type`. Apps typecheck our `.d.ts` with `skipLibCheck` off, `lib` ES2022 and DOM, and no `@types/node`.
- Upload behavior (state transitions, restrictions, retries, messages) lives in `sendwich/client`, so every binding gets it. A binding only subscribes to the uploader store and returns framework-native state and prop getters.
- Client restrictions are a courtesy that saves a request; the app's backend is the authority.
- Errors: each failure has a code from the `UploadError` union. Its `message` is for the end user and names no option, URL, status or code; its `detail` is for the developer and says how to fix it. Add a case to `test/client/user-messages.test.ts` with each new error builder.
- Tests call the code the way a user does and assert the exact result they see. Anything with history (the uploader lifecycle, retries, concurrency) gets a model test over generated command sequences. Plant a bug before trusting a new test.
- Lint debt only shrinks: every `oxlint-disable-next-line`, `@ts-expect-error` or Effect diagnostic override names its rule and carries `-- <reason>`. When you find a bad pattern, add a lint rule against it before cleaning it up.
- Borrowed code keeps its upstream license notice: a `LICENSE` beside a vendored directory, or the third-party section of the root `LICENSE` and, when the code ships, the package's `LICENSE`.
- A change an app developer can see adds a changeset (`pnpm changeset`), once sendwich has had its first release. Until then, `.changeset/first-sendwich-release.md` covers every change. The release workflow turns the changesets into the version PR and the changelog.
- Before writing or reviewing Effect code, read the installed `effect` package's `AGENTS.md`, then the mirrors in `.agent_sources/` (`pnpm vendor:agent-sources`). Check uploadthing's and uppy's source there before inventing an approach they already solved.

## Zone table

`sendwich/<entry>`, each framework binding included, lives in `packages/sendwich/src/<entry>/`, whose `index.ts` is its public surface. `sendwich-boundaries` enforces the imports.

| Entry | Job | May import |
| --- | --- | --- |
| `#protocol` | Private. What every end must agree on: restriction matching, size parsing, S3 request shapes, part layout, SigV4 | nothing |
| `sendwich/client` | `httpUpload`, `s3Upload`, `tusUpload`, `signWithCredentials`, the uploader store and per-file lifecycle | `#protocol` |
| `sendwich/server` | `s3Bucket` (`url`, `remove`), `s3Handler`, `verify` | `#protocol` |
| `sendwich/dom` | Dropzone, file input and paste bindings | `sendwich/client` |
| `sendwich/image` | Transforms users pass in; nothing imports it, so apps without images ship no canvas code | `sendwich/client`, types only |
| `sendwich/react`, `sendwich/vue`, `sendwich/svelte` | Bindings over the uploader store | `sendwich/client`, `sendwich/dom`, their framework |

## Terms

- **Handle**: what `httpUpload(options)` returns: `upload(files)` for one batch, `uploader()` for a stateful store.
- **Uploader**: the stateful store a binding renders; its file state is the `UploadFile` union, keyed on `status`.
- **Input** is per batch, **meta** is per file.
- **Bucket**: what `s3Bucket(options)` returns: the one place that holds a bucket's endpoint, region and credentials. Routes take it as `bucket`, and server code calls its `url` and `remove`. It shows only those methods, so logging it prints no credential.
- **Grant**: the signed, 24-hour authorization `s3Handler` issues per file. Every later request for that file carries it, and the route presigns and confirms only within it.

## Sign-off

- **Ask first** (one question, with your recommendation): a change to an existing public export's shape, or to the request `httpUpload` sends.
- **Owner sign-off**: adding or changing a dependency; loosening `oxlint.config.ts`, the diagnostics in `tsconfig.base.json`, or `lefthook.yml`; adding a zone; publishing, which the release workflow does when the owner merges its version PR.
- **Never**: a hook bypass such as `--no-verify`, force-pushing, `npm publish`. When a hook fails, fix the failure. Update this file when a convention changes.
