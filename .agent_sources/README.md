# Agent source mirrors

Shallow git trees for source-first agent work. They are reference material, never runtime dependencies. Populate them:

```bash
pnpm vendor:agent-sources
pnpm vendor:agent-sources --refresh   # replace existing mirrors
```

Layout: `.agent_sources/github.com/<owner>/<repo>/`, with `.agent-source.json` metadata per mirror. Only this README is tracked.

| Path | Ref | Why |
| --- | --- | --- |
| `github.com/Effect-TS/effect` | `effect@<catalog pin>` | Effect v4 source and tests for the internals. The ref follows the `effect` entry in the `pnpm-workspace.yaml` catalog. |
| `github.com/kitlangton/effect-solutions` | `main` | Idiomatic Effect patterns |
| `github.com/pingdotgg/uploadthing` | `main` | File router, framework adapters, client, and Effect-based server internals. The closest prior art to puppy's API. |
| `github.com/transloadit/uppy` | `main` | Client core, restrictions, upload state, React/Vue/Svelte bindings, thumbnail and compressor plugins |

Read the installed `effect` package's own `AGENTS.md` before these mirrors, since it always matches the installed version.
