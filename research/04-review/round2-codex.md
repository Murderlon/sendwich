# Codex round 2

Verdict: BLOCK

## Round 1 items

| # | addressed? (yes / partly / no) | note |
|---|---|---|
| 1 | partly | VERIFIED in 00 and 03. Server ids, create-only writes and receipt replay are promised. Atomic publication, abort cleanup, collision ownership and recovery after a completion-hook failure still lack a storage contract. Blocker 1. |
| 2 | yes | VERIFIED in 01, 02 and 05. Authorization is required, the ticket check handles absent users and tickets, saveProfile checks ownership, and POST has an explicit origin policy. |
| 3 | yes | VERIFIED in 01. Schema configuration, authorization and consuming hooks have separate inference stages. Actual puppy declarations remain UNVERIFIED because this is pseudo-code. |
| 4 | yes | VERIFIED in 00, 02 and 03. Private URLs are nullable, serving requires authorization, and safe response headers and disposition rules are specified. |
| 5 | partly | VERIFIED in 03. The SDK is route-scoped and storage ids bind tokens and refs. The contract still needs an explicit rejection rule when the configured storage id changes. Included in blocker 1. |
| 6 | yes | VERIFIED in 01. Client schema inputs and server outputs are distinguished, JSON is required, and void results normalize to null. Async validation and runtime wire checks remain implementation verification work. |
| 7 | yes | VERIFIED in 03 through 07. Repeated refs, FormData-compatible verification, server cardinality checks and busy state address the original API mismatch. The newly added React action introduces a separate failure path. Blocker 3. |
| 8 | yes | VERIFIED in 04 through 07. Shared setup no longer reads window, loader config reaches individual uploaders, and React specifies a matching empty server snapshot and lazy subscription lifecycle. |
| 9 | partly | VERIFIED in 00, 01 and 04. Hooks, messages, rejection lifecycle and batch errors exist. Formatter inference and its propagation to per-file errors remain broken. Blocker 2. |
| 10 | yes | VERIFIED in 04 and 08. Final type and size checks follow transformation, sourceAccept is separate, Blob normalization preserves identity and metadata, and transform failures have an error code. |

## Tie-breaks

- staged route inference: accept. Separate calls remove the property-order dependency identified by both reviewers.
- SSR config per uploader: accept. Passing loader data to each uploader solves the singleton hydration problem without browser globals in shared setup.
- I accept Claude's round-one required directions and the coordinator's design choices, including retaining Vue's reactive return. I do not accept the claim that retry/storage recovery and inferred formatter data are fully addressed, for the reasons below.

## Blockers (max 3, only if BLOCK)

1. `03-storage-and-files.md:22-28`, `00-overview.md:32-34`: **Retry recovery still has no complete storage contract.** This is unresolved Codex round-one item 1. VERIFIED in the drafts. The custom adapter receives no upload id, head returns only size and type, and no operation persists or reads a completion receipt. Create-only alone cannot distinguish an unrelated key collision from this upload's successful write after a lost response or process restart. If bytes commit and onUploaded then throws, returning a completed receipt and rerunning the unfinished hook are different outcomes, but the contract does not distinguish them. Atomic publication and cleanup on abort or validation failure are also still unspecified. UNVERIFIED for an implementation, which does not exist yet. Fix: specify durable upload ownership and pending/completed receipts for every adapter, not only fs and memory. For example, extend the proposed interface as follows.

   ```ts
   put(key, body, { size, type, signal, uploadId, ifAbsent: true }): Promise<void>
   head(key): Promise<{
     size: number; type: string; uploadId: string;
     receipt: UploadReceipt | null;
   } | null>
   recordReceipt(key, uploadId, receipt: UploadReceipt): Promise<void>
   ```

   Require put to publish atomically only after the body passes validation, remove incomplete writes on abort or failure, and preserve existing objects. A retry with another uploadId fails as a collision. A matching id with a receipt replays it. A matching id without a receipt reruns the at-least-once hook and then durably records its result. Reject tokens and refs whose storage id differs from the route's current storage id unless an explicit old-storage resolver exists. These are contract requirements, not a request to implement the adapters in this round.

2. `01-server-router.md:13-16`, `00-overview.md:40-46,84-87`: **Custom error data cannot retain its inferred type.** This is unresolved Codex round-one item 9 and an inconsistency introduced with formatError. VERIFIED with a minimal modeled signature in TypeScript 5.9.3. When Context is explicitly supplied to a single call, a second defaulted error-data generic uses its default rather than inferring the formatter's return. The probe loses field, while the curried call infers `{ message: string; field: string | null }`. This agrees with the [TypeScript generic-default rules](https://www.typescriptlang.org/docs/handbook/2/generics.html#generic-parameter-defaults). Independently, the displayed UploadFile uses bare UploadError and never receives Data from UploaderSnapshot, so file.error.data uses DefaultErrorData even if setup inference is fixed. Actual puppy declarations remain UNVERIFIED. Fix: separate explicit context selection from formatter inference, and propagate Data through file states.

   ```ts
   const p = createPuppy<Context>()({
     storage,
     secret,
     formatError: ({ error }) => ({
       message: error.message,
       field: error.field ?? null,
     }),
   })

   type UploadFile<Result, Meta, Data> =
     // other variants unchanged
     | { status: "failed"; error: UploadError<Data>; /* base fields */ }

   interface UploaderSnapshot<Result, Meta, Data> {
     files: readonly UploadFile<Result, Meta, Data>[]
     // other fields unchanged
   }
   ```

3. `05-react.md:64-67`: **The new submit action saves partial uploads and discards failures.** This defect is introduced by the revision. VERIFIED against 00's always-resolving upload contract and by executing the displayed action body with failed-upload results. With every file failed, the action calls saveAttachments with an empty array and then reset. With one success and one failure, it saves only the success and resets both files, losing the failed file, caption and retry state. Fix: retain the list and errors when upload fails, and reset only after save succeeds.

   ```tsx
   <form action={async () => {
     const { completed, failed } = await uploader.upload()
     if (failed.length || !completed.length) return
     await saveAttachments(ticketId, completed.map((file) => file.ref))
     uploader.reset()
   }}>
   ```

## Notes (non-blocking, max 5)

- VERIFIED in 00 and 01. POST signs a key and a sniffed type before bytes arrive, while PUT lists key selection after storage. Clarify the sequence before implementation. Sign the declared expected type, sniff and validate the incoming bytes, choose the key before publishing storage, and record the authoritative key in the receipt and ref.
- VERIFIED against [React's useFormStatus contract](https://react.dev/reference/react-dom/hooks/useFormStatus). The avatar example's useFormStatus suggestion tracks form submission, not the preceding auto-upload. Use uploader context for that busy guard and useFormStatus for the save request.
- VERIFIED in 01. route configuration also contains schemas and optional storage, so it is not all serializable or all public. State that routeConfig extracts only safe restriction data.
- Prove It Works shaped verification. I checked the revised drafts, compiled an in-memory inference probe and executed the displayed submit body. These checks verify the design defects above, not a puppy implementation.
