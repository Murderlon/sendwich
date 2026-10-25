# Codex confirmation

Final verdict: BLOCK

| your round-2 blocker | fixed? (yes / no) | evidence (file:line) |
|---|---|---|
| 1. Retry recovery storage contract and storage identity | no | `03-api/00-overview.md:33` rejects storage-id mismatches; `03-api/03-storage-and-files.md:25` requires atomic publication and abort/error cleanup; `03-api/00-overview.md:39-42` distinguishes stored hooks from completed receipts. However, `03-api/00-overview.md:43-44` treats a pending receipt as proof of ownership, while `03-api/03-storage-and-files.md:24-27` neither stores nor exposes the object's upload identity. Collision ownership remains unresolved. |
| 2. Inferred formatter data and per-file propagation | yes | `03-api/01-server-router.md:13-16` separates explicit Context selection from formatter inference. `03-api/00-overview.md:52-58` carries Data into failed-file errors, and `03-api/00-overview.md:96-99` propagates it through snapshot files and batch errors. No contradiction found in these fixes. |
| 3. React submit saves partial uploads and discards failures | yes | `03-api/05-react.md:67-70` checks batch errors, failed files and empty completion before saving, then resets only after save succeeds; this matches `03-api/00-overview.md:106`. Executing the displayed action confirmed retained state for all-failed, partial, batch-error, empty and save-failure cases, and save-before-reset on success. No contradiction found in this fix. |

## If BLOCK: the single remaining defect and the exact line-level fix (max 1)

**A pending receipt does not prove ownership of the existing bytes (round-2 blocker 1).** An unrelated object already occupies key K. Upload A writes its pending receipt, then crashes before its create-only put. On retry, overview line 43 adopts the unrelated object as A's upload. The same problem occurs if another upload wins K after A's receipt is written. Both histories are indistinguishable from A's successful put followed by a crash because head exposes only size and type. This contradicts the collision rejection promised at overview line 44.

Exact fix:

- In `03-api/03-storage-and-files.md:24`, add `uploadId` to put options. At line 25, require the upload identity and validated bytes to publish atomically and durably, preserving both on an AlreadyExists collision. At line 27, return `{ size, type, uploadId }`; objects without ownership metadata return `uploadId: null`.
- Replace `03-api/00-overview.md:43-44` with: `retry with pending and an existing key: head.uploadId must equal this upload's id before marking stored; a different or absent uploadId is a collision, fails with server, and never runs onUploaded or issues a ref. If the key is absent, retry the create-only put. An existing key without this upload's receipt also fails as a collision.`
- Update the contract summaries at `03-api/03-storage-and-files.md:36` and `03-api/00-overview.md:36,118` to include atomic, durable per-object upload identity as an adapter requirement. Core-managed receipts can remain unchanged.

This is a pseudo-code contract confirmation, not verification of an implementation.
