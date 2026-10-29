# Agent instructions

This file is the repo law for agents and contributors. `research/` holds design notes and the reasoning behind decisions: read it for background before extending a subsystem. Where a note disagrees with the code, the code is right; fix the note or delete it.

## Stack

Pins live in `package.json` and the `pnpm-workspace.yaml` catalog, and stay exact. Use pnpm for every install.

- Every internal module is written with Effect v4: `#protocol`, the server, storages, adapters and the client internals. Effect Schema parses each boundary, fallible steps return an Effect, `Result` or `Option`, and failures are tagged errors. Only the public API consumers call is plain JavaScript: Promises, callbacks, and framework-native state. No Effect type appears in a public export. Bundle budgets are measured on the Effect build and never bought by removing Effect.
- TypeScript is patched by `@effect/tsgo` in `prepare`, so the Effect diagnostics in `tsconfig.base.json` fail `tsc`. Escape hatch for a real boundary: `// @effect-diagnostics-next-line <rule>:off -- <reason>`.
- Oxlint with Ultracite, the vendored anti-slop rules in `tools/oxlint/anti-slop/`, and the repo plugins in `scripts/oxlint-plugin-*.ts`. Oxfmt formats.

## Commands

- `pnpm check`: lockfile, typecheck, type-aware lint, format check.
- `pnpm test`: the lint-rule tests in `scripts/*.test.ts`, then every package's tests.
- `pnpm build`: package outputs.
- `pnpm fix`: rewrites files with Oxfmt and safe Oxlint fixes. Run it only when you intend to rewrite.
- `pnpm vendor:agent-sources`: populate the source mirrors listed in `.agent_sources/README.md`.

The gate before calling a change ready is `pnpm check && pnpm test && pnpm build`. Lefthook runs `check` and `test` on every commit; CI runs the full gate.

## Where code goes

puppy ships as one package, `puppy`, with subpath entries, plus one package per framework binding. Each entry is a directory, its `index.ts` is its public surface, and it imports other entries only by their public name. `puppy-boundaries` (`scripts/oxlint-plugin-boundaries.ts`) enforces this table; change the table here and the `zones` list there together.

| Entry | Home | Job | May import |
| --- | --- | --- | --- |
| `#protocol` | `packages/puppy/src/protocol/` | Private, through the package.json `imports` field. What crosses the wire and the rules both ends must agree on: request and response shapes, route config JSON, error codes, accept matching | nothing |
| `puppy/server` | `packages/puppy/src/server/` | `createPuppy`, routes, the router's `fetch` and `serve`, tokens, receipts, refs, the `Storage` interface, `routeConfig`, the files API | `#protocol` |
| `puppy/storage/fs`, `puppy/storage/memory` | `packages/puppy/src/storage/<name>/` | Built-in storages | `puppy/server` |
| `puppy/next`, `puppy/node`, `puppy/fastify` | `packages/puppy/src/<name>/` | Framework adapters over `router.fetch` | `puppy/server`, their own framework |
| `puppy/client` | `packages/puppy/src/client/` | `createClient`, the uploader store, the per-file lifecycle, restrictions, retries, progress | `#protocol`; `puppy/server` with `import type` only |
| `puppy/dom` | `packages/puppy/src/dom/` | Vanilla dropzone, file input, and paste bindings | `puppy/client` |
| `puppy/image` | `packages/puppy/src/image/` | `resizeImage` and other transforms | `puppy/client` with `import type` only |
| `@puppy/react`, `@puppy/vue`, `@puppy/svelte` | `packages/<framework>/src/` | Framework bindings over the uploader store | `puppy/client`, `puppy/dom`, their own framework |

Rules the table implies:

- **Browser code stays in browser entries.** Server-side entries never touch browser globals. `puppy/client` and the bindings are imported during SSR, so they read `window`, `document`, and friends only inside the function that needs them.
- **Nothing imports `puppy/image`.** Users pass a transform in, so apps without images ship no canvas code.
- **Adapters and bindings stay thin.** An adapter turns its framework's request into a `Request` for `router.fetch` and back. A binding subscribes to the uploader store and returns framework-native state and prop getters. Upload behavior (state transitions, restrictions, retries, messages) lives in `puppy/client`. When a binding needs new behavior, add it to the client so all four frameworks get it.
- **Built-in storages use the public `Storage` interface.** `fsStorage` and `memoryStorage` are plain objects that satisfy `Storage`, exactly like a user's R2 storage. When one needs more than the interface offers, the interface is missing it.
- **The server is the authority.** Every limit the client checks, the server checks again while streaming. A control-plane handle's restrictions come from the route config, never declared twice. A standalone handle declares them on `httpUpload`, and the app's backend is the authority that checks them again.
- **Shared code has one home.** Code both ends need goes in `#protocol`. Everything else lives in the one entry that uses it. A file outside an entry directory fails `puppy-boundaries/known-zone`.
- **Workspace code resolves to source.** Every `exports` and `imports` entry lists the `@puppy/source` condition first, pointing at `src/<entry>/index.ts`, and every package names it in its tsconfig `customConditions` and its Vitest `resolve.conditions` and `ssr.resolve.conditions`. Typecheck and tests then never read a stale `dist`. The tarball ships only `dist`, so consumers resolve `types` and `default`.
- Tests live in `packages/<package>/test/` and may import anything.

## Terms

Use these words in code, tests, and errors with these meanings.

- **Route**: one upload endpoint: static config, then the `authorize`, `key`, `onUploaded`, `onError` stages.
- **Claims**: JSON that `authorize` returns, signed into the token. **Input** is per request, validated by the route's schema. **Meta** is per file.
- **Token**: the signed grant the POST returns for each file. The client treats it as opaque.
- **Receipt**: core's record under `.puppy/receipts/<key>.json` that makes retries safe: `pending`, `stored`, `complete`.
- **Ref**: the signed string a completed upload returns, which forms post and `verify` checks.
- **Uploader**: the stateful client store a binding renders. Its file state is the `UploadFile` union, keyed on `status`.

## Project law

- **No comments in code.** `no-comments/no-comments` bans them; a comment that explains a workaround spreads the workaround. Put the reason in a name, a type, a test, or the commit message. Tool directives survive with the reason inline after `--`, as does a one-line `SAFETY:` invariant above a type assertion. Borrowed code keeps its upstream license notice: a `LICENSE` beside a vendored directory, or the third-party section of the root `LICENSE`, and of the package's `LICENSE` when the code ships.
- **Lint debt only shrinks.** Every `oxlint-disable-next-line`, `@ts-expect-error`, or Effect diagnostic override names its rule and carries `-- <reason>`. When you find a bad pattern, add a lint rule against it before cleaning it up.
- **Errors are part of the interface.** Each failure has a code from `#protocol`, keeps its source context, and says how to fix it. Fail at the boundary.
- **Parse at the boundary, trust inside.** Requests, tokens, refs, storage results, and user schemas are parsed where they enter. Internal code takes the parsed types.
- **Tests prove behavior.** Call the code the way a user does and assert the exact result they see. Delete tautological and change-detector tests. Anything with history, such as the uploader lifecycle, retries, receipts, and concurrency, gets a model test over generated command sequences. Plant a bug before trusting a new test: it must fail.
- **Source first.** Before writing or reviewing Effect code, read the installed `effect` package's `AGENTS.md`, then the mirrors in `.agent_sources/`. Check uploadthing's and uppy's source there before inventing an approach they already solved.

## Autonomy and sign-off

- **Do it**: fix your own failing check or hook, edit and test inside your task's scope, tighten a test or a lint rule, update this file when a convention changes.
- **Ask first** (one question, with your recommendation): a change to an existing public export's shape, or to the wire protocol in `#protocol`.
- **Owner sign-off**: adding or changing a dependency; any edit that loosens `oxlint.config.ts`, the diagnostics in `tsconfig.base.json`, or `lefthook.yml`; adding an entry to the table above; publishing.
- **Never**: `git … --no-verify` or any other hook bypass, force-pushing, `npm publish`. When a hook fails, fix the failure.
