# Architecture: the stateful uploader (P11)

`upload.<route>.uploader(options)` returns a framework-free store. Bindings render its snapshot. The one-shot `upload()` runs the same store inside one scope. The owner's own sketch replaces the architect panel the plan names.

## Shape

The snapshot is the `UploaderSnapshot` of `research/03-api/00-overview.md`: `{ files, rejections, error, status, progress, refs }`. `getSnapshot()` returns one object until the next change, so React's `useSyncExternalStore` can read it directly. The store keeps one record per file: the public `UploadFile` view, the `File` to send (the transformed one once a transform ran), the grant from authorize, and the time its upload started. `status`, `refs` and the aggregate `progress` are derived from the records on every change. They are never stored on their own.

| From | Event | To |
| --- | --- | --- |
| (new) | `add`, check passes, no transform | `idle`, or `queued` with `autoUpload` |
| (new) | `add` with a transform | `preparing` |
| `preparing` | transform done, type and size pass | `idle`, or `queued` with `autoUpload` |
| `preparing` | transform done, check fails | leaves `files`, becomes a `Rejection` |
| `preparing` | transform throws | `failed` with code `transform` |
| `idle` | `upload()` | `queued` |
| `queued` | `onBeforeUpload` returns `false`, or authorize fails | `idle`, and authorize sets `error` |
| `queued` | granted, and a slot is free | `uploading` |
| `uploading` | retryable failure with attempts left | `uploading` again after the backoff |
| `uploading` | PUT answers | `complete` |
| `uploading` | 4xx, or retries spent | `failed` with `attempts` |
| `failed` (not `transform`) | `retry(id)`, or `retry()` when retryable | `queued` |
| `preparing`, `queued`, `uploading` | `cancel` | `canceled` |
| any | `remove`, `reset` | leaves `files` |

Every transition checks the file's current status and does nothing when it does not match. A PUT that lands after a cancel finds the file `canceled` and changes nothing (**Make Operations Idempotent**).

`status` is `busy` while any file is `preparing`, `queued` or `uploading`. It is `idle` when there is no file or a file waits in `idle`. Otherwise every file is settled and it is `done`.

## Commands

`add`, `upload`, `cancel(id?)`, `retry(id?)`, `remove`, `setMeta`, `dismissRejection`, `clearRejections`, `reset`, `destroy`, plus `subscribe` and `getSnapshot`.

- `add` runs `onBeforeAdd`, then checks the count. A file beyond `maxFiles` becomes a `count` rejection. With `maxFiles: 1`, the first accepted file replaces the current one. Without a transform, type and size are checked first, so a refused file takes no slot. Each `add` replaces the previous rejections.
- `upload()` waits for transforms to finish, then queues every `idle` file as one batch: `onBeforeUpload`, one authorize POST, then the PUTs. It resolves `{ completed, failed, rejections, error }` once nothing is busy, with every complete and failed file in the list.
- `retry(id)` queues one failed file as a new batch, so it gets a fresh grant. `retry()` does this for every failure whose error is retryable.

## Effect mapping

- **State.** A `Ref` holds the records. `commit(transition)` applies a pure transition and runs the concurrency rule, then interrupts the jobs of files that left `preparing` or `uploading`, offers the files that start to the start queue, and notifies. All of that is synchronous, so a listener that calls a command cannot see a half-applied change. Listeners run first, then the internal waiters that `upload()` blocks on, so a one-shot sees its last progress before its scope closes.
- **Concurrency.** While fewer than `concurrency` files are `uploading`, the first granted `queued` file in list order starts. The rule lives in the state, not in a `Semaphore`, because Effect's semaphore lets a new taker overtake a waiter. The model test can then predict the exact order. A dispatcher fiber takes each started file from an unbounded `Queue` and forks its PUT. The PUT first checks that its file is still `uploading` with the same grant, so a file canceled before dispatch sends nothing.
- **Admission.** `add` and `upload()` share a one-permit lock. `add` takes it as it is called and holds it until the files are in the list, so `add(files); upload()` uploads those files even while the config is still loading.
- **Fibers.** Each file's prepare or PUT runs in a `FiberMap` keyed by file id. `cancel`, `remove`, `reset` and a `maxFiles: 1` replacement interrupt that one fiber, and the interruption aborts the XHR or the fetch body. Batches, the config fetch, the dispatcher, commands and progress timers run in a `FiberSet`. Both live in one `Scope`, which `destroy()` closes. `destroy()` also drops the listeners, makes later commands no-ops, and rejects a pending `upload()` with an `AbortError`.
- **Retry.** `Effect.retry` with `Schedule.exponential("1 second")`, `times: attempts - 1`, `while: error.retryable`. Network, timeout and 5xx failures are retryable. Every 4xx code carries `retryable: false`, as does a key collision. The authorize POST uses the same schedule. The grant stays valid across PUT retries, because the server's receipts make a repeated PUT with one token safe.
- **Time.** Backoff sleeps, progress timers and the start times used for `bytesPerSecond` all go through `Clock`. The store captures its context when it is built, and the plain methods run commands with `Effect.runForkWith`. A test that builds the store inside `it.effect` therefore drives every timer with `TestClock`.

## Progress

The transport reports bytes per file. Those land in a map that is not part of the snapshot. Progress is emitted with a leading and trailing throttle of 100 ms, like uppy's throttled total progress. The first report commits at once, later reports inside the window set a dirty flag, and the timer commits once at the end of the window. Status changes commit immediately and carry the latest bytes. Progress therefore emits at most ten snapshots a second, whatever the concurrency.

## One-shot and uploader share one path

`upload.<route>.upload(files, options)` builds the same store in a scope with `autoUpload: false`, `concurrency: 3` and one attempt. It runs `add` and `upload`, and closes the scope. Abort interrupts the scope, which aborts every request. The `Transport` service, the config cache with its ETag, the rejection messages and the error mapping therefore exist once. `onProgress` fires whenever the aggregate bytes change, so it inherits the 100 ms throttle.

## Beyond `research/03-api/`

- `uploader.upload()` also resolves `rejections`, matching the P07 one-shot result.
- `messages` lives on `createClient` as 04 shows, and the one-shot uses it too.
- `retry.backoff` accepts only `"exponential"`. Its base is one second and it has no jitter.
- `preview` and `sourceAccept` are left for P16 and P12, which consume them. `preview` stays `null`.
- `maxFiles` counts every file in the list, `canceled` and `failed` ones included, until `remove` or `reset` drops them.
- `retry(id)` re-queues any failed file except a `transform` failure, because the user asked for it. `retry()` re-queues only failures whose error is retryable.
- `onBeforeUpload` that throws leaves the batch `idle` and rejects `upload()` with the thrown value.
