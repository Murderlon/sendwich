# Receipt concurrency argument

## Facts, not a status field

Each upload owns at most three storage objects, and each is written create-only.

1. The pending manifest at `.puppy/receipts/<key>.json` reserves one key for one grant. It holds the full grant. Any other manifest or object at that key is a collision.
2. The verdict witness at `.puppy/receipt-states/<id>/verdict.json` is `stored` with verified byte facts, or `rejected` with a code and the observed size and type.
3. The complete witness at `.puppy/receipt-states/<id>/complete.json` holds the hook result and the byte facts. It holds no ref and no URL.

Only `receipts.ts` writes these objects. Storage must enforce create-only atomically, never as a head followed by a put. The storage port reports a collision as the `exists` outcome, and every writer that gets `exists` reads the object and continues with the value it finds there. The first writer of each object wins.

`read` joins the facts. Complete dominates stored, and stored dominates pending. Rejected is terminal. Stored and rejected cannot both exist, because they are two values of one object. A delayed writer cannot remove a stronger fact or replace one. A complete witness carries its own byte facts, so a reader never needs a consistent snapshot across objects.

## What each request does

`resume` first compares the stored manifest with the token's full grant, including the id. A mismatch is a collision, whatever state the facts are in. This check runs before the complete branch too, so a token can never replay another upload's result.

- **Complete.** The request replays. It writes nothing and runs no hook. `respond` signs a fresh ref and resolves the URL.
- **Rejected.** The request fails with the recorded code. It writes nothing, runs no hook and deletes nothing.
- **Stored.** The request runs `finish`. `finish` re-reads complete first, so a sequential retry never reruns the hook. It runs `onUploaded`, then creates the complete witness. On `exists` it reads the winner and returns the winner's result.
- **Pending, key absent.** A handler token publishes through `checkedBody` with `ifAbsent` and its own `uploadId`. A direct token fails with `bad_input`, because nothing reached the presigned URL yet.
- **Pending, object with this grant's `uploadId`.** `verifyObject` checks exact size, type and a ranged sniff, then `recordVerdict` writes `stored` or `rejected`. On `exists`, the caller adopts the winner's verdict even if it observed different bytes. This path covers direct `complete` and handler recovery after a crash between publication and the verdict.
- **Pending, object with another or a null `uploadId`.** The request fails with `server`. It never adopts, overwrites or deletes the object, never runs a hook and never returns a ref.

## Why it converges

A crash between any two writes leaves a prefix of the fact sequence: manifest, object, verdict, complete. Every step either finds its fact present and reads it, or writes it create-only. A retry from any prefix therefore reaches the same terminal fact. The one non-idempotent step is the user's hook. A crash after its side effect but before the complete witness reruns it on retry, which the documented at-least-once contract allows. `file.id` is the idempotency key.

Two concurrent hooks may both run. Only one complete witness exists, so both requests, and every later replay, answer with the first durable result.

## No deletion (D1, deferred with direct uploads)

The core deletes nothing it did not just fail to publish, and a failed publication publishes nothing by the atomic-publish contract. A mismatched direct object gets a `rejected` verdict and stays in place. The stale-cleaner race the judge found no longer has a delete to misfire. A later valid object at the same key is refused because the verdict is already `rejected`. The key stays reserved by the manifest.

`files.delete` removes bytes but keeps the manifest and witnesses, so a stale grant cannot claim a replacement object. Ref verification and serving compare the current object's `uploadId`, size and type with the byte facts, so a later object cannot inherit the original claims.

## Fresh refs

The complete witness does not store a ref. `respond` signs one with the current clock plus the ref TTL on every response. A replay near the end of the token TTL returns a ref with its full lifetime. The token TTL bounds how long replays can mint refs, because `verifyGrant` checks expiry before `resume`.

## Assumptions

- **Read-after-write consistency (D5).** A successful create, and the object behind an `AlreadyExists`, is visible to every later read from any worker. Without it, a retry on another worker could miss a complete witness, rerun the hook, lose the create and then fail to read the winner. S3, R2 and GCS give this today. The conformance kit tests it.
- **Presign is create-only.** A bucket that lets a presigned PUT overwrite can replace bytes after a `stored` verdict. Serve and `verify` catch a size, type or `uploadId` change, but not a same-size, same-type content swap. That is a storage contract violation, listed as README open question 8.
- **Token expiry is final.** An expired token cannot finish a `stored` upload. Its bytes and receipt stay until a sweeper, and the client must start a new upload.

## Schedules the model test must include

Schedules 7 and 8, and the direct half of schedule 4, wait for the direct transport (D6). The MVP model test runs the rest.

`sketch/test/receipt-model.ts` holds these as typed data, each with literal expected responses, final receipt status, object owner and hook-call count. `sketch/test/receipts.test.ts` runs one `it.effect` per schedule against real `memoryStorage` behind a fault and barrier wrapper.

1. **Late stored write after complete.** R1 publishes and pauses before its verdict. R2 adopts the owned object, writes `stored`, runs the hook and completes. R1 resumes, gets `exists`, reads `stored`, finds complete and replays. Both return `{ call: 1 }`. The hook ran once.
2. **Two concurrent hooks returning different JSON.** R1 and R2 both run the hook and pause before the complete witness. R2 writes first. R1 gets `exists` and returns R2's result. R1, R2 and a later R3 all return `{ call: 2 }`. The hook ran twice.
3. **Crash between any two writes.** One schedule per commit point (object, verdict, hook, complete). The router is rebuilt over the same storage, then a retry succeeds. The final result is `{ call: 1 }`, or `{ call: 2 }` after a crash between the hook and the complete witness.
4. **Foreign object at the key.** With a handler token, the PUT returns 500 `server`. With a direct token, `complete` returns 500 `server`. In both, the foreign bytes are unchanged and the hook never runs.
5. **Token expiry mid-retry.** A crash after the verdict, then the clock passes the token TTL. The retry returns 401 `expired`. The receipt stays `stored`, and the hook never ran.
6. **Delete then key reuse.** Upload U completes. `files.delete` removes its bytes. A new grant whose `key()` returns the same key fails at authorize with 500 `server`. U's retry replays `{ call: 1 }` with a fresh ref, and `verify` of that ref rejects it as `invalid`.
7. **Direct-upload token presented to the handler PUT.** The PUT returns 403 `forbidden` before any storage call. The receipt stays `pending`, and no object is written.
8. **The judge's cleanup schedule.** Bad bytes X go to the presigned URL. R2 inspects X and pauses before its verdict. R1 inspects X and writes `rejected`. Valid bytes Y reach the key, through an overwriting bucket in one variant. A create-only bucket refuses them in the other. R3's `complete` returns 415 `invalid_type`. R2 resumes, gets `exists`, reads `rejected` and returns 415. Nothing is deleted. Y, or X in the create-only variant, stays at the key. The hook never runs.

## The generated model

The generated test runs `fast-check` command sequences over the same `Command` union against a pure model. The model tracks only the key owner, receipt status, winning result and bounds on hook calls. `fast-check` was not installed where the sketch was checked, so this part is pseudocode in `receipt-model.ts`. After every command these invariants must hold:

- No receipt status ever decreases.
- Once complete, every 200 carries the winning result.
- A foreign or rejected object is never deleted and never yields a ref.
- No hook runs after complete or rejected.

Before trusting the test, plant each of these mutants and require a failing, minimized sequence: skip the `uploadId` equality, overwrite the complete witness, delete on mismatch, ignore the token's transport, return the loser's hook result, and skip the id check before replay.
