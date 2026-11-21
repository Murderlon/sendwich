# The stateful uploader

`httpUpload(options).uploader(uploaderOptions)` returns a framework-free store. Bindings render its snapshot. The one-shot `httpUpload(options).upload(files)` runs the same store inside one scope.

The store does not know how bytes travel. It takes a strategy: the restrictions, known when the store is built, and `prepare(batch)`, which turns one batch into a plan per file. A plan's `run(onLoaded)` uploads that file. `httpUpload` is the only strategy today (`src/client/http-upload.ts`, with the seam in `src/client/strategy.ts`). Later uploaders, such as presigned S3 and tus, plug in at the same place.

## Shape

The snapshot is `UploaderSnapshot`: `{ accept, maxFiles, files, rejections, error, status, progress }`. `accept` and `maxFiles` come from the restrictions declared on `httpUpload`, so the DOM layer's file input reads them from the store. `getSnapshot()` returns one object until the next change, so React's `useSyncExternalStore` can read it directly. The store keeps one record per file: the public `UploadFile` view, the `File` to send (the transformed one once a transform ran), the plan from `prepare`, and the time its upload started. `status` and the aggregate `progress` are derived from the records on every change. They are never stored on their own.

| From | Event | To |
| --- | --- | --- |
| (new) | `add`, check passes, no transform | `idle`, or `queued` with `autoUpload` |
| (new) | `add` with a transform | `preparing` |
| `preparing` | transform done, type and size pass | `idle`, or `queued` with `autoUpload` |
| `preparing` | transform done, check fails | leaves `files`, becomes a `Rejection` |
| `preparing` | transform throws | `failed` with code `transform` |
| `idle` | `upload()` | `queued` |
| `queued` | `onBeforeUpload` returns `false` or throws, or `prepare` fails | `idle`, and a failed `prepare` sets `error` |
| `queued` | planned, and a slot is free | `uploading` |
| `uploading` | retryable failure with attempts left | `uploading` again after the backoff |
| `uploading` | the request answers 2xx | `complete` |
| `uploading` | 4xx, or retries spent | `failed` with `attempts` |
| `failed` (not `transform`) | `retry(id)`, or `retry()` when retryable | `queued` |
| `preparing`, `queued`, `uploading` | `cancel` | `canceled` |
| any | `remove`, `reset` | leaves `files` |

Every transition checks the file's current status and does nothing when it does not match. A response that lands after a cancel finds the file `canceled` and changes nothing (**Make Operations Idempotent**).

`status` is `uploading` while any file is `preparing`, `queued` or `uploading`. It is `idle` when there is no file or a file waits in `idle`. Otherwise every file is settled and it is `done`, failed files included. `failed` lists the files whose status is `failed`, and keeps its reference while those files do not change.

## Commands

`add`, `upload`, `cancel(id?)`, `retry(id?)`, `remove`, `setMeta`, `dismissRejection`, `clearRejections`, `reset`, `destroy`, plus `subscribe` and `getSnapshot`.

- `add` runs `onBeforeAdd`, then checks the count. A file beyond `maxFiles` becomes a `count` rejection. With `maxFiles: 1`, the first accepted file replaces the current one. Without a transform, type and size are checked first, so a refused file takes no slot. Each `add` replaces the previous rejections.
- `upload()` waits for transforms to finish, then queues every `idle` file as one batch: `onBeforeUpload`, `prepare`, then one request per file. It resolves `{ completed, failed, rejections, error }` once nothing is uploading, with every complete and failed file in the list.
- `retry(id)` queues one failed file as a new batch, so it gets a fresh plan. A plan keeps its idempotency key across automatic retries, and `httpUpload` keeps it across a manual retry of the same file too. `retry()` does this for every failure whose error is retryable.

## Effect mapping

- **State.** A `SubscriptionRef` holds the records. `commit(transition)` applies a pure transition and runs the concurrency rule, then interrupts the jobs of files that left `preparing` or `uploading`, offers the files that start to the dispatcher queue, and notifies. A job belongs to its status the way an XState `invoke` belongs to its state: leaving the status stops it, whichever transition caused that. `commit` is uninterruptible and synchronous, so a listener that calls a command cannot see a half-applied change, and a fiber woken by the new state cannot interrupt a commit between writing the state and starting its jobs.
- **Notification.** One notify loop runs at a time. A commit made from inside a listener does not notify on its own. The running loop stops the pass that the new snapshot superseded and starts a pass with the latest one, so no listener runs re-entrantly and every listener's last snapshot is the current one. A pass skips a listener that was unsubscribed while it ran, and `destroy()` drops every listener, so nothing hears from the uploader after a listener destroys it. `upload()` waits on the `SubscriptionRef`'s `changes` stream, not on listeners, so a change that only touches internal state, such as an add's token, keeps the snapshot object and still wakes it. A listener that throws does not stop the others. Its error is rethrown in a microtask, the way a DOM event listener's error surfaces.
- **Concurrency.** While fewer than `concurrency` files are `uploading`, the first planned `queued` file in list order starts. The rule lives in the state, not in a `Semaphore`, because Effect's semaphore lets a new taker overtake a waiter. The model test can then predict the exact order. A dispatcher fiber takes each started file from an unbounded `Queue` and forks its request, which also lets `commit` start a request whose settling commits again. The request first checks that its file is still `uploading` with the same plan, so a file canceled before dispatch sends nothing.
- **Admission.** `add` runs `onBeforeAdd`, checks the restrictions and lists the files synchronously, before it returns. Adds therefore land in call order, also when a listener calls `add`, and an `upload()` or `reset()` called after an `add` sees its files. Previews, transforms and `autoUpload` follow in a fiber. `upload()` waits until no file is `preparing`, then queues every `idle` file.
- **Batches.** A batch owns the files its own `queue` transition moved, so an `upload()` and an `autoUpload` that reach the same `idle` file prepare it once, and a batch that moved nothing, such as `retry()` with nothing failed, calls no hook and sends nothing. A batch races its own files. When `cancel`, `remove` or `reset` leaves none of them `queued` or `idle`, the batch fiber is interrupted, which aborts the `onBeforeUpload` signal or `prepare`, and `upload()` settles from the current files.
- **Transforms.** `add` runs its files' transforms one at a time in list order. Before each one it reads the file's current status and skips a file that is no longer `preparing`, so a file canceled or removed while an earlier transform runs never starts its own, and `autoUpload` still queues the rest.
- **Fibers.** Each file's transform or request runs in a `FiberMap` keyed by file id. `cancel`, `remove`, `reset` and a `maxFiles: 1` replacement interrupt that one fiber, and the interruption aborts the XHR or the fetch body. Batches, the dispatcher, commands and progress timers run in a `FiberSet`. Both live in one `Scope`, which `destroy()` closes. `destroy()` also drops the listeners, makes later commands no-ops, and leaves a pending or later `upload()` pending for good, so nothing that awaited it runs after the page that owned it is gone.
- **Retry.** `Effect.retry` with `Schedule.exponential("1 second")`, `times: attempts - 1`, `while: error.retryable`. Network, timeout, 408, 429 and 5xx failures are retryable. Other 4xx answers are not. Both the one-shot and the stateful uploader make one attempt by default, and the uploader's `retry.attempts` raises it. A retry sends the whole file again, so the backend should make a repeated request safe, for example with the idempotency key `httpUpload` passes to `headers` and `fields`.
- **Time.** Backoff sleeps, progress timers and the start times used for `bytesPerSecond` all go through `Clock`. The store captures its context when it is built, and the plain methods run commands with `Effect.runForkWith`. A test that builds the store inside `it.effect` therefore drives every timer with `TestClock`.

## Progress

The transport reports bytes per file. Those land in a map that is not part of the snapshot. A file's reported bytes never go backwards within one upload. An automatic retry that resends the body keeps showing the highest count reached so far until the new attempt passes it. While a request runs, it commits the map every 100 ms, like uppy's throttled total progress. A tick with no new bytes changes nothing and notifies nobody. Status changes commit immediately. An upload that finishes inside its first 100 ms shows no intermediate progress, only its completion.

## One-shot and uploader share one path

`handle.upload(files, options)` builds the same store in a scope with `autoUpload: false`, `concurrency: 3` and one attempt. It runs `add` and `upload`, and closes the scope. Abort interrupts the scope, which aborts every request. The rejection messages and the error mapping therefore exist once. `onProgress` fires whenever the aggregate bytes change, so it inherits the 100 ms tick.

## Rules worth knowing

- `uploader.upload()` resolves `{ completed, failed, rejections, error }`.
- The backoff is exponential from one second, with no jitter, and has no option.
- `maxFiles` counts every file in the list, `canceled` and `failed` ones included, until `remove` or `reset` drops them.
- `retry(id)` re-queues any failed file except a `transform` failure, because the user asked for it. `retry()` re-queues only failures whose error is retryable.
- `onBeforeUpload` that throws cancels the batch like `false`: its files go back to `idle`, `upload()` still resolves, and the thrown value is rethrown in a microtask so the developer sees it. `upload()` rejects only on `AbortError`.
