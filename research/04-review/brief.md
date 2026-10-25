# Review brief: puppy API pseudo-code, round 1

You are one of two independent reviewers (one Codex, one Claude). The two of you must converge on these API designs. A coordinator applies changes between rounds. There are at most 2 rounds.

## Product context
- "puppy" is a new open-source file uploader. Goal: uppy's rich feature set + uploadthing's modern DX and server-integration architecture, but NOT coupled to a paid hosted service (pluggable storage instead).
- Built internally with Effect v4, but Effect is an implementation detail. The public API is plain JS/TS (Promises, callbacks, framework-native reactivity). Do not push Effect into the public API.
- uploadthing is generally the superior inspiration, but designs must not be blatant copies.
- Research: /home/merlijn/Code/puppy/research/uppy.md, /home/merlijn/Code/puppy/research/uploadthing.md, /home/merlijn/Code/puppy/01-feature-comparison.md. Source repos (read-only): /home/merlijn/Code/uppy, /home/merlijn/Code/uploadthing.

## Confirmed MVP scope (user-approved, do not re-litigate)
/home/merlijn/Code/puppy/02-mvp-scope.md. Key points: bytes go through the developer's own handler into a Storage interface (fs + memory adapters), protocol ready for presigned S3-style later. No tus, no S3 in MVP. Previews + client resize/compress. HEADLESS UI ONLY (no prebuilt components). Vanilla, React, Vue, Svelte 5. Server integrations for popular metaframeworks (Next, SvelteKit, Nuxt, React Router/Remix, Astro, TanStack Start, SolidStart) plus Express, Fastify, Hono.

## What to review
/home/merlijn/Code/puppy/03-api/*.md (00 to 08). Pseudo-code, no implementation. Judge developer experience and the right flexibility tradeoffs: type inference that actually works in TypeScript, security defaults, naming, consistency across frameworks, idiomatic per framework (React 19, Vue 3.5, Svelte 5 runes, current Next/SvelteKit/Nuxt/TanStack Start APIs), what's missing for common webapp upload needs within the MVP scope, and what's over-built.

## Output
Write ONLY your review file (do not edit 03-api files): the path is given in your task. Format, terse:

```
# <reviewer> round 1

## Verdict per file
| file | verdict (APPROVE / CHANGE) | one-line reason |

## Required changes (blocking, max 10, ranked)
1. <file>: <problem>. Proposal: <concrete API change, with a short code snippet>.

## Suggestions (non-blocking, max 8)
- ...

## Things the draft gets right (keep)
- ...
```

Only list a change as required if you'd refuse to sign off without it. Prefer concrete code over prose. Check technical claims (e.g. framework API names, TS inference behavior) against reality; say VERIFIED or UNVERIFIED for any factual claim you make.
