# Public API redesign run

Playbook: figure-it-out. Commits go straight to main, as the operator asked.

- [x] Read the Principles section of poteto-mode.
- [x] Phase A. Frame. Done means `pnpm check && pnpm test && pnpm build` pass, the public surface diff from `.audit/api-surface.mjs` matches the change list, and the verify skill's consumer and browser runs pass.
- [x] Phase B. Design. Riskiest unknown first: single-object route typing, prototyped in `packages/puppy/test/proto/route.proto.ts` (async claims, Date rejection, void result, missing authorize; planted bug fails).
- [x] Phase C. Run the loop. Units U1 to U6 landed as one code commit, because each unit rewrote the same tests and every commit must pass the hooks; each unit was typechecked before the next, and the tests were migrated once by three parallel agents on disjoint files.
  - [x] U1. Routes as one object with `read`; one handler per framework; drop publicAccess, router.serve, ServeOptions, to*FileHandler; `ctx` becomes `context`; `fileMeta` becomes `meta`; async authorize claims fixed.
  - [x] U2. Error data through a `Register` interface; drop the Data type parameter; `createPuppy<Context>(options)`.
  - [x] U3. `Storage.put` returns an outcome; drop AlreadyExists; unexport defineStorage; memoryStorage takes publicUrl.
  - [x] U4. Client: drop retry.backoff and UploadFiles; upload takes DroppedFile; `dismissRejection(id?)`; CanceledFile; status `complete`; picker accept in the snapshot; one per-route `RouteConfig` plus `RouterConfig`, re-exported from the client.
  - [x] U5. Bindings: one bound uploader type, one dropzone options type, Vue `useDropzone` named return.
  - [x] U6. Unexport MaybePromise, JsonSafe, StandardSchemaV1; generic names `Context`, `Routes`.
  - [x] U7. research/03-api, README, AGENTS.md and decisions.tsv match the code.
- [x] Phase D. Decision rows in research/decisions.tsv, phase public-api.
- [x] Phase E. Full gate exit 0; public surface diff matches the plan; verify browser lane (drop completes, PDF rejected) and consumer lane (Register error data on the wire, uploader status complete, avatar served 200, mount root 404); independent review by fable found no serious issue, and its findings 1, 2 and 4 are fixed. deslop: skip, the lint rules and the review covered the diff.
- [x] Docs commit d1fb369 by a prose agent; two Shape bullets in research/06-architecture/README.md fixed by hand.
