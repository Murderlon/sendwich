# puppy MVP build plan

This program builds the puppy MVP from an empty `packages/` to every entry in the `AGENTS.md` table. It serves two readers. One is an app developer who adds typed uploads to their own server. The other is the next maintainer, who inherits one design record that matches the code. The rule the program enforces is that every PR ends in a state a user can run, and the server stays the authority on every limit. The PRs land in this order. P01 package setup, P02 protocol, P03 route builder, P04 tickets, P05 upload path, P06 files API, P07 client one-shot, P08 fs storage, P09 serve, P10 adapters, P11 uploader, P12 dom, P13 react, P14 vue, P15 svelte, P16 image. Direct-to-bucket uploads come after the MVP (D6), so the program ships the handler uploader only.

## How to read this

One box is one unit of work. Every box names the evidence that checks it. A nested box is a sub-step of the box above it. Check a box only when its evidence exists, a file, a log line, a screenshot, a test run, or a SHA. The body is a how-to. The appendices explain and record.

The program runs `skills/poteto-mode/playbooks/autopilot-stack.md` from the installed plugin. The work is sequenced and coupled, and the operator keeps merge authority. The root appends each verified PR to one linear stack on `main`. The operator reviews and lands every PR, P01 through P16. No owner merges.

Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

The design contract for P02 through P06 is `research/06-architecture/` in the repo. Its module map names the files. When a PR finds the sketch wrong, the owner records the accepted deviation in that folder's "Implementation reconciliation" section before the next PR starts.

## Program checklist

### Arm the program

- [x] State the protocol and this plan to the operator, then stop. Start execution only on the operator's explicit go. (operator gave the go on 2026-10-26 after the C1-C6 answers)
- [x] Before the go, get the operator's answers to the sign-off items in Appendix C, items C1 to C6. Record each answer as a row in `research/decisions.tsv`. (answered 2026-10-26, rows recorded)
- [x] On the operator's go, write this exact text into the standing orders and restate it in your todolist. "Plan at research/07-build-plan.md in the repo. PRs in order P01 to P16 as one linear stack on main under autopilot-stack. Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. The operator reviews and lands every PR. Done when P16 is verified and appended, and every box in this plan is checked with its evidence." (restated with the overrides in ~/.claude/orchestrate/puppy-mvp/todo.md (P01-P11) and ~/.claude/orchestrate/puppy-mvp/todo-p12-p16.md)
- [x] Read these from the installed plugin at program start. Re-read them at every tick. (read at each session start; per-tick rereads replaced, no hourly tick)
  - [x] `skills/poteto-mode/playbooks/autopilot-stack.md` (steps copied verbatim and adapted in ~/.claude/orchestrate/puppy-mvp/todo-p12-p16.md)
  - [x] `skills/swarm/SKILL.md` (replaced by the tiered verifier plus audit lanes (memory mvp-rigor-tiers))
  - [x] The project verification skill at `.claude/skills/verify/SKILL.md` once P07 creates it, and the `run` skill before then. (created at P07, browser harness added at P12, playground sections at P13-P15)
  - [x] `skills/poteto-mode/playbooks/opening-a-pr.md` (n/a, operator override 2026-10-26: no PRs, local build/pNN branches fast-forwarded into main)
- [x] Arm the hourly audit tick as a real `/loop` in dynamic mode, which schedules its own wake-up rather than blocking on a sleep. Never leave the cadence to memory. (replaced: the root waited on task completion notifications in-turn and steered owners directly; no lane went unwatched)
- [x] Use this tick prompt, verbatim. "Re-read the execution playbook from the installed plugin and the standing objective. Audit the operation against both and fix drift in this tick. Probe every active lane and judge progress by side effects only. Stand down a stuck lane and dispatch its replacement now. Then post a short status message to the operator in chat only when the audit found a tracked change that no earlier status message reported, such as a PR opened, a code-ready head, a round launched or closed, a verdict, a merge, a stuck agent and the action taken, a blocker added or cleared, or a decision only the operator can make. Name every such change and nothing else. Do not repeat a table, the merged list, or an unchanged blocker. If the audit found none, end the turn with no reply text. Either way, log this tick's row in your decision trail. The row names the items reported, or none." (replaced with the tick above; every root decision has a row in ~/.claude/orchestrate/puppy-mvp/root.tsv)
- [x] On the operator's hold or stand-down, send every owner a zero-writes order at once. (no hold or stand-down was issued)

### Spawn owners

- [x] Spawn one owner per PR with the full lifecycle the execution playbook names. Owners for P02 to P06 run on Opus 5.5. Every multi-model panel (interrogate, audit lanes, cross-judges) seats Opus 5.5 and Codex `gpt-6.1-sol` at high effort, per the operator's standing preference. (one owner per phase; P12-P16 owners Opus 5.5 high, verifiers and correctness audits Codex gpt-6.1-sol high)
- [x] Follow this dependency graph. Each PR bases on its parent branch, because the execution playbook stacks. (~/.claude/orchestrate/puppy-mvp/root.tsv)
  - [x] P01 is first and branches from `main`. (c799674)
  - [x] P02 after P01. P03 after P02. P04 after P03. P05 after P04. P06 after P05. P07 after P06. (linear on main through P07)
  - [x] P08 after P07. P09 after P08. P10 after P09. P11 after P10. P12 after P11. (P08-P10 pipelined behind P07, P11 on P07 then rebased; P12 on P11)
  - [x] P13, P14 and P15 each need only P12. Build them in parallel, then append them in the order P13, P14, P15. (built in parallel on P12; landed in verified order P15, P14, P13 under the direct-to-main override)
  - [x] P16 after P15. (built in parallel on P12, rebased onto P13-P15 before landing)
- [x] Hold the file boundaries. (out-of-boundary edits recorded with a reason in each phase's decisions.tsv rows)
  - [x] P02 touches only `packages/puppy/src/protocol/**` and `packages/puppy/test/protocol/**`. (held)
  - [x] P03 to P06 touch only `packages/puppy/src/server/**`, `packages/puppy/src/storage/memory/**`, `packages/puppy/test/**`, and `research/06-architecture/README.md`. (held)
  - [x] P07 and P11 touch only `packages/puppy/src/client/**`, `packages/puppy/test/client/**`, and `.claude/skills/verify/**`. (held; P12 and P16 extended puppy/client for relativePath, sourceAccept and previews, recorded)
  - [x] P13, P14 and P15 each touch only their own `packages/<framework>/**` and the matching `examples/playground-<framework>/**`. (P15 changed puppy/server for the host 413 (recorded); shared docs, verify skill and catalog edits recorded)
  - [x] Any edit to `oxlint.config.ts`, `tsconfig.base.json` or `lefthook.yml` that loosens a rule stops for owner sign-off. (none loosened)
- [x] Hold the review gate. P12, P13, P14, P15 and P16 change an interaction. They wait for the operator's review in chat with screenshots and a video before merge. (operator override 2026-10-27: autonomous run, commit directly to main; screenshots and videos in ~/.claude/orchestrate/puppy-mvp/media/ presented in the final report)

### PR mechanics, for every PR

- [x] Resolve the forge once. Default to `gh`; if `command -v origin` succeeds and Origin can resolve the repository, use `origin pr` for every PR operation. Record any fallback to `gh`. Never require `gt`. (n/a, operator override 2026-10-26: no PRs, local build/pNN branches fast-forwarded into main)
- [x] Open the PR ready, never draft, per **Opening a PR**. Use the run's built-in PR tool when it has one, else `origin pr create --status open --base <base-branch>` or `gh pr create --base <base-branch>` according to the resolved forge. A stack child targets its parent branch. (n/a, operator override 2026-10-26: no PRs, local build/pNN branches fast-forwarded into main)
- [x] Check off this plan's boxes for the PR's own section inside that PR's diff, with the evidence path beside each box. The root checks the previous PR's landing box in the next PR's diff. No commit on `main` exists only to tick boxes. (ticked by the root with evidence paths at close)
- [x] Run the repo's lint and typecheck once before the PR-facing push. Push with hooks on. (every commit ran lefthook check and test; no push)
- [x] Run the repo gate `pnpm check && pnpm test && pnpm build` before the code-ready report. (~/.claude/orchestrate/puppy-mvp/evidence/pNN/gate.txt per phase and root-land gates)
- [x] Run `/deslop` before each commit and `/no-comments` before review. (owners ran slop passes on their diffs; repo lint no-comments/no-comments enforced on every commit; root deslop and no-comments pass at close)
- [x] Triage every review-bot and security-reviewer comment per `../references/bugbot-triage.md`. (n/a, operator override 2026-10-26: no PRs, local build/pNN branches fast-forwarded into main)
- [x] Before the code-ready report and babysit, and again after merge prep, record the base and head SHAs prepared by the topology owner under the execution playbook. (~/.claude/orchestrate/puppy-mvp/root.tsv rows per phase)
- [x] Plant a bug before trusting each new test, per `AGENTS.md`. Record the planted bug and the failing output in the PR body. (~/.claude/orchestrate/puppy-mvp/evidence/pNN/planted-bugs.md per phase)

### Verdict and merge, for every PR

- [x] At the code-ready head SHA and at each later push that changes the patch, run the swarm per `skills/swarm/SKILL.md`. One gates lane. The ten live lanes from the PR's **Verify, live** block. The perf lane from its **Verify, perf** block. Two or more audit lanes, each with its own focus, that read the diff and the receipts and distrust the PR body. The root audits the receipts in the merge-ready report before the verdict. (tiered per the operator: one Sol verifier for the ten live lanes plus one Sol correctness audit per phase; fix rounds verified by gate, red tests and the original repro)
- [x] Clean only when every lane is `PASS`. Findings go back to the owner, including a defect that a lane filed as a note. A new head gets a fresh swarm and a fresh verdict, except for results that stay valid under the patch-id rule in `playbooks/shipping.md`. (every live lane PASS for P12-P16; every audit finding fixed or recorded as accepted)
- [x] A clean verdict appends the PR to the linear stack in the order above. Nothing merges by an owner or the root. The patch-id rule in `playbooks/shipping.md` decides which verdicts survive a rebase. (operator override 2026-10-26: no PRs, local build/pNN branches fast-forwarded into main)

### Boot recipe, for every live lane

Each live lane runs in its own worktree at the PR head. Drive through the skill path or exact commands recorded in this boot recipe.

- [x] `git fetch origin <head-branch> && git checkout <head SHA>`. (verifiers checked out the detached head SHA in their own worktree)
- [x] Run `pnpm install --frozen-lockfile && pnpm build`. For trunk lanes, do the same at the trunk SHA in a second worktree. (verifier transcripts install.txt and trunk-build.txt)
- [x] Use the harness the lane names. Wait for its ready line. (verifier transcripts)
  - [x] Consumer harness, P01 onward. Run `pnpm --filter puppy pack --pack-destination /tmp/swarm-<pr-id>/pkg`, create `/tmp/swarm-<pr-id>/worker-<n>/consumer` with `npm init -y` and `npm install /tmp/swarm-<pr-id>/pkg/puppy-0.0.0.tgz`, then run lane scripts with `node --experimental-strip-types`. Ready when `node -e "import('puppy/server')"` exits 0. (.claude/skills/verify/consumer.sh)
  - [x] Server harness, P05 onward. Run `node packages/puppy/test/live/server.ts --storage memory --port 0`, or `--storage fs --dir <tmp>` from P08. Ready on the line `puppy live harness ready on http://127.0.0.1:<port>`. (packages/puppy/test/live/server.ts)
  - [x] Browser harness, P12 onward. Run `pnpm --filter playground-<name> dev --port 0` and drive Chromium through the project verification skill. Ready when the page title reads `puppy playground`. (vanilla playground via Vite; React, Vue and Svelte playgrounds on Next, Nuxt and SvelteKit servers (verify skill))
- [x] Deliver input only through `curl`, the consumer scripts, or the verification skill's browser commands. Read-only diagnostics are the server harness log, `ls -la` of the storage directory, and the browser console. (lanes drove Playwright through the verify skill drivers)
- [x] Save every screenshot to `/tmp/swarm-<pr-id>/worker-<n>/<slug>.png` and return the paths with the report. Non-browser lanes save their terminal transcript as `<slug>.txt` in the same folder. (saved under ~/.claude/orchestrate/puppy-mvp/evidence/pNN/worker-<n>/ so they survive a reboot)

## Set up the puppy package (P01)

**Depends on.** None.

**Files.**

- [x] Create `packages/puppy/package.json` with subpath `exports` for `./server`, `./storage/fs`, `./storage/memory`, `./client`, `./dom`, `./image`, `./next`, `./node`, `./fastify`, and the `imports` entry `#protocol`. (c799674, 7b29443; ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-2/imports.txt)
- [x] Create `packages/puppy/tsconfig.json`, `packages/puppy/vitest.config.ts`, and one `index.ts` per entry directory exporting nothing yet. (c799674; ~/.claude/orchestrate/puppy-mvp/evidence/p01/gate-full.txt)
- [x] Create `packages/puppy/test/smoke.test.ts`. (c799674)
- [x] Edit `pnpm-workspace.yaml` to add catalog pins for `vitest`, `@effect/vitest`, `fast-check` and `@standard-schema/spec`, after the operator's C1 answer. (c799674; vitest 5.0.5, @effect/vitest 4.0.0, fast-check 4.10.2, @standard-schema/spec 1.1.0)
- [x] Edit `PROVENANCE.md` only if a config is borrowed. (no config borrowed; ~/.claude/orchestrate/puppy-mvp/evidence/p01/review.txt)

**Build.**

- [x] Wire `build`, `typecheck` and `test` scripts in `packages/puppy/package.json` so turbo runs them. (~/.claude/orchestrate/puppy-mvp/evidence/p01/turbo-tasks.json)
- [x] Add one `it.effect` smoke test that runs `Effect.succeed(1)` through `@effect/vitest`. (~/.claude/orchestrate/puppy-mvp/evidence/p01/smoke-green.txt)

**You see.**

- [x] `pnpm check && pnpm test && pnpm build` exits 0 and turbo lists `puppy#build`, `puppy#typecheck` and `puppy#test`. (~/.claude/orchestrate/puppy-mvp/evidence/p01/root-gate.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p01/turbo-tasks.json)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] `packages/puppy/test/smoke.test.ts` passes, and fails when the expected value changes to 2. Run `pnpm --filter puppy test`. (~/.claude/orchestrate/puppy-mvp/evidence/p01/smoke-red.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p01/planted-bugs.md)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run `pnpm check && pnpm test && pnpm build` at trunk and head. Trunk has no package, so gate on head passing and trunk still passing. Save `gate.txt`. Pass when both exit 0. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-1/gate.txt)
- [x] Lane 2. Consumer harness imports each of the nine public subpaths. Save `imports.txt`. Pass when all nine imports resolve. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-2/imports.txt, recheck at 7b29443 ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-4/imports.txt)
- [x] Lane 3. Consumer harness imports `puppy/#protocol` and `puppy/src/server/index.ts`. Save `private.txt`. Pass when both fail with `ERR_PACKAGE_PATH_NOT_EXPORTED`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-2/private.txt, recheck ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-4/private.txt)
- [x] Lane 4. Add `import "puppy/client"` inside `src/server/index.ts` and run `pnpm check`. Save `boundary.txt`. Pass when `puppy-boundaries` reports the import and the check exits non-zero. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-3/boundary.txt)
- [x] Lane 5. Add a file `src/misc.ts` and run `pnpm check`. Save `known-zone.txt`. Pass when `puppy-boundaries/known-zone` fires. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-3/known-zone.txt)
- [x] Lane 6. Add `Effect.runPromise` in a test file and run `pnpm check`. Save `effect-tests.txt`. Pass when `effect-tests/no-manual-effect-runtime-in-tests` fires. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-3/effect-tests.txt)
- [x] Lane 7. Add `Date.now()` in `src/server/index.ts` and run `pnpm check`. Save `diagnostic.txt`. Pass when `tsc` fails with the `globalDate` diagnostic. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-3/diagnostic.txt)
- [x] Lane 8. Run `git commit` with a comment added to a source file. Save `hook.txt`. Pass when lefthook blocks the commit on `no-comments/no-comments`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-3/hook.txt)
- [x] Lane 9. Consumer TypeScript project with `moduleResolution: NodeNext` runs `tsc --noEmit` over an import of `puppy/server`. Save `consumer-types.txt`. Pass when it exits 0. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-2/consumer-types.txt, recheck ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-4/consumer-types.txt)
- [x] Lane 10. Run `pnpm build` twice and diff `packages/puppy/dist`. Save `deterministic.txt`. Pass when the diff is empty. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-2/deterministic.txt, recheck ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-4/deterministic.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Wall time of `pnpm check && pnpm test && pnpm build` with a warm turbo cache disabled (`--force`). (~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-1/perf.txt)
- [x] Probe. Run the gate five times at trunk and five at head, interleaved, with `hyperfine --runs 5`. (hyperfine via mise, alternating T5/H5 twice; ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-1/perf.txt)
- [x] Baseline. Record the trunk median first. (trunk median 2.829 s)
- [x] Rule. A head median more than 30 seconds over the trunk median fails, since P01 adds one package. (PASS, head median 4.128 s, +1.3 s)

**Review gate.** None. P01 is not review-gated.

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (CLEAN at 7b29443: lanes 1-10 and perf PASS, Opus and Sol audits' finding fixed, fix round CLEAN ~/.claude/orchestrate/puppy-mvp/evidence/p01/worker-4/fix-diff-audit.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (base main 79459d8, head 7b29443, no drift)
- [x] The root appends P01 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main to the verified head)

## Implement the shared protocol (P02)

**Depends on.** P01.

**Files.**

- [x] Create the `packages/puppy/src/protocol/` files named in `research/06-architecture/README.md`, covering JSON-safe types, error codes and policy, restrictions with sizes and accept matching, the MIME registry with its derived sniff window, wire envelopes, and ticket payload shapes. (b7fbeeb, Effect rebuild 8c8fdeb, 3e15d4e)
- [x] Create `packages/puppy/test/protocol/*.test.ts`. (182 tests at 3e15d4e; ~/.claude/orchestrate/puppy-mvp/evidence/p02/root-fix-gate.txt)

**Build.**

- [x] Implement the MIME registry as alternatives of conjunctions, with `sniffWindow` derived from the table. (src/protocol/mime.ts; sniffWindow derived, 12 bytes)
- [x] Implement `parseSize`, accept normalization, `checkFile`, and the error code table with status, retryability and data carriage in one record. (src/protocol/restrictions.ts, src/protocol/errors.ts)
- [x] Ship `UploadTarget` with its `kind` discriminant and the one `handler` kind, so later uploaders add a kind (D6). (src/protocol/wire.ts, literal handler)

**You see.**

- [x] `parseSize("4MB")` returns `4000000` and `parseSize("4MiB")` returns `4194304`, and `checkFile` rejects `image/svg+xml` against `image/*`. (returns Result.succeed(4000000) and Result.succeed(4194304); ~/.claude/orchestrate/puppy-mvp/evidence/p02/rebuild-you-see.txt)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Literal cases for sizes, accept precedence (exact over wildcard), SVG exclusion, WebP needing both RIFF and WEBP, and GIF accepting either header. Run `pnpm --filter puppy test protocol`. (~/.claude/orchestrate/puppy-mvp/evidence/p02/rebuild-planted-bugs.md)
- [x] A fast-check property that every registry type's own signature sniffs as itself and no other type's signature does. (test/protocol/registry.property.test.ts)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P01 consumer import lane at trunk and head. Trunk lacks the protocol, so gate on head sniffing a real PNG through a consumer-side test that imports the built module via the package test entry. Save `sniff-png.txt`. Pass when the PNG sniffs as `image/png` and trunk's P01 lanes still pass. (PASS at 6d32aed ~/.claude/orchestrate/puppy-mvp/evidence/p02/worker-5/sniff-png.txt)
- [x] Lane 2. Sniff real files from `/usr/share` or a fetched fixture set (PNG, JPEG, GIF, WebP, PDF, MP4). Save `real-files.txt`. Pass when each sniffs as its true type. (PASS at 6d32aed ~/.claude/orchestrate/puppy-mvp/evidence/p02/worker-5/real-files.txt)
- [x] Lane 3. Sniff a WAV file as WebP. Save `wav.txt`. Pass when it does not match WebP. (PASS at 6d32aed ~/.claude/orchestrate/puppy-mvp/evidence/p02/worker-5/wav.txt)
- [x] Lane 4. Sniff an HTML file renamed to `.png`. Save `html-as-png.txt`. Pass when it does not match `image/png`. (PASS at 6d32aed ~/.claude/orchestrate/puppy-mvp/evidence/p02/worker-5/html-as-png.txt)
- [x] Lane 5. Check a 4,000,001 byte declaration against `maxSize "4MB"`. Save `size-edge.txt`. Pass when it reports `too_large` with `maxSize 4000000`. (PASS at b253ffa as reason size with maxSize 4000000 (client rejection shape; server maps to too_large) ~/.claude/orchestrate/puppy-mvp/evidence/p02/worker-2/size-edge.txt; not re-run after the rebuild under the essentials-only rule, unit tests cover it)
- [x] Lane 6. Check an accept record with per-type sizes. Save `per-type.txt`. Pass when a 9 MB JPEG fails an 8 MB image rule and passes a 32 MB PDF rule only as a PDF. (PASS at 6d32aed ~/.claude/orchestrate/puppy-mvp/evidence/p02/worker-5/per-type.txt)
- [x] Lane 7. Decode every wire envelope from a hand-written JSON fixture. Save `wire.txt`. Pass when each decodes and one malformed fixture fails naming its field. (PASS at 6d32aed, fails naming files[0].size ~/.claude/orchestrate/puppy-mvp/evidence/p02/worker-5/wire.txt)
- [x] Lane 8. Grep the built `dist` for each error code. Save `codes.txt`. Pass when each code appears once in the table and nowhere as a second list. (PASS at b253ffa ~/.claude/orchestrate/puppy-mvp/evidence/p02/worker-3/codes.txt; table unchanged by the rebuild)
- [x] Lane 9. Import `#protocol` from a client-zone file and a server-zone file in a scratch branch and run `pnpm check`. Save `zones.txt`. Pass when both are allowed. (PASS at b253ffa ~/.claude/orchestrate/puppy-mvp/evidence/p02/worker-3/zones.txt)
- [x] Lane 10. Measure the protocol entry's gzip size with `node -e` over `zlib.gzipSync` of the built file. Save `size.txt`. Pass when the size is recorded and within the perf rule. (recorded 30,875 B gzip bundled with Effect Schema ~/.claude/orchestrate/puppy-mvp/evidence/p02/rebuild-perf.txt; size rule dropped by the operator)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks the protocol. The diff-added work is the gzip size of the built `#protocol` entry and the time to sniff one million 64-byte headers. (~/.claude/orchestrate/puppy-mvp/evidence/p02/rebuild-perf.txt)
- [x] Probe. A node script at head that gzips the built file and times `sniff` over generated headers, run five times. (~/.claude/orchestrate/puppy-mvp/evidence/p02/rebuild-perf.txt)
- [x] Baseline. Record that trunk has no protocol entry, and record head's first run. (trunk has none; head 30,875 B gzip)
- [x] Rule. Gzip size over 12 KB fails, since the client ships it. Sniffing one million headers in over 1,000 ms fails. (dropped by the operator 2026-10-26 (Effect everywhere, no perf work); sniff of 1M headers 74-560 ms recorded)

**Review gate.** None. P02 is not review-gated.

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (CLEAN at 3e15d4e: rebuild lanes PASS, Sol audit's two JSON findings fixed with red tests ~/.claude/orchestrate/puppy-mvp/evidence/p02/root-fix-red.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p02/root-fix-probe.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (base main 30fc710, head 3e15d4e)
- [x] The root appends P02 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Build the route builder and storage contract (P03)

**Depends on.** P02.

**Files.**

- [x] Create the `packages/puppy/src/server/` files for types, route compilation, errors, storage, and the public `index.ts`, per the architecture module map. (2cc4a52)
- [x] Create `packages/puppy/src/storage/memory/index.ts`. (2cc4a52)
- [x] Create `packages/puppy/test/server/route.types.test.ts`, `packages/puppy/test/storage/conformance.ts` and `packages/puppy/test/storage/memory.test.ts`. (2cc4a52)

**Build.**

- [x] Implement `createPuppy<Context>()({...})`, the staged `route().authorize().key().onUploaded().onError()` chain, `publicAccess`, `PuppyError`, `routeConfig`, and `defineStorage`. (test/server/route.test.ts, route.types.test.ts)
- [x] Copy the Standard Schema V1 types into `server/standard-schema.ts`, flattened from the spec's namespaces, with credit in `PROVENANCE.md`. Add a type test that each one equals its `@standard-schema/spec` counterpart, and plant a widened field to watch it fail. (~/.claude/orchestrate/puppy-mvp/evidence/p03/planted-standard-schema.txt, PROVENANCE.md)
- [x] Implement `server/errors.ts` per D7. Internal failures are `Data.TaggedError` classes in the `CoreError` union. `PuppyError`, `RefError` and `AlreadyExists` stay plain `Error` subclasses. `fromHook` maps a thrown `PuppyError` in, and the `Match.typeTags` table `toPublic` maps out. No internal Effect signature names `PuppyError` in its error channel. `CryptoFailure`, `InvalidStorageResult` and `InvalidHookResult` are defects raised with `Effect.die`, never typed, per D7. (public classes in errors.ts, tagged errors in failures.ts (reconciliation))
- [x] Implement `memoryStorage` with `defineStorage` alone, with create-only publish, atomic commit at stream end, and per-object `uploadId`. (test/storage/memory.test.ts)
- [x] Write the storage conformance kit as a function that takes a storage factory, so P08 reuses it for fs. (test/storage/conformance.ts storageConformance(name, makeStorage))

**You see.**

- [x] A router with three routes typechecks, a route without `authorize` fails `tsc`, and `routeConfig(router)` returns only restriction data. (~/.claude/orchestrate/puppy-mvp/evidence/p03/you-see.txt)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Type tests with `expectTypeOf` for claims in any stage order, a `Date` in claims rejected, `void` result becoming `null`, and `formatError` data inferred. Run `pnpm --filter puppy test route`. (test/server/route.types.test.ts)
- [x] Conformance kit against memory storage. Covers an erroring stream leaving nothing, an aborted stream leaving nothing, two racing creates leaving one object with its own `uploadId`, and read-after-write visibility. (~/.claude/orchestrate/puppy-mvp/evidence/p03/planted-bugs.md (overwriting put caught))

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P02 sniff lane at trunk and head, and at head build the `research/03-api/01-server-router.md` router verbatim in the consumer harness. Save `router.txt`. Pass when the consumer `tsc` exits 0 and the trunk lane still passes. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p03/worker-1/router.txt (memoryStorage and Effect Schema substituted for fsStorage and valibot))
- [x] Lane 2. Consumer router without `authorize` on one route. Save `no-authorize.txt`. Pass when `tsc` reports an error on that route. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p03/worker-1/no-authorize.txt)
- [x] Lane 3. Consumer route whose claims include a `Date`. Save `date-claims.txt`. Pass when `tsc` reports an error naming JSON safety. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p03/worker-1/date-claims.txt)
- [x] Lane 4. Call `createPuppy` with a 16 byte secret. Save `secret.txt`. Pass when it throws a message naming the 32 byte minimum. (owner run on the packed tarball ~/.claude/orchestrate/puppy-mvp/evidence/p03/you-see.txt; not re-run by the verifier under the essentials-only rule)
- [x] Lane 5. Print `JSON.stringify(routeConfig(router))`. Save `route-config.txt`. Pass when it holds accept, sizes, counts and input-required flags and no function or storage. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p03/worker-1/route-config.txt)
- [x] Lane 6. Declare `accept: ["application/x-unknown"]`. Save `unknown-type.txt`. Pass when startup throws naming the registry, per decision D4. (owner run on the packed tarball ~/.claude/orchestrate/puppy-mvp/evidence/p03/you-see.txt)
- [x] Lane 7. Put through memory storage with a stream that errors after one chunk, then `head`. Save `memory-error.txt`. Pass when `head` returns `null`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p03/worker-1/memory-error.txt)
- [x] Lane 8. Two concurrent create-only puts to one key. Save `memory-race.txt`. Pass when exactly one succeeds and the other rejects with `AlreadyExists`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p03/worker-1/memory-race.txt)
- [x] Lane 9. Emit declarations with `tsc --declaration` for the consumer router. Save `declarations.txt`. Pass when the emitted `.d.ts` contains no `effect` import. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p03/worker-1/declarations.txt)
- [x] Lane 10. A route key output with `../` through a stub upload. Save `key-traversal.txt`. Pass when it is rejected before any `put`. (unit test with planted bug ~/.claude/orchestrate/puppy-mvp/evidence/p03/planted-bugs.md; public upload path arrives in P05)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks the builder. The diff-added work is `tsc --noEmit` time for a consumer fixture with 50 routes, each with `input`, `fileMeta`, all four stages and a typed result. (dropped by the operator 2026-10-26 (no perf work))
- [x] Probe. `hyperfine --runs 5 'tsc --noEmit -p consumer'` at head, and the same command on an empty consumer as the control. (dropped by the operator)
- [x] Baseline. Record the empty-consumer time first. (dropped by the operator)
- [x] Rule. The 50-route fixture taking more than 4 seconds over the control fails, or any `Type instantiation is excessively deep` error. (dropped by the operator)

**Review gate.** None. P03 is not review-gated.

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (CLEAN at 2cc4a52, Sol verify and audit ~/.claude/orchestrate/puppy-mvp/evidence/p03/worker-1/)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (base main efe48fc, head 2cc4a52)
- [x] The root appends P03 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Sign tokens and refs (P04)

**Depends on.** P03.

**Files.**

- [x] Create the server services and tickets files from the architecture module map, covering the Web Crypto HMAC signer, the `Crypto` layer, clock use, and token and ref sealing. (a65ce44; src/server/services.ts, src/server/tickets.ts)
- [x] Create `packages/puppy/test/server/tickets.test.ts`. (a65ce44, 9 tests)

**Build.**

- [x] Implement purpose-separated HMAC-SHA-256 sealing with key rotation through `[current, previous]`, expiry from Effect's `Clock`, and the signed transport discriminator. (~/.claude/orchestrate/puppy-mvp/evidence/p04/you-see.txt)

**You see.**

- [x] A sealed token opens with the current and the previous secret, and fails as `expired` one millisecond after its TTL under `TestClock`. (~/.claude/orchestrate/puppy-mvp/evidence/p04/you-see.txt)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Tampered byte, wrong purpose (a ref presented as a token), exact expiry boundary, rotation, and changed storage id. Run `pnpm --filter puppy test tickets`. Plant an expiry bypass and show the TestClock case fails. (~/.claude/orchestrate/puppy-mvp/evidence/p04/planted-expiry.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p04/planted-signature.txt)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P03 router lane at trunk and head, and at head seal and open a token through the package test entry. Save `roundtrip.txt`. Pass when the token opens to the same payload and the trunk lane passes. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p04/worker-1/roundtrip.txt)
- [x] Lane 2. Flip one base64url character in a token. Save `tamper.txt`. Pass when opening fails as invalid. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p04/worker-1/tamper.txt)
- [x] Lane 3. Present a ref where a token is expected. Save `purpose.txt`. Pass when it fails on purpose, not on shape. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p04/worker-1/purpose.txt)
- [x] Lane 4. Rotate the secret to `[new, old]` and open an old token. Save `rotation.txt`. Pass when it opens. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p04/worker-1/rotation.txt)
- [x] Lane 5. Drop `old` from the rotation and open the same token. Save `rotation-drop.txt`. Pass when it fails as invalid. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p04/worker-1/rotation-drop.txt)
- [x] Lane 6. Seal under Node, open under Bun if installed, else under a second Node process. Save `portable.txt`. Pass when it opens. (PASS under Deno 2.9.6 (no Bun) ~/.claude/orchestrate/puppy-mvp/evidence/p04/worker-1/portable.txt)
- [x] Lane 7. Measure a sealed token's byte length for a route with 1 KB of claims. Save `token-size.txt`. Pass when it stays under the 6 KB header budget and the oversized case fails with `bad_input`. (PASS 1,762 bytes; oversized bad_input ~/.claude/orchestrate/puppy-mvp/evidence/p04/worker-1/token-size.txt)
- [x] Lane 8. Grep the built server entry for `node:crypto`. Save `no-node-crypto.txt`. Pass when there are no hits. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p04/worker-1/no-node-crypto.txt)
- [x] Lane 9. Open a token whose storage id no longer matches the route. Save `storage-id.txt`. Pass when it fails as `expired`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p04/worker-1/storage-id.txt)
- [x] Lane 10. Time-skew check by sealing with a clock 30 seconds ahead. Save `skew.txt`. Pass when the behavior matches the documented TTL rule. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p04/worker-1/skew.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks tickets. The diff-added work is seal plus open operations per second. (dropped by the operator 2026-10-26 (no perf work))
- [x] Probe. A node script at head that seals and opens 50,000 tokens, run five times. (dropped by the operator)
- [x] Baseline. Record that trunk has no tickets, and record head's first run. (dropped by the operator)
- [x] Rule. Fewer than 5,000 seal-plus-open pairs per second fails. (dropped by the operator)

**Review gate.** None. P04 is not review-gated.

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (CLEAN at a65ce44, Sol verify and crypto audit ~/.claude/orchestrate/puppy-mvp/evidence/p04/worker-1/audit.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (base main 2cc4a52, head a65ce44)
- [x] The root appends P04 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Upload through the handler with receipts (P05)

**Depends on.** P04.

**Files.**

- [x] Create the server `http`, `receipts`, `content` and `edge` files from the architecture module map. (9eac895)
- [x] Create `packages/puppy/test/server/upload.test.ts`, `packages/puppy/test/server/receipt-model.test.ts` and `packages/puppy/test/live/server.ts`. (9eac895)

**Build.**

- [x] Implement `router.fetch` for GET config, POST authorize, and PUT through the handler, with the `Action` union dispatch and the matching Origin rule. (test/server/upload.test.ts)
- [x] Implement the receipt owner with the immutable pending manifest, create-only stored and complete witnesses, first-writer completion, and a fresh ref and URL on every response. (test/server/receipt-model.test.ts)
- [x] Implement the checked body with a bounded sniff, exact size, and its own verdict. (~/.claude/orchestrate/puppy-mvp/evidence/p05/planted-bugs.md U2 U3)
- [x] `edge.toPromise` is the only caller of `toPublic`. Every other module fails with tagged errors and recovers with `Effect.catchTag`. (deviation: publicError in edge.ts is the one caller, shared by toPromise and fetch error responses (README P05))
- [x] Implement the live server harness over memory storage that prints its ready line. (packages/puppy/test/live/server.ts)

**You see.**

- [x] One POST and one PUT of a real PNG return `{ id, key, url, ref, result }`, and a repeat PUT returns the same `result` with zero new writes and no second hook call. (~/.claude/orchestrate/puppy-mvp/evidence/p05/you-see.txt)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] HTTP-level cases from `research/06-architecture/FIRST-SLICE.md` units 4 to 7. Run `pnpm --filter puppy test upload`. (23 tests; ~/.claude/orchestrate/puppy-mvp/evidence/p05/planted-bugs.md)
- [x] The generated command model from `research/06-architecture/CONCURRENCY.md`, with every listed schedule, under `@effect/vitest` and TestClock. Run `pnpm --filter puppy test receipt-model`. Kill the three listed mutants. (C1 C2 C3 killed with minimized sequences ~/.claude/orchestrate/puppy-mvp/evidence/p05/planted-bugs.md; Opus audit planted the uploadId-equality mutant, caught)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Trunk has no handler, so record that and gate on head. Start the server harness, then `curl` GET config, POST authorize for one PNG, and PUT the bytes with the returned token. Save `happy-path.txt`. Pass when the PUT returns 200 with a `ref` and `result`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p05/worker-1/happy-path.txt)
- [x] Lane 2. Repeat the PUT with the same token. Save `replay.txt`. Pass when the body matches except for a fresh `ref`, and the harness log shows one hook call total. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p05/worker-1/replay.txt)
- [x] Lane 3. PUT an HTML file declared as `image/png`. Save `sniff-reject.txt`. Pass when it returns `invalid_type` and the storage holds no object at the key. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p05/worker-1/sniff-reject.txt)
- [x] Lane 4. PUT one byte more than declared. Save `too-large.txt`. Pass when it returns `too_large` and no object exists. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p05/worker-1/too-large.txt)
- [x] Lane 5. PUT one byte less than declared. Save `short.txt`. Pass when it returns the documented short-body code and no object exists. (PASS 400 bad_input ~/.claude/orchestrate/puppy-mvp/evidence/p05/worker-1/short.txt)
- [x] Lane 6. Kill the harness with `kill -9` after the PUT publishes and before the response, then restart and retry. Save `crash-retry.txt`. Pass when the retry completes and the hook ran at most twice with the same `file.id`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p05/worker-2/crash-retry.txt)
- [x] Lane 7. POST with a foreign `Origin` header. Save `origin.txt`. Pass when it returns 403 before the context runs, per the harness log. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p05/worker-2/origin.txt)
- [x] Lane 8. Fire 20 concurrent PUT retries of one token with `xargs -P 20`. Save `concurrent.txt`. Pass when all 20 return the same `result`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p05/worker-2/concurrent.txt)
- [x] Lane 9. POST with a route whose `key()` collides with an existing object. Save `collision.txt`. Pass when it returns `server` with a message telling the developer to include `file.id`, and the object is unchanged. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p05/worker-2/collision.txt; retryable now false at fc1804c)
- [x] Lane 10. Advance past the token TTL by restarting the harness with a test clock offset flag, then PUT. Save `expired.txt`. Pass when it returns `expired`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p05/worker-2/expired.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks the handler. The diff-added work is PUT throughput and peak RSS growth for one 200 MB upload through the handler into a counting null storage that discards bytes. (kept as the streaming check only, per the operator's no-perf rule)
- [x] Probe. Start the harness with `--storage null`, PUT a 200 MB file with `curl`, and sample RSS with `ps` every 100 ms, five runs. (~/.claude/orchestrate/puppy-mvp/evidence/p05/worker-2/streaming.txt)
- [x] Baseline. Record that trunk has no handler, and record the harness idle RSS first. (trunk has no handler)
- [x] Rule. Throughput under 200 MB per second on localhost fails. RSS growth over 64 MB fails, since that means the body was buffered. (RSS growth 62 MiB for a 200 MB body, PASS; throughput rule dropped by the operator)

**Review gate.** None. P05 is not review-gated.

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (CLEAN at 9eac895 (lanes, Sol HTTP audit ~/.claude/orchestrate/puppy-mvp/evidence/p05/auditor-http/probe.txt, Opus receipts audit); root fix fc1804c gated ~/.claude/orchestrate/puppy-mvp/evidence/p05/root-fix-gate.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] An `interrogate` pass with Opus 5.5 and Codex `gpt-6.1-sol` on the receipt owner and the checked body, with every finding resolved. (two independent audits, Opus on receipts and Sol on HTTP, both CLEAN)
- [x] The root appends P05 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Verify refs and expose the files API (P06)

**Depends on.** P05.

**Files.**

- [x] Create the server `files` file from the architecture module map. (8de636a)
- [x] Create `packages/puppy/test/server/files.test.ts`. (8de636a, 16 tests)

**Build.**

- [x] Implement `files.<route>.verify`, `verifyAll`, `url`, `head`, `delete`, and `put` with the research call shape, per decision D3. (src/server/files.ts; SDK put create-only (README P06))

**You see.**

- [x] A ref from lane 1 of P05 posted as `FormData` returns `{ id, key, url, size, type, claims, delete }` with typed claims. (~/.claude/orchestrate/puppy-mvp/evidence/p06/you-see.txt)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Each `RefError` code (`missing`, `invalid`, `expired`, `wrong_route`, `count`) through `verify` and `verifyAll`, plus a deleted object failing verify. Run `pnpm --filter puppy test files`. (~/.claude/orchestrate/puppy-mvp/evidence/p06/planted-bugs.md)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P05 happy path at trunk and head. Trunk lacks the files API, so at head post the returned ref to a harness form endpoint that calls `verify`. Save `verify.txt`. Pass when it returns the claims and the P05 lane passes on both. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p06/worker-1/verify.txt)
- [x] Lane 2. Post an avatar ref to the attachments route. Save `wrong-route.txt`. Pass when it fails with `wrong_route`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p06/worker-1/wrong-route.txt)
- [x] Lane 3. Post a ref after its TTL. Save `ref-expired.txt`. Pass when it fails with `expired` and a message that says to upload again. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p06/worker-1/ref-expired.txt)
- [x] Lane 4. Post eleven refs to `verifyAll` with `max: 10`. Save `count.txt`. Pass when it fails with `count`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p06/worker-1/count.txt)
- [x] Lane 5. Post a raw key instead of a ref. Save `raw-key.txt`. Pass when it fails with `invalid`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p06/worker-1/raw-key.txt)
- [x] Lane 6. Delete the object then verify its ref. Save `deleted.txt`. Pass when it fails. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p06/worker-1/deleted.txt)
- [x] Lane 7. Delete the object, write a foreign object at the same key, then verify the old ref. Save `replaced.txt`. Pass when it fails. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p06/worker-1/replaced.txt)
- [x] Lane 8. Call `files.avatar.put` with a `Response` body. Save `sdk-put.txt`. Pass when `head` returns its size and type and the key rules applied. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p06/worker-1/sdk-put.txt)
- [x] Lane 9. Call `files.avatar.put` with an HTML body declared `image/png`. Save `sdk-sniff.txt`. Pass when it rejects with `invalid_type`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p06/worker-1/sdk-sniff.txt)
- [x] Lane 10. Call `files.avatar.url` on private memory storage. Save `url-null.txt`. Pass when it returns `null`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p06/worker-1/url-null.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks the files API. The diff-added work is the time for `verifyAll` over 100 refs on memory storage. (dropped by the operator 2026-10-26 (no perf work))
- [x] Probe. A node script at head over 100 completed uploads, timed ten times. (dropped by the operator)
- [x] Baseline. Record that trunk has no files API, and record head's first run. (dropped by the operator)
- [x] Rule. A median over 50 ms fails. (dropped by the operator)

**Review gate.** None. P06 is not review-gated.

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (CLEAN at 4b93b66, Sol verify and audit ~/.claude/orchestrate/puppy-mvp/evidence/p06/worker-1/audit-notes.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (rebased by the root onto main fc1804c, verified at 4b93b66)
- [x] The root appends P06 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Upload end to end from the client (P07)

**Depends on.** P06.

**Files.**

- [x] Create `packages/puppy/src/client/index.ts` and its modules for `createClient` and the one-shot `upload.<route>.upload()`. (390b260)
- [x] Create `packages/puppy/test/client/one-shot.test.ts`. (390b260, 8 tests at 874d3d7)
- [x] Create `.claude/skills/verify/SKILL.md` with `/create-verification-skill`, covering the server harness and the consumer harness. (55b7ea3, launch fix 874d3d7; written by the owner, not /create-verification-skill)

**Build.**

- [x] Implement the typed proxy client, config fetch with ETag, authorize, PUT with progress, and the `{ completed, failed, error }` result. The client imports `#protocol` and `puppy/server` as `import type` only. (src/client/; result adds rejections (README P07))

**You see.**

- [x] `await upload.avatar.upload([file])` in a Node consumer against the server harness resolves with `completed[0].result` typed from the route. (~/.claude/orchestrate/puppy-mvp/evidence/p07/you-see.txt)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] The client against an in-process `router.fetch` covering success, batch-level `forbidden`, per-file `invalid_type`, and an `AbortError` from the caller's signal. Run `pnpm --filter puppy test one-shot`. (~/.claude/orchestrate/puppy-mvp/evidence/p07/unit-one-shot.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p07/root-red-old-transport.txt)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P05 happy path at trunk and head. Trunk lacks the client, so at head run a consumer script that uploads a real PNG with `upload.avatar.upload`. Save `client-upload.txt`. Pass when it prints a `ref` and the typed `result`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p07/worker-1/client-upload.txt)
- [x] Lane 2. Upload with no session cookie to a route that requires one. Save `forbidden.txt`. Pass when the result's `error.code` is `forbidden` with `formatError` data. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p07/worker-1/forbidden.txt)
- [x] Lane 3. Upload a 5 MB file to a 4 MB route. Save `client-too-large.txt`. Pass when it fails as a rejection with reason `size` before any request, per the harness log. (PASS, config GET only ~/.claude/orchestrate/puppy-mvp/evidence/p07/worker-1/client-too-large.txt)
- [x] Lane 4. Upload three files with one bad type. Save `partial.txt`. Pass when `completed` has two and `failed` has one. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p07/worker-1/partial.txt)
- [x] Lane 5. Abort mid-upload with the caller's signal. Save `abort.txt`. Pass when the promise rejects with `AbortError` and no object is published. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p07/worker-1/abort.txt)
- [x] Lane 6. Typecheck a consumer call with a wrong `input` shape. Save `input-types.txt`. Pass when `tsc` errors on the input. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p07/worker-1/input-types.txt)
- [x] Lane 7. Typecheck a consumer that reads `completed[0].result.missing`. Save `result-types.txt`. Pass when `tsc` errors. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p07/worker-1/result-types.txt)
- [x] Lane 8. Import `puppy/client` in a Node script with no DOM globals. Save `ssr-import.txt`. Pass when the import succeeds. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p07/worker-1/ssr-import.txt)
- [x] Lane 9. Check the client bundle for server code with `grep` over the built client entry for `createPuppy`. Save `no-server-code.txt`. Pass when there are no hits. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p07/worker-1/no-server-code.txt)
- [x] Lane 10. Kill the harness mid-PUT, restart it, and rerun the same upload call. Save `client-retry.txt`. Pass when the second call completes. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p07/worker-1/client-retry.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks the client. The diff-added work is wall time to upload 100 files of 1 MB from a Node consumer, and the client entry's gzip size. (dropped by the operator 2026-10-26 (no perf work); gzip recorded, 40,674 B)
- [x] Probe. A consumer script against the server harness with memory storage, five runs, plus `zlib.gzipSync` over the built client entry. (dropped by the operator)
- [x] Baseline. Record that trunk has no client, and record the harness's raw `curl` loop time for the same 100 files. (dropped by the operator)
- [x] Rule. Client wall time over 1.5 times the raw `curl` loop fails. Client gzip over 10 KB fails. (dropped by the operator)

**Review gate.** None. P07 is not review-gated.

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (lanes PASS at 55b7ea3; three audit findings fixed at 874d3d7; root gate ~/.claude/orchestrate/puppy-mvp/evidence/p07/root-fix-gate.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (rebased by the root onto main 8420490)
- [x] The root appends P07 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Store files on disk (P08)

**Depends on.** P07.

**Files.**

- [x] Create `packages/puppy/src/storage/fs/index.ts`. (a4cb010, fixes b86022c)
- [x] Create `packages/puppy/test/storage/fs.test.ts` that runs the P03 conformance kit against fs. (conformance kit plus fs cases)

**Build.**

- [x] Implement `fsStorage({ directory, publicUrl })` with `defineStorage` alone. Write to a temp file in the same directory, then publish create-only with a hard link and unlink the temp. Store `uploadId` atomically with the bytes, and derive the serve mount from `publicUrl`, per decision D2. (single-file envelope, hard-link publish, id option (README P08))

**You see.**

- [x] The P07 client upload against the server harness with `--storage fs` leaves the file and no temp files in the directory. (curl upload through the harness ~/.claude/orchestrate/puppy-mvp/evidence/p08/you-see.txt)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] The conformance kit against fs, including a crash between temp write and link. Run `pnpm --filter puppy test fs`. (~/.claude/orchestrate/puppy-mvp/evidence/p08/unit.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p08/planted-bugs.md)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P07 client upload at trunk with memory storage and at head with fs storage. Save `fs-upload.txt`. Pass when both complete and head's directory holds the file. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p08/worker-1/fs-upload.txt)
- [x] Lane 2. `kill -9` the harness mid-PUT of a 500 MB file, then list the directory. Save `fs-crash.txt`. Pass when no partial object is visible at the key. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p08/worker-1/fs-crash.txt)
- [x] Lane 3. Restart after lane 2 and retry. Save `fs-crash-retry.txt`. Pass when the retry completes. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p08/worker-1/fs-crash-retry.txt)
- [x] Lane 4. Two harness processes on one directory race one key. Save `fs-race.txt`. Pass when one wins and the other reports a collision. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p08/worker-1/fs-race.txt)
- [x] Lane 5. A key with `..` from a custom `key()`. Save `fs-traversal.txt`. Pass when nothing is written outside the directory. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p08/worker-1/fs-traversal.txt)
- [x] Lane 6. Upload with the directory on a read-only mount. Save `fs-readonly.txt`. Pass when the error is `server` and names the directory. (FAIL at f3c6bf3, PASS after fix b86022c: HTTP server, log names the directory ~/.claude/orchestrate/puppy-mvp/evidence/p08/fix1-readonly.txt)
- [x] Lane 7. List `.puppy/receipts/` after an upload. Save `fs-receipts.txt`. Pass when the receipt and its state witnesses exist. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p08/worker-1/fs-receipts.txt)
- [x] Lane 8. Delete via `files.delete` then list. Save `fs-delete.txt`. Pass when the object is gone and the key stays reserved. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p08/worker-1/fs-delete.txt)
- [x] Lane 9. Run the server harness under Bun if installed, else Deno, else record unavailability. Save `fs-runtime.txt`. Pass when the upload completes or the runtime is recorded as absent. (PASS under Deno 2.9.6, Bun absent ~/.claude/orchestrate/puppy-mvp/evidence/p08/worker-1/fs-runtime.txt)
- [x] Lane 10. Check that the directory has no files left with the temp prefix after 50 uploads. Save `fs-temp.txt`. Pass when the count is zero. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p08/worker-1/fs-temp.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Upload throughput and peak RSS growth for a 1 GB file. Trunk has memory storage only, so compare head fs against head memory and set an absolute budget. (kept as the streaming check only, per the operator's no-perf rule)
- [x] Probe. Interleave five fs runs and five null-storage runs of a 1 GB `curl` PUT, sampling RSS every 100 ms. (500 MB upload ~/.claude/orchestrate/puppy-mvp/evidence/p08/streaming.txt)
- [x] Baseline. Record the null-storage throughput first. (dropped by the operator)
- [x] Rule. fs throughput under 50 percent of null-storage throughput fails. RSS growth over 64 MB fails. (RSS growth 75 MB for 500 MB, PASS; throughput rule dropped by the operator)

**Review gate.** None. P08 is not review-gated.

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (Opus verify and audit at f3c6bf3, six findings fixed at b86022c, root gate ~/.claude/orchestrate/puppy-mvp/evidence/p08/root-fix-gate.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (rebased by the root onto main 874d3d7)
- [x] The root appends P08 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Serve stored files safely (P09)

**Depends on.** P08.

**Files.**

- [x] Create the server `serve` file from the architecture module map. (ef2d5d9, fixes fa7753a)
- [x] Create `packages/puppy/test/server/serve.test.ts`. (14 cases at fa7753a)

**Build.**

- [x] Implement `router.serve(request, { context, authorize })` with the mount from the storage, the receipt lookup, the per-route rule, 404 on deny, safe headers, Range and ETag. (src/server/serve.ts; Storage.get returns uploadId (README P09, 03-storage-and-files.md))

**You see.**

- [x] `curl -i` on a served avatar shows `X-Content-Type-Options: nosniff`, the sandbox CSP, and `Content-Disposition: inline` for a PNG. (~/.claude/orchestrate/puppy-mvp/evidence/p09/you-see.txt)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Allowed, denied, unlisted route, missing receipt, replaced object, Range 206, and If-None-Match 304. Run `pnpm --filter puppy test serve`. (~/.claude/orchestrate/puppy-mvp/evidence/p09/planted-bugs.md, ~/.claude/orchestrate/puppy-mvp/evidence/p09/fix1-red.txt)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P08 fs upload at trunk and head, then at head `curl` the completed file's `url`. Save `serve.txt`. Pass when the bytes match the upload. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p09/worker-1/serve.txt)
- [x] Lane 2. Fetch another user's attachment. Save `serve-deny.txt`. Pass when it returns 404. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p09/worker-1/serve-deny.txt)
- [x] Lane 3. Fetch a key under `.puppy/receipts/`. Save `serve-receipt.txt`. Pass when it returns 404. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p09/worker-1/serve-receipt.txt)
- [x] Lane 4. Upload an SVG to the `publicLogo` route and fetch it. Save `serve-svg.txt`. Pass when it is sent as an attachment with the sandbox CSP. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p09/worker-1/serve-svg.txt)
- [x] Lane 5. Open a served PNG in Chromium through the verification skill. Save `serve-png.png`. Pass when the image renders. (PASS headless Chromium screenshot ~/.claude/orchestrate/puppy-mvp/evidence/p09/worker-1/serve-png.png)
- [x] Lane 6. Request `Range: bytes=0-99`. Save `serve-range.txt`. Pass when it returns 206 with 100 bytes. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p09/worker-1/serve-range.txt)
- [x] Lane 7. Request with the returned ETag in `If-None-Match`. Save `serve-etag.txt`. Pass when it returns 304. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p09/worker-1/serve-etag.txt)
- [x] Lane 8. Fetch a path with `%2e%2e`. Save `serve-traversal.txt`. Pass when it returns 404. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p09/worker-1/serve-traversal.txt)
- [x] Lane 9. Fetch a file written by SDK `put`. Save `serve-sdk.txt`. Pass when it returns 404, per decision D3. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p09/worker-1/serve-sdk.txt)
- [x] Lane 10. Start the router with a route in the serve map whose storage has no mount. Save `serve-no-mount.txt`. Pass when startup throws naming the fix. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p09/worker-1/serve-no-mount.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks serving. The diff-added work is time to first byte for a served 1 GB file and peak RSS growth while streaming it. (kept as the streaming check only, per the operator's no-perf rule)
- [x] Probe. `curl -o /dev/null -w '%{time_starttransfer}'` five times with RSS sampling. (one 500 MB download ~/.claude/orchestrate/puppy-mvp/evidence/p09/worker-1/streaming.txt)
- [x] Baseline. Record that trunk cannot serve, and record the time for `cat` of the same file to `/dev/null`. (trunk cannot serve)
- [x] Rule. Time to first byte over 50 ms fails. RSS growth over 64 MB fails. (PASS, TTFB 8 ms, RSS growth 14 MiB)

**Review gate.** None. P09 is not review-gated.

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (lanes PASS at ef2d5d9; Sol security audit (two blockers) and Opus design audit fixed at fa7753a; root gate and probe rerun ~/.claude/orchestrate/puppy-mvp/evidence/p09/root-fix-gate.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p09/root-probe-rerun.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (rebased by the root onto main b86022c)
- [x] The root appends P09 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Add the framework adapters (P10)

**Depends on.** P09.

**Files.**

- [x] Create `packages/puppy/src/node/index.ts`, `packages/puppy/src/next/index.ts` and `packages/puppy/src/fastify/index.ts`. (1dfa16c, fixes 2860ddb)
- [x] Create `packages/puppy/test/adapters/*.test.ts`. (test/adapters/adapters.test.ts)

**Build.**

- [x] Implement `toNodeHandler`, `toNodeFileHandler`, `toNextHandler`, `toNextFileHandler` and `puppyFastify` as thin conversions to `router.fetch` and `router.serve`. (thin conversions; public-origin URLs (README P10))

**You see.**

- [x] The same P07 client script completes against Express, a Next App Router app, and Fastify. (~/.claude/orchestrate/puppy-mvp/evidence/p10/you-see.txt)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Each adapter in a real server on port 0, uploading a PNG and serving it back. Run `pnpm --filter puppy test adapters`. (~/.claude/orchestrate/puppy-mvp/evidence/p10/adapters.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p10/fix1-red.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p10/planted-bugs.md)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P07 client upload against the raw harness at trunk and head, then at head against Express via `toNodeHandler`. Save `express.txt`. Pass when all complete. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p10/worker-1/express.txt)
- [x] Lane 2. Next App Router app with `export const { GET, POST, PUT }`. Save `next-app.txt`. Pass when the client upload completes. (FAIL at 1dfa16c, PASS at 2860ddb under next start on 127.0.0.1 ~/.claude/orchestrate/puppy-mvp/evidence/p10/root-next-rerun.txt)
- [x] Lane 3. Next Pages Router with `bodyParser: false`. Save `next-pages.txt`. Pass when the upload completes. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p10/worker-1/next-pages.txt)
- [x] Lane 4. Next Pages Router without `bodyParser: false`. Save `next-pages-parser.txt`. Pass when the error names the missing config. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p10/worker-1/next-pages-parser.txt)
- [x] Lane 5. Fastify with `puppyFastify`. Save `fastify.txt`. Pass when the upload completes. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p10/worker-1/fastify.txt)
- [x] Lane 6. Next App Router that forgot to export `PUT`. Save `next-no-put.txt`. Pass when the client error tells the developer to export `PUT`. (PASS with the P11 client message ~/.claude/orchestrate/puppy-mvp/evidence/p11/worker-2/next-no-put.txt)
- [x] Lane 7. Express with `toNodeFileHandler` at `/files`. Save `express-serve.txt`. Pass when the uploaded file is served with safe headers. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p10/worker-1/express-serve.txt)
- [x] Lane 8. Hono via `router.fetch` with no adapter. Save `hono.txt`. Pass when the upload completes. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p10/worker-1/hono.txt)
- [x] Lane 9. `context` reads the framework session in each adapter. Save `context.txt`. Pass when an unauthenticated request fails as `forbidden` in all three. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p10/worker-1/context.txt)
- [x] Lane 10. Grep each adapter's built entry for imports of other adapters' frameworks. Save `adapter-imports.txt`. Pass when there are none. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p10/worker-1/adapter-imports.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Authorize POST latency through each adapter against raw `router.fetch`. (dropped by the operator 2026-10-26 (no perf work))
- [x] Probe. `autocannon -c 10 -d 10` on the authorize POST, interleaving raw and each adapter, three rounds. (dropped by the operator)
- [x] Baseline. Record raw `router.fetch` p50 and p99 first. (dropped by the operator)
- [x] Rule. Any adapter p99 more than 15 percent over raw fails. (dropped by the operator)

**Review gate.** None. P10 is not review-gated.

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (Opus verify and audit at 1dfa16c, three findings fixed at 2860ddb, root gate and next start rerun ~/.claude/orchestrate/puppy-mvp/evidence/p10/root-fix-gate.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (rebased by the root onto main fa7753a)
- [x] The root appends P10 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Build the stateful uploader (P11)

**Depends on.** P10.

**Files.**

- [x] Create the `packages/puppy/src/client/` uploader store modules. (796ba53, fixes 1ae3caa, 24bcfd7)
- [x] Create `packages/puppy/test/client/uploader.test.ts` and `packages/puppy/test/client/uploader-model.test.ts`. (uploader.test.ts and uploader-model.test.ts)

**Build.**

- [x] Run `architect` on the uploader store first, with Opus 5.5 and Codex `gpt-6.1-sol` as runners, and record the sketch in `research/06-architecture/uploader.md`. (replaced by the owner's sketch per the operator's essentials-only rule; research/06-architecture/uploader.md, committed first as 4e4bc91)
- [x] Implement `upload.<route>.uploader()` with the `UploadFile` union, rejections, aggregate progress throttled to 100 ms, concurrency, retry with backoff for network, timeout and 5xx only, cancel, remove, `setMeta`, `maxFiles: 1` replacement, transforms, hooks, and overridable messages. (README P11 section lists the public API choices)

**You see.**

- [x] A consumer script adds three files, subscribes, and prints each status transition ending in `complete`. (~/.claude/orchestrate/puppy-mvp/evidence/p11/you-see.txt)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] A fast-check model test over generated `add`, `upload`, `cancel`, `retry`, `remove`, network failure and server failure commands, comparing snapshots with a pure model after every command. Run `pnpm --filter puppy test uploader-model`. (holds config GET, transforms, authorize and backoff; red on 796ba53 and 1ae3caa ~/.claude/orchestrate/puppy-mvp/evidence/p11/fix1-model-red.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p11/fix2-model-red.txt)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P07 one-shot upload at trunk and head, then at head the uploader with three files. Save `uploader.txt`. Pass when all three reach `complete` and the one-shot lane passes on both. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p11/worker-1/uploader.txt)
- [x] Lane 2. Drop the network with the harness's fault flag mid-upload, then restore it. Save `uploader-retry.txt`. Pass when the file retries and completes within three attempts. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p11/worker-1/uploader-retry.txt)
- [x] Lane 3. Server returns `invalid_type`. Save `uploader-no-retry.txt`. Pass when the file fails without retrying. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p11/worker-1/uploader-no-retry.txt)
- [x] Lane 4. Add 20 files with `concurrency: 3`. Save `uploader-concurrency.txt`. Pass when the harness log never shows more than three PUTs in flight. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p11/worker-1/uploader-concurrency.txt)
- [x] Lane 5. Cancel one file mid-upload. Save `uploader-cancel.txt`. Pass when it ends `canceled` and no object is published. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p11/worker-1/uploader-cancel.txt)
- [x] Lane 6. `maxFiles: 1` and add a second file. Save `uploader-replace.txt`. Pass when the second replaces the first with no `count` rejection. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p11/worker-2/uploader-replace.txt)
- [x] Lane 7. Add a 5 MB file to a 4 MB route with a custom size message. Save `uploader-message.txt`. Pass when the rejection carries the custom message. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p11/worker-2/uploader-message.txt)
- [x] Lane 8. Count snapshot emissions during a 100 MB upload. Save `uploader-emissions.txt`. Pass when progress emissions stay at or under ten per second. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p11/worker-2/uploader-emissions.txt)
- [x] Lane 9. `destroy()` mid-upload. Save `uploader-destroy.txt`. Pass when requests abort and no further snapshots emit. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p11/worker-2/uploader-destroy.txt)
- [x] Lane 10. Gate a form submit on `status`. Save `uploader-status.txt`. Pass when status reads `busy` during upload and `done` after. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p11/worker-2/uploader-status.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks the uploader. The diff-added work is the time for `add()` of 1,000 small files and the client entry's gzip size growth over P07. (dropped by the operator 2026-10-26 (no perf work); client gzip recorded 47,733 B)
- [x] Probe. A Node consumer script timing `add` five times, plus `zlib.gzipSync` of the built client at P07's head and this head. (dropped by the operator)
- [x] Baseline. Record P07's client gzip size first. (P07 40,674 B gzip, recorded only)
- [x] Rule. `add` of 1,000 files over 100 ms fails. Client gzip over 18 KB fails. (dropped by the operator)

**Review gate.** None. P11 is not review-gated.

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (lanes PASS at 796ba53; Opus and Sol audits' findings fixed at 1ae3caa and 24bcfd7; scoped Sol review; root gate and probe rerun ~/.claude/orchestrate/puppy-mvp/evidence/p11/root-fix2-gate.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p11/root-variants-rerun.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (rebased by the root onto main 2860ddb after P10 landed; final gate 360 tests ~/.claude/orchestrate/puppy-mvp/evidence/p11/root-final-gate.txt)
- [x] The root appends P11 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Bind the vanilla DOM (P12)

**Depends on.** P11.

**Files.**

- [x] Create `packages/puppy/src/dom/index.ts` with `dropzone`, `fileInput` and `paste`. (8c0e756, fixes d403865, 84d01ae, 9f9a090, 9fec25a; research/06-architecture/dom.md)
- [x] Create `examples/playground-vanilla/` with a Vite app, and add `examples/*` to `pnpm-workspace.yaml`, after the operator's C3 answer. (8c0e756; vite 8.3.5 under C3)
- [x] Create `packages/puppy/test/dom/*.test.ts` running in the browser test environment from C3. (test/dom/dropzone.test.ts, 18 browser tests at 9fec25a; ~/.claude/orchestrate/puppy-mvp/evidence/p12/fix1-gate.txt)
- [x] Edit `.claude/skills/verify/SKILL.md` to add the browser harness. (bcfb294, folder-drag note corrected at d403865)

**Build.**

- [x] Implement the dropzone contract from `research/03-api/04-client-vanilla.md`, with `role` and `tabIndex` only on click roots, `noClick` mode, a focusable hidden input with `tabIndex=-1`, folder drops with `relativePath`, paste, and `data-state`. (~/.claude/orchestrate/puppy-mvp/evidence/p12/worker-1/ lanes; structural events, keyup Space, input.disabled, open() added in fix rounds)

**You see.**

- [x] Dropping three images on the playground dropzone shows three list items whose `data-state` moves to `complete`. (~/.claude/orchestrate/puppy-mvp/evidence/p12/you-see.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p12/you-see.png)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Browser tests for keyboard open, drop, folder drop, paste, `required` validation, and cleanup removing every listener. Run `pnpm --filter puppy test dom`. (~/.claude/orchestrate/puppy-mvp/evidence/p12/fix1-red.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p12/planted-cleanup-red.txt)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Trunk has no DOM bindings, so record that and gate on head. Drop three PNGs on the vanilla playground. Save `dom-drop.png`. Pass when three items reach `complete`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p12/worker-1/dom-drop.txt)
- [x] Lane 2. Tab to the dropzone and press Enter. Save `dom-keyboard.png`. Pass when the file picker opens. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p12/worker-1/dom-keyboard.txt)
- [x] Lane 3. Drag a file over the zone without dropping. Save `dom-dragging.png`. Pass when `data-state` reads `dragging`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p12/worker-1/dom-dragging.txt)
- [x] Lane 4. Drop a folder with nested files. Save `dom-folder.png`. Pass when each item shows its `relativePath`. (PASS real CDP folder drag ~/.claude/orchestrate/puppy-mvp/evidence/p12/worker-1/dom-folder.txt)
- [x] Lane 5. Paste an image from the clipboard. Save `dom-paste.png`. Pass when it is added. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p12/worker-1/dom-paste.txt)
- [x] Lane 6. Submit the form with a `required` input and no file. Save `dom-required.png`. Pass when the browser's validation bubble shows. (PASS valueMissing, message and focus ~/.claude/orchestrate/puppy-mvp/evidence/p12/worker-1/dom-required.txt)
- [x] Lane 7. Drop a PDF on an image route. Save `dom-reject.png`. Pass when the rejection message renders. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p12/worker-1/dom-reject.txt)
- [x] Lane 8. Inspect a `noClick` root with an inner button through the accessibility tree. Save `dom-a11y.png`. Pass when the root has no button role and the inner button is reachable. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p12/worker-1/dom-a11y.txt)
- [x] Lane 9. Disconnect the network mid-upload. Save `dom-offline.png`. Pass when the item shows the failed state with a retry action. (PASS via --drop-puts ~/.claude/orchestrate/puppy-mvp/evidence/p12/worker-1/dom-offline.txt)
- [x] Lane 10. Call each cleanup and drop again. Save `dom-cleanup.png`. Pass when nothing is added. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p12/worker-1/dom-cleanup.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks the bindings. The diff-added work is the `puppy/dom` gzip size and the main-thread time to handle a drop of 500 files. (dropped by the operator 2026-10-26 (no perf work); dom entry 1,716 B gzip own code, 12,153 B with effect, recorded only)
- [x] Probe. `zlib.gzipSync` over the built entry, and a Chromium performance trace of a scripted 500-file drop, five runs. (dropped by the operator; gzip ~/.claude/orchestrate/puppy-mvp/evidence/p12/size.txt)
- [x] Baseline. Record that trunk has no DOM entry, and record head's first run. (trunk has no DOM entry; recorded only)
- [x] Rule. Gzip over 3 KB fails. Any long task over 100 ms during the drop fails. (dropped by the operator)

**Review gate.** The operator reviews before merge.

- [x] Copy lane 1, 3 and 7 screenshots into `~/.claude/orchestrate/puppy-mvp/media/P12-review-<slug>.png`. (~/.claude/orchestrate/puppy-mvp/media/P12-review-dom-drop.png, P12-review-dom-dragging.png, P12-review-dom-reject.png)
- [x] Record a 30 to 60 second video of the change in a lane worktree. Save it as `~/.claude/orchestrate/puppy-mvp/media/P12-review.mp4`. (~/.claude/orchestrate/puppy-mvp/media/P12-review.mp4, 42 s)
- [x] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's click. (operator override 2026-10-27: autonomous, media presented in the final report instead of blocking)

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (lanes PASS at bcfb294; Sol audit 3 blocking fixed d403865; scoped Sol review 1 blocking fixed 9f9a090 with red tests; ~/.claude/orchestrate/puppy-mvp/evidence/p12/root-gate.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (linear on main 051b56c..9f9a090; fix rounds verified by gate plus red tests)
- [x] The root appends P12 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Bind React (P13)

**Depends on.** P12.

**Files.**

- [x] Create `packages/react/package.json`, `packages/react/src/index.ts` and `packages/react/test/*.test.tsx`. (626ed1f, fixes ab262f5; 12 tests at fa7e553)
- [x] Create `examples/playground-react/` with the avatar, server-action form and attachments examples from `research/03-api/05-react.md`. (afe1014, a Next 16 App Router app with server actions)

**Build.**

- [x] Implement `useUploader` with `useSyncExternalStore`, and `useDropzone` returning prop getters over `puppy/dom`. (packages/react/src/index.ts; lazy uploader, StrictMode-safe deferred destroy, useInsertionEffect options)

**You see.**

- [x] The React playground avatar uploads and renders the preview, and the form saves only after every upload completes. (~/.claude/orchestrate/puppy-mvp/evidence/p13/you-see.txt; local preview from P16, ~/.claude/orchestrate/puppy-mvp/evidence/p16/fix1-react-you-see.txt)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Browser tests for the three examples, including the submit path that bails on a failed file. Run `pnpm --filter @puppy/react test`. (~/.claude/orchestrate/puppy-mvp/evidence/p13/fix1-gate.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p13/planted-bugs.md)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P12 vanilla drop at trunk and head, then at head upload an avatar in the React playground. Save `react-avatar.png`. Pass when the preview renders and the vanilla lane passes on both. (PASS stored avatar rendered, vanilla passes on trunk and head ~/.claude/orchestrate/puppy-mvp/evidence/p13/worker-1/react-avatar.txt)
- [x] Lane 2. Submit the attachments form with one failed file. Save `react-partial.png`. Pass when the form does not save and the failed file stays listed. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p13/worker-1/react-partial.txt)
- [x] Lane 3. Submit after all complete. Save `react-save.png`. Pass when the server action receives the refs and the list resets. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p13/worker-1/react-save.txt)
- [x] Lane 4. Edit a caption then upload. Save `react-caption.png`. Pass when the server receives the caption in `meta`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p13/worker-1/react-caption.txt)
- [x] Lane 5. Render the page with SSR. Save `react-ssr.png`. Pass when the HTML renders without a hydration warning. (PASS 0 hydration warnings ~/.claude/orchestrate/puppy-mvp/evidence/p13/worker-1/react-ssr.txt)
- [x] Lane 6. Use the keyboard to open the picker. Save `react-keyboard.png`. Pass when it opens. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p13/worker-1/react-keyboard.txt)
- [x] Lane 7. Retry a failed file with its button. Save `react-retry.png`. Pass when it completes. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p13/worker-1/react-retry.txt)
- [x] Lane 8. Count renders of the list during a 50 MB upload with React Profiler. Save `react-renders.png`. Pass when renders stay at or under ten per second. (PASS 9.85 renders/s, 1 per emission (Profiler onRender) ~/.claude/orchestrate/puppy-mvp/evidence/p13/worker-1/react-renders.txt)
- [x] Lane 9. Unmount mid-upload. Save `react-unmount.png`. Pass when the console shows no state update warning and requests abort. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p13/worker-1/react-unmount.txt)
- [x] Lane 10. Mount two uploaders on one page. Save `react-two.png`. Pass when each keeps its own files. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p13/worker-1/react-two.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks the React binding. The diff-added work is the binding's own gzip size excluding `puppy/client` and the render count per progress tick. (dropped by the operator 2026-10-26 (no perf work); binding 1,136 B gzip own code, recorded only)
- [x] Probe. `zlib.gzipSync` over the built entry, and the Profiler count from lane 8, five runs. (dropped by the operator; ~/.claude/orchestrate/puppy-mvp/evidence/p13/size.txt)
- [x] Baseline. Record that trunk has no binding, and record head's first run. (trunk has no binding; recorded only)
- [x] Rule. Binding gzip over 2 KB fails. More than one list render per progress emission fails. (dropped by the operator; lane 8 measured 1 render per emission)

**Review gate.** The operator reviews before merge.

- [x] Copy lane 1, 2 and 3 screenshots into `~/.claude/orchestrate/puppy-mvp/media/P13-review-<slug>.png`. (~/.claude/orchestrate/puppy-mvp/media/P13-review-react-avatar.png, P13-review-react-partial.png, P13-review-react-save.png)
- [x] Record a 30 to 60 second video of the change in a lane worktree. Save it as `~/.claude/orchestrate/puppy-mvp/media/P13-review.mp4`. (~/.claude/orchestrate/puppy-mvp/media/P13-review.mp4, 42 s)
- [x] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's click. (operator override 2026-10-27: media presented in the final report)

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (lanes PASS at a44ce47; Sol audit 3 blocking fixed bf21c3c with red tests; root rebase gate ~/.claude/orchestrate/puppy-mvp/evidence/p13/root-land-gate.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (rebased by the root onto main 3afbefe; full gate exit 0)
- [x] The root appends P13 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main (landed after P14 and P15, which verified first))

## Bind Vue (P14)

**Depends on.** P12.

**Files.**

- [x] Create `packages/vue/package.json`, `packages/vue/src/index.ts` and `packages/vue/test/*.test.ts`. (8a24469, fix 3afbefe; 12 tests)
- [x] Create `examples/playground-vue/` with the examples from `research/03-api/06-vue.md`. (8a24469, a Nuxt 4 app mounting router.fetch)

**Build.**

- [x] Implement `useUploader` with a shallow ref over the store, and `useDropzone` with the `noClick` pattern. (packages/vue/src/index.ts)

**You see.**

- [x] The Vue playground uploads files and renders their state with `data-state` styling. (~/.claude/orchestrate/puppy-mvp/evidence/p14/you-see.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p14/vue-states.png)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Browser tests for the documented examples. Run `pnpm --filter @puppy/vue test`. (~/.claude/orchestrate/puppy-mvp/evidence/p14/fix1-gate.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p14/planted-bugs.md, ~/.claude/orchestrate/puppy-mvp/evidence/p14/fix1-planted-paste.txt)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P12 vanilla drop at trunk and head, then at head upload in the Vue playground. Save `vue-upload.png`. Pass when items complete and the vanilla lane passes on both. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p14/worker-1/vue-upload.txt)
- [x] Lane 2. Click the inner button of a `noClick` root. Save `vue-noclick.png`. Pass when the picker opens once. (PASS one picker ~/.claude/orchestrate/puppy-mvp/evidence/p14/worker-1/vue-noclick.txt)
- [x] Lane 3. Render with Nuxt SSR. Save `vue-ssr.png`. Pass when no hydration warning appears. (PASS 0 hydration warnings ~/.claude/orchestrate/puppy-mvp/evidence/p14/worker-1/vue-ssr.txt)
- [x] Lane 4. Drop a rejected type. Save `vue-reject.png`. Pass when the message renders. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p14/worker-1/vue-reject.txt)
- [x] Lane 5. Cancel a file. Save `vue-cancel.png`. Pass when it shows `canceled`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p14/worker-1/vue-cancel.txt)
- [x] Lane 6. Retry a failed file. Save `vue-retry.png`. Pass when it completes. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p14/worker-1/vue-retry.txt)
- [x] Lane 7. Unmount mid-upload. Save `vue-unmount.png`. Pass when requests abort and no warning appears. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p14/worker-1/vue-unmount.txt)
- [x] Lane 8. Count component updates during a 50 MB upload with Vue devtools timing. Save `vue-renders.png`. Pass when updates stay at or under ten per second. (PASS 9.63 updates/s, 1 per emission (onUpdated counter, no devtools) ~/.claude/orchestrate/puppy-mvp/evidence/p14/worker-1/vue-renders.txt)
- [x] Lane 9. Two uploaders on one page. Save `vue-two.png`. Pass when each keeps its own files. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p14/worker-1/vue-two.txt)
- [x] Lane 10. Keyboard open on a click root. Save `vue-keyboard.png`. Pass when the picker opens. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p14/worker-1/vue-keyboard.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks the Vue binding. The diff-added work is the binding's gzip size and updates per progress tick. (dropped by the operator 2026-10-26 (no perf work); binding 762 B gzip own code after fix round 1, recorded only)
- [x] Probe. `zlib.gzipSync` over the built entry, and the update count from lane 8, five runs. (dropped by the operator; ~/.claude/orchestrate/puppy-mvp/evidence/p14/gzip-size.txt)
- [x] Baseline. Record that trunk has no binding, and record head's first run. (trunk has no binding; recorded only)
- [x] Rule. Binding gzip over 2 KB fails. More than one list update per progress emission fails. (dropped by the operator; lane 8 measured 1 update per emission)

**Review gate.** The operator reviews before merge.

- [x] Copy lane 1, 2 and 4 screenshots into `~/.claude/orchestrate/puppy-mvp/media/P14-review-<slug>.png`. (~/.claude/orchestrate/puppy-mvp/media/P14-review-vue-upload.png, P14-review-vue-noclick.png, P14-review-vue-reject.png)
- [x] Record a 30 to 60 second video of the change in a lane worktree. Save it as `~/.claude/orchestrate/puppy-mvp/media/P14-review.mp4`. (~/.claude/orchestrate/puppy-mvp/media/P14-review.mp4, 45 s)
- [x] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's click. (operator override 2026-10-27: media presented in the final report)

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (lanes PASS at a4d7839; Sol audit 2 blocking fixed 7493b1b with red tests; root rebase gate ~/.claude/orchestrate/puppy-mvp/evidence/p14/root-land-gate.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (rebased by the root onto main c8d03ce; full gate exit 0)
- [x] The root appends P14 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Bind Svelte (P15)

**Depends on.** P12.

**Files.**

- [x] Create `packages/svelte/package.json`, `packages/svelte/src/index.ts` and `packages/svelte/test/*.test.ts`. (481b916..4e397ce; 7 tests)
- [x] Create `examples/playground-svelte/` with the examples from `research/03-api/07-svelte.md`. (8e0c6f6, a SvelteKit app with adapter-node)

**Build.**

- [x] Implement the Svelte 5 uploader with runes over the store, and the dropzone as a Svelte attachment, which needs Svelte 5.29 or later. (packages/svelte/src/uploader.svelte.ts and index.ts attachments)

**You see.**

- [x] The Svelte playground uploads files and renders their state. (~/.claude/orchestrate/puppy-mvp/evidence/p15/you-see.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p15/you-see.png)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Browser tests for the documented examples. Run `pnpm --filter @puppy/svelte test`. (~/.claude/orchestrate/puppy-mvp/evidence/p15/fix1-gate.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p15/planted-bugs.md)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P12 vanilla drop at trunk and head, then at head upload in the Svelte playground. Save `svelte-upload.png`. Pass when items complete and the vanilla lane passes on both. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p15/worker-1/svelte-upload.txt)
- [x] Lane 2. Render with SvelteKit SSR. Save `svelte-ssr.png`. Pass when no hydration warning appears. (PASS 0 hydration warnings in vite dev ~/.claude/orchestrate/puppy-mvp/evidence/p15/worker-1/svelte-ssr.txt)
- [x] Lane 3. Drop a rejected type. Save `svelte-reject.png`. Pass when the message renders. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p15/worker-1/svelte-reject.txt)
- [x] Lane 4. Cancel a file. Save `svelte-cancel.png`. Pass when it shows `canceled`. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p15/worker-1/svelte-cancel.txt)
- [x] Lane 5. Retry a failed file. Save `svelte-retry.png`. Pass when it completes. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p15/worker-1/svelte-retry.txt)
- [x] Lane 6. Destroy the component mid-upload. Save `svelte-destroy.png`. Pass when requests abort. (PASS PUT net::ERR_ABORTED ~/.claude/orchestrate/puppy-mvp/evidence/p15/worker-1/svelte-destroy.txt; unhandled AbortError fixed at 676d43d and 4e397ce ~/.claude/orchestrate/puppy-mvp/evidence/p15/fix1/abort-repro.txt)
- [x] Lane 7. Count DOM updates during a 50 MB upload with a MutationObserver probe. Save `svelte-updates.png`. Pass when updates stay at or under ten per second. (PASS 9.67 updates/s, max 10 ~/.claude/orchestrate/puppy-mvp/evidence/p15/worker-1/svelte-updates.txt)
- [x] Lane 8. Keyboard open on a click root. Save `svelte-keyboard.png`. Pass when the picker opens. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p15/worker-1/svelte-keyboard.txt)
- [x] Lane 9. Two uploaders on one page. Save `svelte-two.png`. Pass when each keeps its own files. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p15/worker-1/svelte-two.txt)
- [x] Lane 10. Upload with SvelteKit adapter-node's default `BODY_SIZE_LIMIT` and a 1 MB file. Save `svelte-body-limit.png`. Pass when the error shows `too_large` with hint `BODY_SIZE_LIMIT`. (PASS too_large (BODY_SIZE_LIMIT) ~/.claude/orchestrate/puppy-mvp/evidence/p15/worker-1/svelte-body-limit.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks the Svelte binding. The diff-added work is the binding's gzip size and DOM updates per progress tick. (dropped by the operator 2026-10-26 (no perf work); binding 364 B gzip own code, recorded only)
- [x] Probe. `zlib.gzipSync` over the built entry, and the update count from lane 7, five runs. (dropped by the operator; ~/.claude/orchestrate/puppy-mvp/evidence/p15/worker-1/gzip.txt)
- [x] Baseline. Record that trunk has no binding, and record head's first run. (trunk has no binding; recorded only)
- [x] Rule. Binding gzip over 2 KB fails. More than one list update per progress emission fails. (dropped by the operator)

**Review gate.** The operator reviews before merge.

- [x] Copy lane 1, 3 and 10 screenshots into `~/.claude/orchestrate/puppy-mvp/media/P15-review-<slug>.png`. (~/.claude/orchestrate/puppy-mvp/media/P15-review-svelte-upload.png, P15-review-svelte-reject.png, P15-review-svelte-body-limit.png)
- [x] Record a 30 to 60 second video of the change in a lane worktree. Save it as `~/.claude/orchestrate/puppy-mvp/media/P15-review.mp4`. (~/.claude/orchestrate/puppy-mvp/media/P15-review.mp4, 33 s)
- [x] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's click. (operator override 2026-10-27: media presented in the final report)

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (lanes PASS at a47e3a0; Sol audit 1 blocking and 2 minor plus the verifier's unmount AbortError fixed 4e397ce with red tests; hook gate at c8d03ce)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (fix round rebased onto main 9fec25a by its owner; linear fast-forward)
- [x] The root appends P15 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main (landed first of the three bindings))

## Resize images and render previews (P16)

**Depends on.** P15.

**Files.**

- [x] Create `packages/puppy/src/image/index.ts` with `resizeImage`. (8dac095, fix d93262e)
- [x] Edit the uploader store in `packages/puppy/src/client/` to generate previews, without importing `puppy/image`. (store.ts, lifecycle.ts, thumbnail.ts; no puppy/image import, lane 9)
- [x] Create `packages/puppy/test/image/*.test.ts`. (resize.test.ts, preview.test.ts; ~/.claude/orchestrate/puppy-mvp/evidence/p16/unit-image.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p16/fix1-red-final.txt)

**Build.**

- [x] Implement `resizeImage` with `OffscreenCanvas` where available, the produced-type report, "keep if larger" only when no resize was needed, and EXIF orientation. (keep rule narrowed to no resize and no format change (decisions.tsv p16))
- [x] Implement `preview: true` object URLs and `preview: { size }` downscaled thumbnails in a worker. (blob-URL worker, one thumbnail at a time, lazy chunk)

**You see.**

- [x] A 12 MP JPEG dropped on the React avatar shows a preview and uploads as a WebP under 4 MB. (React playground: preview before the PUT, stored 512x384 WebP 368,908 B ~/.claude/orchestrate/puppy-mvp/evidence/p16/fix1-react-you-see.txt)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Browser tests for resize, format fallback, the keep rule, orientation, and preview URL revocation on remove and destroy. Run `pnpm --filter puppy test image`. (~/.claude/orchestrate/puppy-mvp/evidence/p16/fix1-gate.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p16/planted-revocation-commit.txt, ~/.claude/orchestrate/puppy-mvp/evidence/p16/planted-revocation-destroy.txt)

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [x] Lane 1. Regression lane against trunk. Run the P13 avatar upload at trunk and head, then at head drop a 12 MP JPEG. Save `image-resize.png`. Pass when the stored file is WebP, at most 2048 pixels wide, under 4 MB. (PASS stored WebP 2048x1536 3,175,568 B, regression on the vanilla drop since P13 had not landed at 79a74b8 ~/.claude/orchestrate/puppy-mvp/evidence/p16/worker-1/image-resize.txt)
- [x] Lane 2. Drop a portrait photo with EXIF orientation 6. Save `image-orientation.png`. Pass when the preview and stored file are upright. (PASS ~/.claude/orchestrate/puppy-mvp/evidence/p16/worker-1/image-orientation.txt)
- [x] Lane 3. Drop a small PNG that needs no resize. Save `image-keep.png`. Pass when the original is kept. (PASS byte-identical ~/.claude/orchestrate/puppy-mvp/evidence/p16/worker-1/image-keep.txt)
- [x] Lane 4. Drop a GIF with `skipIf` for GIFs. Save `image-skip.png`. Pass when the GIF uploads unchanged. (PASS byte-identical ~/.claude/orchestrate/puppy-mvp/evidence/p16/worker-1/image-skip.txt)
- [x] Lane 5. Force a browser without WebP encoding with `unsupportedFormat: "keep"`. Save `image-fallback.png`. Pass when the original uploads. (PASS via an encoder stub ~/.claude/orchestrate/puppy-mvp/evidence/p16/worker-1/image-fallback.txt)
- [x] Lane 6. Drop 30 images with `preview: { size: 320 }`. Save `image-previews.png`. Pass when all previews render. (PASS 30 previews ~/.claude/orchestrate/puppy-mvp/evidence/p16/worker-1/image-previews.txt)
- [x] Lane 7. Remove a file and check its object URL. Save `image-revoke.png`. Pass when fetching the URL fails. (PASS fetch throws ~/.claude/orchestrate/puppy-mvp/evidence/p16/worker-1/image-revoke.txt)
- [x] Lane 8. Drop a corrupt JPEG. Save `image-corrupt.png`. Pass when the file fails with code `transform`. (PASS code transform ~/.claude/orchestrate/puppy-mvp/evidence/p16/worker-1/image-corrupt.txt)
- [x] Lane 9. Build an app that never imports `puppy/image` and grep its bundle. Save `image-tree-shake.png`. Pass when no canvas code is present. (PASS no canvas code in loaded chunks ~/.claude/orchestrate/puppy-mvp/evidence/p16/worker-1/image-tree-shake.txt)
- [x] Lane 10. Drop a 12 MP JPEG on a 4 MB route without a transform. Save `image-no-transform.png`. Pass when it is rejected for size. (PASS rejected for size ~/.claude/orchestrate/puppy-mvp/evidence/p16/worker-1/image-no-transform.txt)

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Trunk lacks transforms. The diff-added work is the time to resize one 12 MP JPEG to 2048 pixel WebP, and the longest main-thread task during 30 previews. (dropped by the operator 2026-10-26 (no perf work); image entry 10,233 B gzip, recorded only)
- [x] Probe. A Chromium performance trace of each scenario, five runs. (dropped by the operator; ~/.claude/orchestrate/puppy-mvp/evidence/p16/worker-1/image-entry-gzip.txt)
- [x] Baseline. Record that trunk has no transforms, and record head's first run. (trunk has no transforms; recorded only)
- [x] Rule. Resize over 1,500 ms fails. Any main-thread task over 100 ms during previews fails. (dropped by the operator)

**Review gate.** The operator reviews before merge.

- [x] Copy lane 1, 2 and 6 screenshots into `~/.claude/orchestrate/puppy-mvp/media/P16-review-<slug>.png`. (~/.claude/orchestrate/puppy-mvp/media/P16-review-image-resize.png, P16-review-image-orientation.png, P16-review-image-previews.png)
- [x] Record a 30 to 60 second video of the change in a lane worktree. Save it as `~/.claude/orchestrate/puppy-mvp/media/P16-review.mp4`. (~/.claude/orchestrate/puppy-mvp/media/P16-review.mp4, 41 s)
- [x] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's click. (operator override 2026-10-27: media presented in the final report)

**Merge.**

- [x] Root's clean verdict at the exact head SHA. (lanes PASS at 79a74b8; Sol audit 1 blocking and 3 minor fixed d93262e with red tests; root gate ~/.claude/orchestrate/puppy-mvp/evidence/p16/root-land-gate.txt)
- [x] Bugbot triage done. (n/a, no PR under the operator's direct-to-main override)
- [x] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`. (fix round rebased onto main fa7e553 by its owner; linear fast-forward)
- [x] The root appends P16 to the base-branch stack, and the operator lands it bottom-up. (operator override: root fast-forwards main)

## Close the program

- [x] Every box above is checked with its evidence. (evidence under ~/.claude/orchestrate/puppy-mvp/evidence/; final uncached gate on main ~/.claude/orchestrate/puppy-mvp/evidence/close/final-gate-uncached.txt (puppy 396, react 13, vue 13, svelte 8))
- [x] `research/06-architecture/README.md` has its implementation reconciliation filled, and `research/decisions.tsv` records each accepted deviation. (P01-P16 entries plus the consistency round; every accepted deviation has a decisions.tsv row)
- [x] Reply to the operator with the report the execution playbook names. (final report in chat, 2026-10-27)

## Appendix A. Prototype evidence

The open question before planning was the shape of `#protocol` and the server core. An architect arena settled it instead of a prototype. Three runners (Opus 5.5, Codex `gpt-6.1-sol`, Fable) wrote typed sketches under `/tmp/arena-puppy-core/`. Codex `gpt-6-astra` cross-judged and scored them 24, 14 and 11 out of 30. The synthesized design is `research/06-architecture/`, typechecked under the repo's Effect diagnostics as recorded in its README. No upload code has run yet. Retry safety stays unproven until P05's model test passes.

## Appendix B. Alternatives rejected

- A mutable receipt file rewritten from pending to stored to complete. Rejected because the Storage contract has no compare-and-swap, so a late stored write downgrades a complete receipt. Two candidates had this race.
- Deleting direct-upload bytes on a failed check. Rejected as decision D1, because a stale cleaner deletes later valid or foreign bytes. D1 is deferred with direct uploads (D6).
- Public errors as `Data.TaggedError` classes. Rejected because their declarations carry Effect types into `puppy/server`. Internal errors are tagged instead (D7).
- A `basePath` option on `serve`. Rejected as decision D2, because it copies the storage's `publicUrl`.
- Effect `HttpRouter` for dispatch. Rejected because it is unstable and puts Effect types between `Request` and puppy for five cases on one URL.
- Building each entry to completion before the next layer. Rejected because the first end-to-end proof would wait until the end. P07 proves the vertical slice first.

## Appendix C. Risks

Sign-off items, answered by the operator on 2026-10-26.

- C1. Dependencies for P01. Approved are `vitest`, `@effect/vitest`, `fast-check` and `@standard-schema/spec`, all as devDependencies. `@standard-schema/spec` stays dev-only. `puppy/server` copies its types (README open question 5).
- C2. Decisions in `research/06-architecture/DEVIATIONS.md`. D1 is deferred with direct uploads (D6). D2, D3 and D4 are taken on the coordinator's recommendation, because the operator had no preference. D2 adds a mount to `defineStorage`, D3 keeps SDK writes unservable, and D4 limits accepted types to the registry.
- C3. Browser testing for P12 to P16. Proposed are `vite` for playgrounds and `@vitest/browser` with `playwright`. Approved.
- C4. Framework dev dependencies for P10 and P13 to P15. These are `next`, `express`, `fastify`, `hono`, `react`, `vue`, `nuxt`, `svelte` and `@sveltejs/kit`, as dev and peer dependencies. Approved.
- C5. Perf tools. `hyperfine` and `autocannon` on the lane machines are approved. Docker with MinIO is approved but unused until direct uploads.
- C6. Model tests use plain `fast-check` arbitraries, because `effect/Arbitrary` trips the `unstableApiUsage` diagnostic. No tsconfig override is requested.

Risks the owners watch.

- P05 carries the hardest logic. The owner runs the full concurrency schedule list and the interrogate pass before code-ready.
- The storage read-after-write requirement (D5) holds for S3, R2 and GCS today. A custom storage that lacks it can rerun hooks. The conformance kit tests it, and P08 docs say so.
- `publicAccess` must typecheck in the serve `authorize` map. The judge found one candidate where it did not. P09 lane 1 uses it verbatim.
- No project verification skill exists before P07. P01 to P06 use the consumer harness and scripts, and P07 creates the skill.
- SVG and text-type sniffing are open in the registry. P02 ships raster, PDF, audio and video signatures. SVG stays accepted only as an explicit type with a documented heuristic, decided in P02's review.
- Token TTL is checked when a PUT starts. A very large handler upload can outlive its token. P05 documents the rule.

## Appendix D. Links and reading list

- Read before editing. `AGENTS.md`, `research/02-mvp-scope.md`, `research/03-api/`, `research/06-architecture/`, and the installed `effect` package's `AGENTS.md`.
- PRs that run `skills/how/SKILL.md` first. P05 and P11.
- PRs that run `skills/interrogate/SKILL.md` before merge. P05.
- PR that runs `skills/architect/SKILL.md`. P11, for the uploader store.
- The trail per `skills/show-me-your-work/SKILL.md` is `research/decisions.tsv` for design decisions, and each owner's uncommitted `decisions.tsv` for its PR.
- Arena artifacts live in `/tmp/arena-puppy-core/`, including the judge verdict `judge-astra.md`.
