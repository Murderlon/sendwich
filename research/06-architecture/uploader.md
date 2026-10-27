# Architecture: the stateful uploader (P11)

`upload.<route>.uploader(options)` returns a framework-free store. Bindings render its snapshot. The one-shot `upload()` runs the same store inside one scope. The owner's own sketch replaces the architect panel the plan names.

## Shape

The snapshot is the `UploaderSnapshot` of `research/03-api/00-overview.md` plus the route config: `{ config, files, rejections, error, status, progress, refs }`. `config` is `null` until the config loads, so a binding such as P12's file input reads `accept` from the store instead of fetching it again. `getSnapshot()` returns one object until the next change, so React's `useSyncExternalStore` can read it directly. The store keeps one record per file: the public `UploadFile` view, the `File` to send (the transformed one once a transform ran), the grant from authorize, and the time its upload started. `status`, `refs` and the aggregate `progress` are derived from the records on every change. They are never stored on their own.

| From | Event | To |
| --- | --- | --- |
| (new) | `add`, check passes, no transform | `idle`, or `queued` with `autoUpload` |
| (new) | `add` with a transform | `preparing` |
| `preparing` | transform done, type and size pass | `idle`, or `queued` with `autoUpload` |
| `preparing` | transform done, check fails | leaves `files`, becomes a `Rejection` |
| `preparing` | transform throws | `failed` with code `transform` |
| `idle` | `upload()` | `queued` |
| `queued` | `onBeforeUpload` returns `false` or throws, or authorize fails | `idle`, and authorize sets `error` |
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
- `upload()` waits for adds still loading the config and for transforms to finish, then queues every `idle` file as one batch: `onBeforeUpload`, one authorize POST, then the PUTs. It resolves `{ completed, failed, rejections, error }` once nothing is busy, with every complete and failed file in the list.
- `retry(id)` queues one failed file as a new batch, so it gets a fresh grant. `retry()` does this for every failure whose error is retryable.

## Effect mapping

- **State.** A `SubscriptionRef` holds the records and the loaded config. `commit(transition)` applies a pure transition and runs the concurrency rule, then interrupts the jobs of files that left `preparing` or `uploading`, offers the files that start to the dispatcher queue, and notifies. A job belongs to its status the way an XState `invoke` belongs to its state: leaving the status stops it, whichever transition caused that. `commit` is uninterruptible and synchronous, so a listener that calls a command cannot see a half-applied change, and a fiber woken by the new state cannot interrupt a commit between writing the state and starting its jobs.
- **Notification.** One notify loop runs at a time. A commit made from inside a listener does not notify on its own. The running loop stops the pass that the new snapshot superseded and starts a pass with the latest one, so no listener runs re-entrantly and every listener's last snapshot is the current one. A pass skips a listener that was unsubscribed while it ran, and `destroy()` drops every listener, so nothing hears from the uploader after a listener destroys it. `upload()` waits on the `SubscriptionRef`'s `changes` stream, not on listeners, so a change that only touches internal state, such as an add starting to wait for the config, keeps the snapshot object and still wakes it. A listener that throws does not stop the others. Its error is rethrown in a microtask, the way a DOM event listener's error surfaces.
- **Config.** Building the uploader sends nothing. The config fetch starts on the first `subscribe` or `add`, so a server render, which only reads `getSnapshot()`, gets the clean initial snapshot and starts no request or retry timer. A `config` option is parsed when the uploader is built and is on the first snapshot. `reset` keeps the loaded config.
- **Concurrency.** While fewer than `concurrency` files are `uploading`, the first granted `queued` file in list order starts. The rule lives in the state, not in a `Semaphore`, because Effect's semaphore lets a new taker overtake a waiter. The model test can then predict the exact order. A dispatcher fiber takes each started file from an unbounded `Queue` and forks its PUT, which also lets `commit` start a PUT whose settling commits again. The PUT first checks that its file is still `uploading` with the same grant, so a file canceled before dispatch sends nothing.
- **Admission.** Each `add` records a token in the state as it is called and holds a one-permit lock until its files are in the list, so adds land in call order. `upload()` waits until no add holds a token and no file is `preparing`, then queues every `idle` file, so `add(files); upload()` uploads those files even while the config is still loading. `cancel()` and `reset()` drop every token in the same transition, the admission refuses a dropped token, and the commit interrupts that add's fiber, which aborts the config GET it runs or its backoff. A file cleared before it was admitted is therefore never authorized or uploaded, and `upload()` settles without waiting for the config. `cancel(id)` and `remove(id)` name a listed file, and nothing is listed before the config arrives.
- **Batches.** A batch owns the files its own `queue` transition moved, so an `upload()` and an `autoUpload` that reach the same `idle` file send one POST, and a batch that moved nothing, such as `retry()` with nothing failed, calls no hook and sends nothing. A batch races its own files. When `cancel`, `remove` or `reset` leaves none of them `queued` or `idle`, the batch fiber is interrupted, which aborts the `onBeforeUpload` signal or the authorize POST, and `upload()` settles from the current files.
- **Transforms.** `add` runs its files' transforms one at a time in list order. Before each one it reads the file's current status and skips a file that is no longer `preparing`, so a file canceled or removed while an earlier transform runs never starts its own, and `autoUpload` still queues the rest.
- **Fibers.** Each file's prepare or PUT runs in a `FiberMap` keyed by file id, and each add's admission runs there keyed by its token. `cancel`, `remove`, `reset` and a `maxFiles: 1` replacement interrupt that one fiber, and the interruption aborts the XHR or the fetch body. Batches, the config fetch, the dispatcher, commands and progress timers run in a `FiberSet`. Both live in one `Scope`, which `destroy()` closes. `destroy()` also drops the listeners, makes later commands no-ops, and leaves a pending or later `upload()` pending for good, so nothing that awaited it runs after the page that owned it is gone.
- **Retry.** `Effect.retry` with `Schedule.exponential("1 second")`, `times: attempts - 1`, `while: error.retryable`. Network, timeout and 5xx failures are retryable. Every 4xx code carries `retryable: false`, as does a key collision. The authorize POST uses the same schedule. The grant stays valid across PUT retries, because the server's receipts make a repeated PUT with one token safe.
- **Time.** Backoff sleeps, progress timers and the start times used for `bytesPerSecond` all go through `Clock`. The store captures its context when it is built, and the plain methods run commands with `Effect.runForkWith`. A test that builds the store inside `it.effect` therefore drives every timer with `TestClock`.

## Progress

The transport reports bytes per file. Those land in a map that is not part of the snapshot. A file's reported bytes never go backwards within one upload. An automatic retry that resends the body keeps showing the highest count reached so far until the new attempt passes it. While a PUT runs, it commits the map every 100 ms, like uppy's throttled total progress. A tick with no new bytes changes nothing and notifies nobody. Status changes commit immediately. An upload that finishes inside its first 100 ms shows no intermediate progress, only its completion.

## One-shot and uploader share one path

`upload.<route>.upload(files, options)` builds the same store in a scope with `autoUpload: false`, `concurrency: 3` and one attempt. It runs `add` and `upload`, and closes the scope. Abort interrupts the scope, which aborts every request. The `Transport` service, the config cache with its ETag, the rejection messages and the error mapping therefore exist once. `onProgress` fires whenever the aggregate bytes change, so it inherits the 100 ms tick.

## Beyond `research/03-api/`

- `uploader.upload()` also resolves `rejections`, matching the P07 one-shot result.
- The snapshot carries `config: RestrictionConfig | null`.
- `messages` lives on `createClient` as 04 shows, and the one-shot uses it too.
- `retry.backoff` accepts only `"exponential"`. Its base is one second and it has no jitter.
- `preview` and `sourceAccept` are left for P16 and P12, which consume them. `preview` stays `null`.
- `maxFiles` counts every file in the list, `canceled` and `failed` ones included, until `remove` or `reset` drops them.
- `retry(id)` re-queues any failed file except a `transform` failure, because the user asked for it. `retry()` re-queues only failures whose error is retryable.
- `onBeforeUpload` that throws cancels the batch like `false`: its files go back to `idle`, `upload()` still resolves, and the thrown value is rethrown in a microtask so the developer sees it. `upload()` rejects only on `AbortError`, as 03-api documents.
