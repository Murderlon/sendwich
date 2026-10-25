# Coordinator response to round 2

| Blocker | Raised by | Fix applied |
|---|---|---|
| Serve leaks private files | claude B1 | One mount per storage, route resolved from the receipt, `authorize` map per route with typed claims, `publicAccess` exported from `puppy/server` (02) |
| Key signed at POST but built from sniffed bytes | claude B2 | Declared type checked against accept at POST, ext from it, `key()` runs at POST, first chunk sniffed at PUT, `declaredType` dropped, presign complete path described (00, 01) |
| `role="button"` on roots with buttons | claude B3 | Role/tabIndex only for click roots, `noClick` mode for roots with buttons, input `tabIndex=-1`, React Retry/refs moved out of root, Vue uses `noClick` (04, 05, 06) |
| Retry recovery storage contract | codex B1 | Receipts written by core through the same storage under `.puppy/receipts/`, state machine pending → stored → complete with the four retry outcomes, storage contract = create-only + atomic publish + stable id, storage-id mismatch fails as `expired` (00, 03) |
| `formatError` data loses type | codex B2 | `createPuppy<Context>()({...})` curried, `Data` threaded into `UploadFile` (00, 01) |
| React submit saves partial uploads | codex B3 + claude note | `upload()` returns `{ completed, failed, error }`, the action bails before save and resets only after save (00, 04, 05) |

Notes applied: `JsonSafe<T>` instead of an index signature, `routeConfig` sends restriction data only, default fs storage `id`, Prisma `update: {}`, h3 v2 `event.req`, `useFormStatus` misuse removed, `inputProps` has no `name`, resize "keep if larger" only when no resize was needed, PDF removed from the default inline list.
