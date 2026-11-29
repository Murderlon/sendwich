# HTTP lane

Run Setup in SKILL.md first. The live harness `packages/sendwich/test/live/server.ts` stands in for the app's backend. Read it for the routes, the flags and the log line formats. `POST /api/plain` answers 201 with `{ id, parts }`. `?status=<n>` makes it answer `n` instead, and `--drop-posts <n>` destroys the socket of the first `n` POSTs. A dropped POST logs only a `fault dropped POST` line, with no `request` line.

```sh
URL=$("$V/start.sh" "$S" harness "ready on" node "$R/packages/sendwich/test/live/server.ts")
"$V/consumer.sh" "$S"
cd "$S/consumer" && F="$S/files"
```

`consumer.sh` packs the tarball, installs it into `$S/consumer`, copies in the `consumer/*.mts.tmpl` lanes, and type-checks every `.mts` there against the installed `.d.ts`. It prints `consumer ready` when it is done. For a lane of your own, write `lane.mts` into `$S/consumer` and rerun `consumer.sh`, which type-checks it with the others.

Doctor: `curl -si -F file=@"$F/a.png" "$URL/api/plain"` answers 201.

## One-shot upload

`upload.mts` calls `httpUpload(...).upload(files)`. The upload sends an `authorization` header, an `idempotency-key` header, and a `label` field. The run prints each progress percent, then `{ completed, failed, rejections, error }`. Its flags are in its `parseArgs` block.

```sh
node upload.mts --url "$URL/api/plain" "$F/a.png"                                    # completed; harness: plain POST label=... auth=yes
node upload.mts --url "$URL/api/plain" --accept image/png --max-size 1000 "$F/big.png" "$F/doc.pdf"  # two rejections, no request
node upload.mts --url "$URL/api/plain?status=403" "$F/a.png"                         # failed, code forbidden
node upload.mts --url "$URL/api/plain" --body raw "$F/a.png"                         # harness: plain PUT raw image/png
node upload.mts --url "$URL/api/plain" --abort-ms 50 "$F/big.pdf"                    # resolved, the file in canceled
```

## Uploader

`uploader.mts` drives `httpUpload(...).uploader(...)`. It prints one timestamped line per file status change and per store `status` change, then the result and its emission count. Each file goes `idle`, `queued`, `uploading`, then `complete`, and the store goes `idle`, `uploading`, then `success`, or `error` when a file failed.

```sh
node uploader.mts --url "$URL/api/plain" --concurrency 1 --max-size 1000 --size-message "Too big" "$F/a.png" "$F/b.png" "$F/big.png"
node uploader.mts --url "$URL/api/plain?status=503" --retry 3 "$F/a.png"       # failed after 3 attempts, server error retryable
node uploader.mts --url "$URL/api/plain" --cancel-ms 50 "$F/big.pdf"            # big.pdf canceled
node uploader.mts --url "$URL/api/plain" --destroy-ms 50 "$F/big.pdf"           # upload() resolves with big.pdf canceled; 1 emission after destroy
```

The `--cancel-ms` and `--destroy-ms` runs prove something only when the 64 MiB `big.pdf` is still uploading as the timer fires, so the transcript shows `big.pdf uploading` before the `cancel` or `destroy` line. When `big.pdf complete` comes first, the upload beat the timer. Run it again with a smaller value.

To prove a network failure is retried, start a second harness and pass `--retry 3`:

```sh
FAULT=$("$V/start.sh" "$S" fault "ready on" node "$R/packages/sendwich/test/live/server.ts" --drop-posts 2)
node uploader.mts --url "$FAULT/api/plain" --retry 3 "$F/a.png"                 # complete; fault.log: 2 dropped, 1 plain POST
```
