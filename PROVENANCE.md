# Provenance

puppy bans comments in code (`no-comments/no-comments`). Credit for borrowed code lives here instead.

| Code | Origin | Notes |
| --- | --- | --- |
| Root tooling (`package.json` scripts, `tsconfig.base.json`, `oxlint.config.ts`, `oxfmt.config.ts`, `turbo.json`, `lefthook.yml`, CI) | rat-stack, 2026-10-25 | Trimmed to pnpm, Oxlint, Oxfmt, and patched `tsc`. No effect-tsrs, tsrs, varlock, or XState. |
| `tools/oxlint/anti-slop/` | [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) at `c44ef22`, MIT, via rat-stack | Vendored and owned; see `UPSTREAM.md` there. Its local changes were made in rat-stack. |
| `scripts/oxlint-plugin-no-comments.ts` | rat-stack | Copied unchanged. |
| `scripts/oxlint-plugin-effect-tests.ts` | [t3code](https://github.com/pingdotgg/t3code) `oxlint-plugin-t3code/rules/no-manual-effect-runtime-in-tests.ts`, via rat-stack | Adapted. |
| `scripts/oxlint-plugin-patterns.ts` | rat-stack `rat-stack-patterns` | Kept the four generic Effect lifetime rules. Dropped the Alchemy, Durable Object, contract, flag, and XState cases. Lifetime guidance from [effect-cloudflare-foldkit-template](https://github.com/just-be-dev/effect-cloudflare-foldkit-template) at `04851db` (MIT); `shared-waiters` adapts drovr's `tools/oxlint/drovr-layers/shared-waiters.ts` at `13f075b3`. |
| `scripts/oxlint-plugin-boundaries.ts` | rat-stack `rat-stack-boundaries` | Rewritten for puppy's entry table. Keeps the import-direction and browser-globals ideas; the zones come from `research/03-api/`. |
| `AGENTS.md` | rat-stack `AGENTS.md` | Structure kept: stack, commands, where code goes, terms, project law, autonomy and sign-off. Content rewritten for puppy. |
| `packages/puppy/src/server/standard-schema.ts` | [`@standard-schema/spec`](https://github.com/standard-schema/standard-schema) 1.1.0, MIT | The spec invites libraries to copy its types. Flattened from the `StandardSchemaV1` namespace because `typescript(no-namespace)` rejects namespaces, with its comments dropped. `test/server/standard-schema.test.ts` proves each copy equals the spec's type, with the package as a devDependency only. |
