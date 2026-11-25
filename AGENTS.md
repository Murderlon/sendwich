# Agent instructions

This file is the repo law for agents and contributors. `research/` holds design notes and the reasoning behind decisions: read it for background before extending a subsystem. Where a note disagrees with the code, the code is right; fix the note or delete it.

## Stack

Pins live in `package.json` and the `pnpm-workspace.yaml` catalog, and stay exact. Use pnpm for every install.

- Every internal module is written with Effect v4: `#protocol`, the client internals, the DOM layer and the image transforms. Effect Schema parses each boundary, fallible steps return an Effect, `Result` or `Option`, and failures are tagged errors. Only the public API consumers call is plain JavaScript: Promises, callbacks, and framework-native state. No Effect type appears in a public export. Bundle budgets are measured on the Effect build and never bought by removing Effect.
- TypeScript is patched by `@effect/tsgo` in `prepare`, so the Effect diagnostics in `tsconfig.base.json` fail `tsc`. Escape hatch for a real boundary: `// @effect-diagnostics-next-line <rule>:off -- <reason>`. The examples are plain app code, so they extend `examples/tsconfig.base.json`, which drops the plugin.
- Oxlint with Ultracite, the vendored anti-slop rules in `tools/oxlint/anti-slop/`, and the repo plugins in `scripts/oxlint-plugin-*.ts`. Oxfmt formats.

## Commands

- `pnpm check`: lockfile, typecheck, type-aware lint, format check.
- `pnpm test`: the lint-rule tests in `scripts/*.test.ts`, then every package's tests.
- `PUPPY_MINIO=1 pnpm --filter puppy exec vitest run test/s3`: runs the `s3Upload` tests in `packages/puppy/test/s3/` against MinIO, which `test/s3/setup.ts` starts with Docker Compose. Without the variable they skip. CI runs them as a separate step after `pnpm test`, because running them beside every package's browser tests on a cold Vite cache timed out the React and Svelte iframes.
- `pnpm build`: package outputs.
- `pnpm fix`: rewrites files with Oxfmt and safe Oxlint fixes. Run it only when you intend to rewrite.
- `pnpm vendor:agent-sources`: populate the source mirrors listed in `.agent_sources/README.md`.

The gate before calling a change ready is `pnpm check && pnpm test && pnpm build`. Lefthook runs `check` and `test` on every commit; CI runs the full gate.

## Where code goes

puppy is a client library for uploading files over HTTP to the app's own backend, in any language. It ships as one package, `puppy`, with subpath entries, plus one package per framework binding. It never receives an upload: what receives the bytes is the app's own backend or a bucket the app owns. Its one server piece, `s3Handler`, runs in a TypeScript backend to authorize uploads, presign them, and confirm finished ones; it stores nothing, and its only outbound requests create a multipart upload or send the `HEAD` that confirmation and `verify` read. `s3Upload` sits beside `httpUpload` and uploads to S3 through presigned URLs. `tusUpload` sits beside them and uploads to a tus server through tus-js-client; it runs in the browser only, because tus-js-client's Node build cannot read a `File`, so its tests run in Chromium. Puppy owns its retries. tus-js-client's URL storage in `localStorage` is the one record of a tus upload's URL, so a retry, a resume and a page reload all continue at the server's offset. Each entry is a directory, its `index.ts` is its public surface, and it imports other entries only by their public name. `puppy-boundaries` (`scripts/oxlint-plugin-boundaries.ts`) enforces this table; change the table here and the `zones` list there together.

| Entry | Home | Job | May import |
| --- | --- | --- | --- |
| `#protocol` | `packages/puppy/src/protocol/` | Private, through the package.json `imports` field. The rules every end must agree on: restriction matching and size parsing, the S3 request shapes and part layout, SigV4 presigning. `#protocol/types` holds the types public declarations name, and imports no Effect | nothing |
| `puppy/client` | `packages/puppy/src/client/` | `httpUpload`, `s3Upload`, `tusUpload` and `signWithCredentials`, the uploader store, the per-file lifecycle, retries, progress | `#protocol` |
| `puppy/server` | `packages/puppy/src/server/` | `s3Handler`: the route that authorizes a batch, seals a grant per file, presigns each S3 request within it, and confirms each finished upload, plus `verify` and `url` for the app's backend | `#protocol` |
| `puppy/dom` | `packages/puppy/src/dom/` | Vanilla dropzone, file input, and paste bindings | `puppy/client` |
| `puppy/image` | `packages/puppy/src/image/` | `resizeImage` and other transforms | `puppy/client` with `import type` only |
| `@puppy/react`, `@puppy/vue`, `@puppy/svelte` | `packages/<framework>/src/` | Framework bindings over the uploader store | `puppy/client`, `puppy/dom`, their own framework |

Rules the table implies:

- **Read browser globals late.** `puppy/client` and the bindings are imported during SSR, so they read `window`, `document`, and friends only inside the function that needs them.
- **Public declarations need only ES2022 and DOM.** An app may typecheck with `skipLibCheck` off, a `lib` Effect's types do not build under, and no `@types/node`. A `.d.ts` keeps only the imports its exported declarations name, so put each type a public export names in a module whose exports name no Effect type, such as `#protocol/types`, `client/types.ts` or `server/s3-handler.ts`, never beside an exported Effect value such as those in `server/verify.ts`, and import it with `import type`. `packages/puppy/test/declarations.test.ts` typechecks an app that imports every entry from `dist` with `skipLibCheck` off, `lib` ES2022 and DOM, and no `@types/node`, and fails on any error or any declaration file outside puppy.
- **Nothing imports `puppy/image`.** Users pass a transform in, so apps without images ship no canvas code.
- **Bindings stay thin.** A binding subscribes to the uploader store and returns framework-native state and prop getters. Upload behavior (state transitions, restrictions, retries, messages) lives in `puppy/client`. When a binding needs new behavior, add it to the client so all four frameworks get it.
- **The backend is the authority.** The restrictions declared on `httpUpload` are a courtesy check that saves a request. The app's backend checks them again.
- **Code lives in the entry that uses it.** Code that more than one end must agree on lives in `#protocol`, which never reads a browser global. A file outside an entry directory fails `puppy-boundaries/known-zone`.
- **Workspace code resolves to source.** Every `exports` entry lists the `@puppy/source` condition first, pointing at `src/<entry>/index.ts`, and every package names it in its tsconfig `customConditions` and its Vitest `resolve.conditions` and `ssr.resolve.conditions`. Typecheck and tests then never read a stale `dist`. The one test that reads `dist` is `packages/puppy/test/declarations.test.ts`, which typechecks the published declarations and fails when `dist` is older than `src`. The tarball ships only `dist`, so consumers resolve `types` and `default`.
- Tests live in `packages/<package>/test/` and may import anything.

## Terms

Use these words in code, tests, and errors with these meanings.

- **Handle**: what `httpUpload(options)` returns: `upload(files)` for one batch, and `uploader()` for a stateful store.
- **Uploader**: the stateful client store a binding renders. Its file state is the `UploadFile` union, keyed on `status`.
- **Input** is per batch and **meta** is per file. Both reach the request through the `headers` and `fields` callbacks.
- **Grant**: what `s3Handler` answers per file at the start of a batch: the key, owner, size, content type and part size, signed with the route's secret over its name, bucket endpoint and per-file rules, and valid for 24 hours. Opening a multipart upload answers a new grant that also names its upload id. Every later sign request carries a grant, and the route presigns only within it. The complete message carries the start grant, and the route checks the stored object against it before it calls `onUploaded` with the grant's owner. On a route without `onUploaded`, the client result carries the start grant as `token`, which `verify` checks against the owner and the stored object.

## Project law

- **No comments in code.** `no-comments/no-comments` bans them; a comment that explains a workaround spreads the workaround. Put the reason in a name, a type, a test, or the commit message. Tool directives survive with the reason inline after `--`, as does a one-line `SAFETY:` invariant above a type assertion. Borrowed code keeps its upstream license notice: a `LICENSE` beside a vendored directory, or the third-party section of the root `LICENSE`, and of the package's `LICENSE` when the code ships.
- **Lint debt only shrinks.** Every `oxlint-disable-next-line`, `@ts-expect-error`, or Effect diagnostic override names its rule and carries `-- <reason>`. When you find a bad pattern, add a lint rule against it before cleaning it up.
- **Errors are part of the interface.** Each failure has a code from the `UploadError` union. Its `message` is for the end user: it comes from the table in `client/failure.ts` (or `refusalMessages` in `server/s3-handler.ts`, `refusedMessages` in `server/upload-refused.ts`, or the storage failure in `server/s3.ts`), or from text the app wrote, and names no option, URL, status or code. Its `detail` is for the developer: it keeps the source context and says how to fix it. `test/client/user-messages.test.ts` walks every error the client builds and every refusal `verify` throws; add a case there with each new builder. Fail at the boundary.
- **Parse at the boundary, trust inside.** Options, responses, and what user callbacks return are parsed where they enter. Internal code takes the parsed types.
- **Tests prove behavior.** Call the code the way a user does and assert the exact result they see. Delete tautological and change-detector tests. Anything with history, such as the uploader lifecycle, retries, and concurrency, gets a model test over generated command sequences. Plant a bug before trusting a new test: it must fail.
- **Source first.** Before writing or reviewing Effect code, read the installed `effect` package's `AGENTS.md`, then the mirrors in `.agent_sources/`. Check uploadthing's and uppy's source there before inventing an approach they already solved.

## Autonomy and sign-off

- **Do it**: fix your own failing check or hook, edit and test inside your task's scope, tighten a test or a lint rule, update this file when a convention changes.
- **Ask first** (one question, with your recommendation): a change to an existing public export's shape, or to the request `httpUpload` sends.
- **Owner sign-off**: adding or changing a dependency; any edit that loosens `oxlint.config.ts`, the diagnostics in `tsconfig.base.json`, or `lefthook.yml`; adding an entry to the table above; publishing.
- **Never**: `git … --no-verify` or any other hook bypass, force-pushing, `npm publish`. When a hook fails, fix the failure.
