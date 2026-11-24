# The stateful uploader

`httpUpload(options).uploader(uploaderOptions)` returns a framework-free store. Bindings render its snapshot. `uploaderOptions` may also be a getter. The store calls it for `input` at each batch and for `onBeforeAdd`, `onBeforeUpload` and `onFileComplete` at each call, and reads every other option once, when it is built. Each binding passes its framework's options through this getter, so the rule for which options stay live lives in the client and not in four bindings. The one-shot `httpUpload(options).upload(files)` runs the same store inside one scope.

The store does not know how bytes travel. It takes a strategy: the restrictions, known when the store is built, and `prepare(batch)`, which turns one batch into a plan per file. A plan's `run(onLoaded)` uploads that file. `httpUpload` is the only strategy today (`src/client/http-upload.ts`, with the seam in `src/client/strategy.ts`). Later uploaders, such as presigned S3 and tus, plug in at the same place.

## Shape

The snapshot is `UploaderSnapshot`: `{ accept, maxFiles, files, rejections, status, failed, progress }`. `accept` and `maxFiles` come from the restrictions declared on `httpUpload`, so the DOM layer's file input reads them from the store. `getSnapshot()` returns one object until the next change, so React's `useSyncExternalStore` can read it directly. The store keeps one record per file: the public `UploadFile` view, the `File` to send (the transformed one once a transform ran), the plan from `prepare`, and the time its upload started. `status` and the aggregate `progress` are derived from the records on every change. They are never stored on their own.

| From | Event | To |
| --- | --- | --- |
| (new) | `add`, check passes, no transform | `idle`, or `queued` with `autoUpload` |
| (new) | `add` with a transform | `preparing` |
| `preparing` | transform done, type and size pass | `idle`, or `queued` with `autoUpload` |
| `preparing` | transform done, check fails | leaves `files`, becomes a `Rejection` |
| `preparing` | transform throws | `failed` with code `transform` |
| `idle` | `upload()` | `queued` |
| `queued` | `onBeforeUpload` returns `false` or throws | `idle` |
| `queued` | the `input` getter throws, or `prepare` fails after its attempts | `failed` with the batch error |
| `queued` | planned, and a slot is free | `uploading` |
| `uploading` | retryable failure with attempts left | `queued` with its plan, until its backoff ends |
| `uploading` | the request answers 2xx | `complete` |
| `uploading` | 4xx, or retries spent | `failed` with `attempts` |
| `failed` (not `transform`) | `upload()`, `retry(id)`, or `retry()` when retryable | `queued` |
| `failed` with code `transform` | `retry(id)` | `preparing` |
| `canceled` | `retry(id)` | `queued`, or `preparing` when its transform never finished |
| `preparing`, `queued`, `uploading` | `cancel` | `canceled` |
| `preparing`, `queued`, `uploading` | `destroy` | `canceled` |
| `idle`, `preparing`, `queued`, `uploading` | the one-shot `upload`'s signal aborts | `canceled` |
| any | `remove`, `reset` | leaves `files` |

Every transition checks the file's current status and does nothing when it does not match. A response that lands after a cancel finds the file `canceled` and changes nothing (**Make Operations Idempotent**).

`status` leaves `canceled` files out, and the first rule that matches wins. It is `uploading` while any file is `queued` or `uploading`, or `preparing` with an upload waiting for it: `autoUpload`, a `retry(id)` that reran the transform, or an `upload()` call that waits for transforms to finish. It is `idle` when a file waits in `idle`, when a file is `preparing` with nothing waiting for it, or when no file is left. It is `error` when a file failed, and `success` otherwise, so `status === "success"` is the whole ready check and a cancel of every file reads `idle`. There is no uploader-wide error: a refused batch fails each of its files with the batch error, so per-file UI shows it and `retry` reaches it. `failed` lists the files whose status is `failed`, and keeps its reference while those files do not change.

## Commands

`add`, `upload`, `cancel(id?)`, `retry(id?)`, `remove`, `setMeta`, `dismissRejection`, `clearRejections`, `reset`, `destroy`, plus `subscribe` and `getSnapshot`.

- `add` first refuses a local file that matches a listed file that is not canceled, or an earlier file of the same `add`, on name, size, `lastModified` and `relativePath`, as a `duplicate` rejection. With `maxFiles: 1` it compares only within the same `add`, because the pick replaces the listed file. Then it runs `onBeforeAdd` and checks the count. A file beyond `maxFiles` becomes a `count` rejection. With `maxFiles: 1`, the first accepted file replaces the current one. Without a transform, type and size are checked first, so a refused file takes no slot. Each `add` replaces the previous rejections.
- `upload()` waits for transforms to finish, then queues every `idle` file and every failed file, except a `transform` failure, as one batch: `onBeforeUpload`, `prepare`, then one request per file. So a person who fixes what the backend refused presses Upload again. It resolves `{ completed, failed, canceled, rejections }` once nothing is uploading, with every file in exactly one of the three file lists.
- `retry(id)` queues one failed or canceled file as a new batch, so it gets a fresh plan. A file whose transform failed, or was canceled before its transform finished, runs its transform again first. A plan keeps its idempotency key across automatic retries, and `httpUpload` keeps it across a manual retry of the same file too. `retry()` does this for every failure whose error is retryable, and never for a canceled file: a cancel is the person's choice.

## Effect mapping

- **State.** A `SubscriptionRef` holds the records. `commit(transition)` applies a pure transition and runs the concurrency rule, then interrupts the jobs of files that left `preparing` or `uploading`, offers the files that start to the dispatcher queue, and notifies. A job belongs to its status the way an XState `invoke` belongs to its state: leaving the status stops it, whichever transition caused that. `commit` is uninterruptible and synchronous, so a listener that calls a command cannot see a half-applied change, and a fiber woken by the new state cannot interrupt a commit between writing the state and starting its jobs.
- **Notification.** One notify loop runs at a time. A commit made from inside a listener does not notify on its own. The running loop stops the pass that the new snapshot superseded and starts a pass with the latest one, so no listener runs re-entrantly and every listener's last snapshot is the current one. A pass skips a listener that was unsubscribed while it ran. `destroy()` drops every listener at once, which ends the pass in progress, and later calls each one once more with the snapshot that has its open files canceled, if that snapshot changed. After that, nothing hears from the uploader. `upload()` waits on the `SubscriptionRef`'s `changes` stream, not on listeners, so a change that only touches internal state, such as an add's token, keeps the snapshot object and still wakes it. A listener that throws does not stop the others. Its error is rethrown in a microtask, the way a DOM event listener's error surfaces.
- **Concurrency.** While fewer than `concurrency` files are `uploading`, the first planned `queued` file in list order whose backoff has ended starts. The rule lives in the state, not in a `Semaphore`, because Effect's semaphore lets a new taker overtake a waiter. The model test can then predict the exact order. A dispatcher fiber takes each started file from an unbounded `Queue` and forks its request, which also lets `commit` start a request whose settling commits again. The request first checks that its file is still `uploading` with the same plan, so a file canceled before dispatch sends nothing.
- **Admission.** `add` runs `onBeforeAdd`, checks the restrictions and lists the files synchronously, before it returns. Adds therefore land in call order, also when a listener calls `add`, and an `upload()` or `reset()` called after an `add` sees its files. Previews, transforms and `autoUpload` follow in a fiber. `upload()` waits until no file is `preparing`, then queues every `idle` file.
- **Batches.** A batch owns the files its own `queue` transition moved, so an `upload()` and an `autoUpload` that reach the same `idle` file prepare it once, and a batch that moved nothing, such as `retry()` with nothing failed, calls no hook and sends nothing. A batch races its own files. When `cancel`, `remove` or `reset` leaves none of them `queued` or `idle`, the batch fiber is interrupted, which aborts the `onBeforeUpload` signal or `prepare`, and `upload()` settles from the current files.
- **Transforms.** `add` runs its files' transforms one at a time in list order. Before each one it reads the file's current status and skips a file that is no longer `preparing`, so a file canceled or removed while an earlier transform runs never starts its own, and `autoUpload` still queues the rest.
- **Fibers.** Each file's transform or request runs in a `FiberMap` keyed by file id. `cancel`, `remove`, `reset` and a `maxFiles: 1` replacement interrupt that one fiber, and the interruption aborts the XHR or the fetch body. Batches, the dispatcher, commands and progress timers run in a `FiberSet`. Both live in one `Scope`, which `destroy()` closes. `destroy()` makes later commands no-ops, interrupts the commands in flight, cancels every open file, tells the listeners once, and only then closes the scope. Every pending or later `upload()` resolves with that final state, the same result shape `cancel()` gives, so a `finally` or a global spinner that awaited it always settles. Code that runs after an unmount reads canceled files and does nothing, and a state update on an unmounted component is a no-op in every framework puppy binds.
- **Retry.** A file's retry is state, not a sleeping fiber. Each record counts the attempts its plan started and carries `due`, the earliest time it may start again. A retryable failure with attempts left puts the file back in `queued` with its plan and `due` set one, two, four seconds and so on ahead. The concurrency rule skips a file that still carries a `due`, so the backoff holds no upload slot. The store sleeps until that `due` and then clears it on that one file, if the file is still `queued` with the same `due`, which runs the rule again. A wake never releases another file, because the wall clock can step back between two failures and leave a later failure with an earlier `due`. A wake only makes its file eligible again. When a slot is free as each wake fires, files whose backoffs end together start in the order they failed. When every slot is busy, the eligible files wait and start in list order as slots free. Network, timeout, 408, 429 and 5xx failures are retryable. Other 4xx answers are not. The request that starts a batch, `prepare`, runs under `Effect.retry` with the same exponential schedule, so a 503 from an `s3Handler` route's start is sent again and a refusal is not. `retry.attempts` counts every attempt, the first included. `httpUpload` makes one attempt by default, because a repeated `POST` can create a second record on a backend that ignores the idempotency key. `s3Upload` makes three, because a repeated request to S3 overwrites the object at its key. A retry sends the whole file again, so a backend behind `httpUpload` with retries on should make a repeated request safe, for example with the idempotency key `httpUpload` passes to `headers` and `fields`.
- **Time.** Backoff sleeps, progress timers and the start times used for `bytesPerSecond` all go through `Clock`. The store captures its context when it is built, and the plain methods run commands with `Effect.runForkWith`. A test that builds the store inside `it.effect` therefore drives every timer with `TestClock`.

## Progress

The transport reports bytes per file. Those land in a map that is not part of the snapshot. A file's reported bytes never go backwards within one attempt. An automatic retry puts the file back in `queued` for its backoff, so its progress starts over from zero when the next attempt starts. While a request runs, it commits the map every 100 ms, like uppy's throttled total progress. A tick with no new bytes changes nothing and notifies nobody. Status changes commit immediately. An upload that finishes inside its first 100 ms shows no intermediate progress, only its completion.

## One-shot and uploader share one path

`handle.upload(files, options)` builds the same store in a scope with `autoUpload: false`, `concurrency: 3` and the handle's default attempts. It runs `add` and `upload`, and closes the scope. An abort of its signal cancels every file that has not settled, which interrupts its request, and `upload` resolves with those files in `canceled`. A file whose answer arrived before the abort stays in `completed`, so the caller can record it. A file whose answer had not arrived is in `canceled`, even when the backend stored it. The rejection messages and the error mapping therefore exist once. `onProgress` fires whenever the aggregate bytes change, so it inherits the 100 ms tick.

## Rules worth knowing

- `uploader.upload()` resolves `{ completed, failed, canceled, rejections }`.
- The backoff is exponential from one second, with no jitter, and has no option.
- `maxFiles` counts every file in the list, `canceled` and `failed` ones included, until `remove` or `reset` drops them.
- `retry(id)` re-queues any failed file except a `transform` failure, because the user asked for it. `retry()` re-queues only failures whose error is retryable.
- `onBeforeUpload` that throws cancels the batch like `false`: its files go back to `idle`, `upload()` still resolves, and the thrown value is rethrown in a microtask so the developer sees it. An `input` getter that throws fails the batch's files with a `server` error that names it. Neither `upload()` rejects when files fail or a signal aborts.
