---
name: verify
description: Drive puppy the way an app developer does. Build the package, start the live server harness, install the packed tarball into a scratch Node consumer, and upload files with puppy/client. Use to prove an upload, server or client change on the real built artifact, not in unit tests.
---

# Verify puppy end to end

puppy is a library. Its user is an app developer who installs the tarball, serves `router.fetch`, and calls `upload.<route>.upload(files)`. Drive that path. Work from the repo root of the checkout under test.

## Launch

1. Build once per head: `pnpm install --frozen-lockfile && pnpm build`. The harness and the tarball both read `packages/puppy/dist`, so rebuild after every source change.
2. Pick a scratch dir outside the repo, such as `S=/tmp/verify-<slug>`, and an evidence dir that survives cleanup.
3. Create the scratch dir, start the server harness, and wait up to 10 seconds for its ready line. On a timeout the snippet prints the log tail and fails:

   ```sh
   mkdir -p "$S"
   node packages/puppy/test/live/server.ts --storage memory --port 0 > "$S/harness.log" 2>&1 &
   echo $! > "$S/harness.pid"
   timeout 10 sh -c 'until grep -q "ready on" "$1/harness.log"; do sleep 0.1; done' sh "$S" \
     || { tail -n 20 "$S/harness.log"; false; }
   URL=$(grep -o "http://[0-9.:]*" "$S/harness.log")
   ```

   Flags: `--storage memory|null|disk`, `--dir <path>` for disk, `--allowed-origin <origin>` (repeatable), `--clock-offset-ms <n>`, `--stall-after-publish`, `--drop-puts <n>` (destroys the socket of the first `n` PUTs, logged as `fault dropped PUT`, so the client sees a network failure). Routes: `avatar` (PNG up to 4 MB), `attachments` (PDF up to 300 MB, `image/*` up to 8 MB, 10 files), `collide` (fixed key), `private` (needs a `session` cookie, else `forbidden`).

4. Build the consumer: `.claude/skills/verify/consumer.sh "$S"`. It packs the tarball, runs `npm install` of it into `$S/consumer`, and writes `router.mts`, `upload.mts` and `uploader.mts` there from the `consumer/*.mts.tmpl` templates (templates, so the repo lint never type-checks a file outside a package). Ready on `consumer ready in <dir>`.

## Doctor

- `tail -n 3 "$S/harness.log"` shows the ready line and no stack trace.
- `curl -si "$URL/api/upload"` answers 200 with an `etag` and the route config JSON.
- `(cd "$S/consumer" && node -e "import('puppy/client')")` exits 0. A failure here means the tarball is stale: rebuild and rerun `consumer.sh`.

## Drive

`upload.mts` is the app code: `createClient<HarnessRouter>({ url })` and one `upload.<route>.upload(files, { onProgress, signal })`. It prints each progress percent, then the result JSON `{ completed, failed, rejections, error }`.

```sh
cd "$S/consumer"
node upload.mts --url "$URL/api/upload" --route avatar /usr/share/pixmaps/archlinux-logo.png
node upload.mts --url "$URL/api/upload" --route private a.png         # error.code forbidden
node upload.mts --url "$URL/api/upload" --route attachments a.png b.png c.pdf
node upload.mts --url "$URL/api/upload" --route attachments --abort-ms 50 big.pdf
```

- The MIME type comes from the extension (`.png`, `.jpg`, `.pdf`). To send a lying file, copy JPEG bytes to `bad.png`.
- `router.mts` mirrors the harness routes so the result type matches the server. A typed lane writes its own `.mts` beside it and checks it with the repo's compiler:

  ```sh
  R=$(git rev-parse --show-toplevel)
  "$R/node_modules/.bin/tsc" --noEmit --strict --module nodenext --target es2023 --lib es2023 \
    --types node --typeRoots "$R/node_modules/@types" --allowImportingTsExtensions --skipLibCheck lane.mts
  ```

- Inspect the client bundle with `grep -rn createPuppy packages/puppy/dist/client` (expect no hits).

`uploader.mts` drives the stateful uploader: `upload.<route>.uploader({ concurrency })`, `add(files)`, `subscribe`, then `await upload()`. It prints one line per file status change and per `status` change, each with milliseconds since start, then the result JSON with the snapshot emission count.

```sh
node uploader.mts --url "$URL/api/upload" --route attachments a.png b.png c.png   # each line ends in complete, status done
node uploader.mts --url "$URL/api/upload" --route attachments --concurrency 3 *.png
node uploader.mts --url "$URL/api/upload" --route attachments --cancel-ms 50 big.pdf  # cancels the first uploading file
node uploader.mts --url "$URL/api/upload" --route attachments --destroy-ms 50 big.pdf # prints emissions after destroy
node uploader.mts --url "$URL/api/upload" --route avatar --size-message "Too big" big.png
```

Every PUT logs `puts in flight <n>` in `harness.log` as it reaches the router, so the highest `n` bounds the PUTs in flight.

## Evidence

Save each lane's terminal transcript, the command line, and the matching slice of `harness.log` to the evidence dir. The harness log is the side-effect record: `request` and `response` lines per call, `storage put <key>` per object, `hook onUploaded` per completed file. A claim such as "no request was sent" or "no object was published" is proved by the absence of those lines, so quote the full log for the run.

## Cleanup

```sh
kill "$(cat "$S/harness.pid")"
rm -rf "$S"
```

Kill only the PID you started. Copy evidence out of `$S` before removing it.
