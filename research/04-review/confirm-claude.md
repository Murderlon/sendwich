# Claude confirmation

Final verdict: BLOCK

| your round-2 blocker | fixed? (yes / no) | evidence (file:line) |
|---|---|---|
| B1 `serve` scoped to storage, so a public mount leaks private files | no (the shape landed, but it contradicts 00) | 02:132-151 has one mount per storage, an `authorize` map per route with typed claims, `publicAccess` from `puppy/server` (01:7, 01:57, 02:135), and 404 for an unlisted route or a key with no receipt (02:142). 00:36 and 01:82 reserve `.puppy/`. But 02:132 says "core finds each key's route from its receipt", while 00:36 stores receipts at `.puppy/receipts/<id>.json`. A serve request carries only the key, `key()` output need not contain the id (01:26, 01:68), and `Storage` has no `list` (03:22-31), so the lookup can't happen. 00:39 also never says the receipt holds route or claims, and 02:141 relies on both. |
| B2 key signed at POST but built from sniffed bytes | yes | 00:27-29 checks the declared type at POST, derives ext from it, runs `key()` at POST, and sniffs the first chunk at PUT. 00:33 has the token bind the type. 00:34 covers the presign complete path. 01:68 runs `key()` "at POST, before bytes exist". 01:73-74 says type is declared then verified and ext comes from the type. `declaredType` is gone (grep finds no hits), and 01:89 agrees. 08:24 and 08:36 don't conflict, because the declared type is the transformed file's type. |
| B3 `role="button"` on roots that contain buttons | yes | 04:95-98 has the contract: role/tabIndex only on click roots, `noClick` for roots with buttons, input `tabIndex=-1` but focusable. 05:22-31 moves Retry, the refs and Save outside the root, and the root now holds only the hidden input, preview and progress. 05:72 and 07:19-22 have roots with no other interactive children. 06:17 and 06:21-23 use `noClick` with the inner button. 05:98 adds `noClick?`. 05:105 and 07:47 match. |

## If BLOCK: the single remaining defect and the exact line-level fix (max 1)

**Serve can't find a key's receipt, because receipts are indexed by id (00:36) and serve resolves by key (02:132).** I proposed this split in round 2, so the bug is mine. The token binds both id and key (00:33), so retries can index by key just as well. Index the receipt by key and store what serve needs:

- 00:36: `` under the reserved `.puppy/receipts/<key>.json` prefix `` (instead of `<id>.json`). Add: `` A receipt holds `{ id, route, claims, status, result }`. ``
- 00:44: `` key exists, receipt missing or receipt.id ≠ token id → unrelated collision: fail with "server", never overwrite ``
- 02:132: `` Core reads `.puppy/receipts/<key>.json` to find the key's route and claims, then applies that route's rule. ``
