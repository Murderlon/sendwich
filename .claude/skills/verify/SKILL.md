---
name: verify
description: Drive puppy the way an app developer does. Build the package, install the packed tarball into a scratch Node consumer, and upload with httpUpload against the live receiver, or with s3Upload against MinIO, signing in the browser or through an s3Handler route. Drive the vanilla playground in Chromium with Playwright for puppy/dom and the bindings. Use to prove an upload, client or DOM change on the real built artifact, not in unit tests.
---

# Verify puppy end to end

puppy is a library. Its user is an app developer who installs the tarball, declares `httpUpload({ url, ... })`, and calls its `upload(files)` or drives its `uploader()`. The app's own backend receives the files. Drive that path against the live harness, which stands in for that backend. Work from the repo root of the checkout under test.

## Launch

1. Build once per head: `pnpm install --frozen-lockfile && pnpm build`. The tarball and the playgrounds read `packages/puppy/dist`, so rebuild after every source change.
2. Pick a scratch dir outside the repo, such as `S=/tmp/verify-<slug>`, and an evidence dir that survives cleanup.
3. Create the scratch dir, start the harness, and wait up to 10 seconds for its ready line. On a timeout the snippet prints the log tail and fails:

   ```sh
   mkdir -p "$S"
   node packages/puppy/test/live/server.ts --port 0 > "$S/harness.log" 2>&1 &
   echo $! > "$S/harness.pid"
   timeout 10 sh -c 'until grep -q "ready on" "$1/harness.log"; do sleep 0.1; done' sh "$S" \
     || { tail -n 20 "$S/harness.log"; false; }
   URL=$(grep -o "http://[0-9.:]*" "$S/harness.log")
   ```

   The harness serves one route, `POST /api/plain` (any method but GET and HEAD), a plain receiver with no puppy code behind it. It answers 201 with `{ id, parts }` and logs one `plain <method> <part>=<value> ... idempotency=<key> auth=<yes|no>` line per request. File parts log as `<name> <type> <size>`, and a raw body logs as `raw <content-type> <bytes>`. `?status=<n>` makes it answer `n` with `{ message }` instead. Every request also logs `request <method> <path> origin=<origin>` and `response <method> <path> <status>`.

   Flags: `--port <n>`, and `--drop-posts <n>`, which destroys the socket of the first `n` POSTs, logged as `fault dropped POST`, so the client sees a network failure.

4. Build the consumer: `.claude/skills/verify/consumer.sh "$S"`. It packs the tarball, installs it with pnpm into `$S/consumer`, copies every `consumer/*.mts.tmpl` template there, and type-checks all the `.mts` files against the installed `.d.ts` with the repo's `tsc`. Ready on `consumer ready in <dir>`. A type error stops the script before that line.

## Doctor

- `tail -n 3 "$S/harness.log"` shows the ready line and no stack trace.
- `curl -si -F file=@README.md "$URL/api/plain"` answers 201 with `{ id, parts }`.
- `(cd "$S/consumer" && node -e "import('puppy/client')")` exits 0. A failure here means the tarball is stale: rebuild and rerun `consumer.sh`.

## Drive

`upload.mts` is the app code for a one-shot upload: `httpUpload({ url, headers, fields })` and one `upload(files, { onProgress, signal })`. The headers option sends `authorization` and the file's `idempotency-key`, and the fields option sends a `label` part. It prints each progress percent, then the result JSON `{ completed, failed, rejections, error }`.

```sh
cd "$S/consumer"
node upload.mts --url "$URL/api/plain" /usr/share/pixmaps/archlinux-logo.png
node upload.mts --url "$URL/api/plain" --accept image/png --max-size 1000 a.png notes.pdf   # rejections: type and size
node upload.mts --url "$URL/api/plain?status=403" a.png                                  # failed: forbidden
node upload.mts --url "$URL/api/plain" --body raw a.png                                  # harness logs raw image/png <bytes>
node upload.mts --url "$URL/api/plain" --abort-ms 50 big.pdf                             # upload() rejects with AbortError
```

- The MIME type comes from the extension (`.png`, `.jpg`, `.pdf`, `.txt`).
- `--accept` repeats, `--max-files` and `--max-size` take numbers, and `--timeout <ms>` sets the stall timeout.
- A typed lane writes its own `.mts` beside it and checks it with the repo's compiler:

  ```sh
  R=$(git rev-parse --show-toplevel)
  "$R/node_modules/.bin/tsc" --noEmit --strict --module nodenext --target es2023 --lib es2023 \
    --types node --typeRoots "$R/node_modules/@types" --allowImportingTsExtensions --skipLibCheck lane.mts
  ```

`uploader.mts` drives the stateful uploader: `httpUpload({ url, maxFiles, maxSize, messages }).uploader({ concurrency, retry })`, `add(files)`, `subscribe`, then `await upload()`. It prints one line per file status change and per `status` change, each with milliseconds since start, then the result JSON with the snapshot emission count.

```sh
node uploader.mts --url "$URL/api/plain" a.png b.png c.png                    # each line ends in complete, status complete
node uploader.mts --url "$URL/api/plain" --concurrency 3 *.png
node uploader.mts --url "$URL/api/plain" --cancel-ms 50 big.pdf               # cancels the first uploading file
node uploader.mts --url "$URL/api/plain" --destroy-ms 50 big.pdf              # prints emissions after destroy
node uploader.mts --url "$URL/api/plain" --max-size 1000 --size-message "Too big" big.png
node uploader.mts --url "$URL/api/plain?status=503" --retry 3 a.png           # attempts 3, retryable server error
```

For a network failure, start a second harness with `--drop-posts 2` and pass `--retry 3`: the harness log shows two `fault dropped POST` lines and one `plain POST` line.

## Upload to MinIO

`s3.mts` is app code that imports `s3Upload` and `signWithCredentials` from the packed tarball. It calls `upload(files, { onProgress })` once and prints progress percents, then `{ completed, failed, rejections, error }`. This lane needs no HTTP receiver.

From the repo root, build and prepare a consumer, then start a MinIO project owned by this shell:

```sh
pnpm build
S=$(mktemp -d /tmp/puppy-s3-verify.XXXXXX)
.claude/skills/verify/consumer.sh "$S"
MINIO_PROJECT="puppy-verify-$$"
MINIO_COMPOSE="$PWD/packages/puppy/test/s3/compose.minio.yaml"
docker compose -p "$MINIO_PROJECT" -f "$MINIO_COMPOSE" up -d --wait
docker compose -p "$MINIO_PROJECT" -f "$MINIO_COMPOSE" exec -T minio mc mb --ignore-existing local/puppy
printf 'hello puppy\n' > "$S/single.bin"
dd if=/dev/urandom of="$S/multipart.bin" bs=1048576 count=11 status=none
```

If port 9002 is occupied, wait for its owner to finish and retry `up`. Never stop another checkout's container. The compose environment allows cross-origin requests with `MINIO_API_CORS_ALLOW_ORIGIN=*`, and MinIO exposes `ETag` by default. An S3 bucket needs the README's `ExposeHeaders: ["ETag"]` rule for browser multipart uploads. Node consumers do not enforce CORS. Verify that separately with `PUPPY_MINIO=1 pnpm --filter puppy test`, which starts and stops its own MinIO project.

Run both upload modes:

```sh
node "$S/consumer/s3.mts" --endpoint http://localhost:9002/puppy \
  --access-key-id puppyminio --secret-access-key puppyminiosecret "$S/single.bin"
node "$S/consumer/s3.mts" --endpoint http://localhost:9002/puppy \
  --access-key-id puppyminio --secret-access-key puppyminiosecret --multipart "$S/multipart.bin"
```

`--region` defaults to `us-east-1`. Each run must print `progress 100%` and one completed file with `result.key` equal to `verify/<filename>` and `result.location` equal to `http://localhost:9002/puppy/verify/<filename>`. Success also requires `failed: []`, `rejections: []`, `error: null`, and exit code 0. Save both transcripts. The lane exits nonzero for an unsuccessful batch.

`s3-handler.mts` is app code that builds an `s3Handler` route from `puppy/server` in the same process and points `s3Upload({ endpoint })` at it. A stub on `fetch` hands the route's URL to the handler and every other request to the platform, so the bytes still go to MinIO. It prints `authorize <name> <type>` once per batch, `route <type> [<operation>]` per route call, progress, the result JSON, and `stored <key> <status> <content-type>` read back from each `location`.

```sh
printf 'hello s3Handler\n' > "$S/single.txt"
node "$S/consumer/s3-handler.mts" --endpoint http://localhost:9002/puppy \
  --access-key-id puppyminio --secret-access-key puppyminiosecret "$S/single.txt"
node "$S/consumer/s3-handler.mts" --endpoint http://localhost:9002/puppy \
  --access-key-id puppyminio --secret-access-key puppyminiosecret --multipart "$S/multipart.bin"
node "$S/consumer/s3-handler.mts" --endpoint http://localhost:9002/puppy \
  --access-key-id puppyminio --secret-access-key puppyminiosecret --deny "$S/single.txt"
```

A single file shows `route start`, then `route sign putObject`. A multipart file shows one start, `createMultipartUpload`, one `uploadPart` per 5 MiB part and `completeMultipartUpload`, with no second start. Each completes under `verify-handler/<filename>`, and `stored` reads back `200` with the type the grant signed. `--deny` prints only `route start` and an `error` of `forbidden` with `Sign in to upload.`. Reading `location` back needs a public-read bucket, such as the examples bucket below. Against the test bucket it reads `403`.

Stop only this shell's MinIO project, then copy evidence out of `$S` before removing it:

```sh
docker compose -p "$MINIO_PROJECT" -f "$MINIO_COMPOSE" down --volumes --remove-orphans
rm -rf "$S"
```

## Browser harness

`puppy/dom` and the framework bindings run in a page. Drive them through `examples/playground-vanilla`, a Vite app that imports the built `packages/puppy/dist`, against the live harness.

1. Build and start the harness as in Launch, so `$S` and `$URL` are set.
2. Start the playground. Vite proxies `/api` to the harness and keeps the page's `Host`, so the upload is same-origin:

   ```sh
   PUPPY_SERVER="$URL" pnpm --filter playground-vanilla exec vite --port 0 --host 127.0.0.1 > "$S/vite.log" 2>&1 &
   echo $! > "$S/vite.pid"
   timeout 20 sh -c 'until grep -q "Local:" "$1/vite.log"; do sleep 0.2; done' sh "$S"
   PG=$(sed 's/\x1b\[[0-9;]*m//g' "$S/vite.log" | grep -o "http://127.0.0.1:[0-9]*/")
   ```

3. Build the driver: `.claude/skills/verify/browser.sh "$S"`. It installs the catalog's `playwright` into `$S/browser`, runs `playwright install chromium`, and copies `browser/drive.mts.tmpl` to `$S/browser/drive.mts`. Ready on `driver ready in <dir>`.

Every section is an `httpUpload` uploader posting multipart to `/api/plain` with a `label` field, and each uploads on add. Attachments is a click-root dropzone `#attachments-drop` wrapping a `required` file input inside a form with a Save button, with `paste: true` on the dropzone so paste goes to the document, list `#attachments-files`, PDF and `image/*`, 10 files. Avatar is a PNG-only `noClick` root `#avatar-drop` with its own `browse` button, list `#avatar-files`, one file. Profile photo `#profile-drop` (list `#profile-files`) resizes any image to a 512 px WebP with `resizeImage` and shows a `preview: true` object URL. Gallery `#gallery-drop` (list `#gallery-files`) shows `preview: { size: 320 }` thumbnails. Each list item carries `data-state` and shows the name, the `relativePath`, the status (a completed item shows `complete` followed by the receiver's JSON), its current type and byte size in a `small`, and Retry for a failed file. Each item with a preview renders an `img.preview`. Rejections and batch errors render as `role="alert"`. The Detach bindings button `#detach` calls every cleanup.

```sh
cd "$S/browser"
node drive.mts --url "$PG" --out "$OUT" drop a.png b.png c.png        # real CDP drag onto --target, prints data-state while dragging, then the list until it settles
node drive.mts --url "$PG" --out "$OUT" pick a.png                    # Tab to the dropzone, Enter, answers the file chooser
node drive.mts --url "$PG" --out "$OUT" drop trip/                    # real CDP drag of a directory, each item shows its relativePath
node drive.mts --url "$PG" --out "$OUT" folder trip/                  # fallback: synthesized folder drop around the real bytes
node drive.mts --url "$PG" --out "$OUT" paste c.png                   # writes the image to the clipboard, presses Control+V
node drive.mts --url "$PG" --out "$OUT" submit                        # clicks Save, prints the file input's validity and validationMessage
node drive.mts --url "$PG" --out "$OUT" a11y                          # prints the accessibility tree
node drive.mts --url "$PG" --out "$OUT" --target "#avatar-drop" --list "#avatar-files" --timeout-ms 2000 drop doc.pdf
node drive.mts --url "$PG" --out "$OUT" --click "#detach" --timeout-ms 1500 drop a.png
```

- Every run writes `<action>.png` (full page), `dragging.png` for drops, and a `.webm` video of the run into `--out`. Convert a video with `ffmpeg -i run.webm run.mp4`.
- The transcript lines carry milliseconds since start. A `list` line prints every item as `<data-state> <name> <relativePath> <status>`, then each alert.
- Drop a folder with the real CDP drag first: `drop <dir>/` passes the directory to `Input.dispatchDragEvent`, and Chromium 156 reads its entries. Older Chromium builds handed CDP directory drags `FileSystemEntry` objects whose `file()` and `readEntries()` failed with `EncodingError`. Only if the list stays empty, use `folder`, which reads the files on disk and dispatches a drop whose entries wrap their real bytes, and say in the evidence that the drop was synthesized.
- The browser's `required` bubble is browser chrome, not page content, so it does not appear in screenshots. `submit` prints `valueMissing`, `validationMessage` and whether the input took focus instead.
- For a network failure, start a second harness with `--drop-posts 1` and point a second playground at it. Through the Vite proxy a dropped socket reaches the page as a 502, which the playground's uploaders do not retry (one attempt by default), so the item shows failed with Retry. Playwright's `setOffline` (`--offline-ms`) does not cut a request that is already in flight to loopback.

Stop the playground with the harness: `kill "$(cat "$S/vite.pid")"`.

### Playground avatars on S3

In the Next, SvelteKit and Nuxt playgrounds, the avatar uploads to S3 through an `s3Handler` route at `/api/uploads/avatar`, while attachments still post to `/api/upload`. Start the examples bucket before driving an avatar. It serves a public-read `playground` bucket on port 9010, so `#saved-avatar` links to the stored object:

```sh
docker compose -p puppy-playground -f examples/compose.minio.yaml up -d
```

A finished avatar shows `#saved-avatar` with `Stored in S3 at <key>`, linking to `http://localhost:9010/playground/avatars/demo-user/<uuid>`. Fetching that link answers `200` with `image/webp`. Send the cookie `signed-out=1` to make each avatar route deny with `Sign in to upload an avatar.`. Stop the bucket with `docker compose -p puppy-playground -f examples/compose.minio.yaml down --volumes`.

### Svelte playground

`examples/playground-svelte` is a SvelteKit app with adapter-node whose `src/routes/api/upload/+server.ts` reads the multipart body and answers `{ caption, id, name, size, ticketId }` without storing the file, so it needs no harness. It builds against the built `dist`, so run `pnpm build` first. Its origin is fixed at build time (`PLAYGROUND_ORIGIN`, default `http://127.0.0.1:4173`), so serve it on that address:

```sh
pnpm --filter playground-svelte build:app
cd examples/playground-svelte
BODY_SIZE_LIMIT=Infinity PORT=4173 HOST=127.0.0.1 node build &   # drop BODY_SIZE_LIMIT for adapter-node's 512K default
```

`/` renders the S3 avatar, a click root `#avatar-drop` with auto upload and a 512 px WebP resize, then the attachments: a click-root `.drop` with paste on the document, `preview: true` and `resizeImage({ maxWidth: 2048 })`, a list whose items carry `data-state` and a `.status` line (`<status>: <code>, <message>` when failed, `complete: <result JSON>` when done), Cancel, Retry, Remove, and Upload. The "Show the uploader" checkbox unmounts it. `/two` renders two uploaders. For SSR hydration warnings use `pnpm exec vite dev --port 5174 --host 127.0.0.1`; production builds never print them.

### Vue playground (Nuxt)

`examples/playground-vue` is a Nuxt app whose `server/api/upload.ts` reads the multipart body, logs `received <name> ticket=<id> caption=<caption>`, and answers `{ id, name, size }`, so it needs no harness. It imports the built `dist`, so run `pnpm build` first. Start it and wait for `Ready`:

```sh
pnpm --filter playground-vue exec nuxt dev --port 3414 --host 127.0.0.1 > "$S/nuxt.log" 2>&1 &
echo $! > "$S/nuxt.pid"
timeout 60 sh -c 'until grep -q "Ready in" "$1/nuxt.log"; do sleep 0.5; done' sh "$S"
```

- The page is server-rendered. Pass `--ready "[data-hydrated=true]"` to `drive.mts` so it acts only after hydration. A drop before hydration lands on inert server HTML.
- Attachments (`#attachments-drop`, list `#attachments-files`) is a `noClick` root with its own `browse` button, paste on the document, captions, Cancel, Retry, and an Upload button (no auto upload). The Ticket field changes the `input` read at upload time. "Unmount attachments" toggles the component. Avatar (`#avatar-drop`, list `#avatar-files`) is a click root on the S3 `image/*` handle with auto upload that resizes to a 512 px WebP, shows the `preview: true` image inside the root, and shows `#saved-avatar` once stored.
- To fail a file, answer its POST from Playwright with `page.route("**/api/upload", ...)`.

Stop it with `kill "$(cat "$S/nuxt.pid")"`.

### React playground

`examples/playground-react` is a Next App Router app whose `app/api/upload/route.ts` reads the multipart body, logs `received <name> <type> <size> <field>=<value> ...`, and answers `{ id, name, size }` without storing the file. It needs no live harness. Next resolves `puppy` and `@puppy/react` to `dist`, so build both first.

```sh
pnpm --filter puppy build && pnpm --filter @puppy/react build
pnpm --filter playground-react dev > "$S/next.log" 2>&1 &   # http://localhost:3001
```

The avatar root is `.avatar-drop` (click root, paste on the document) with auto upload, a 512 px WebP resize and a preview, and `#saved-avatar` links to the stored S3 object once it completes. The attachments form lists files as `li[data-state]` with a caption input, Retry and Remove, and its submit uploads the list. `Unmount attachments` toggles the form for unmount lanes. To fail one file, answer its POST from Playwright with `page.route("**/api/upload", ...)`, since the uploader makes one attempt by default. Stop the server with `pkill -f "next dev --port 3001"` from a shell whose own command line does not contain that string.

## Evidence

Save each lane's terminal transcript, the command line, and the matching slice of `harness.log` to the evidence dir. The harness log is the side-effect record: `request` and `response` lines per call and one `plain` line per received body. A claim such as "no request was sent" is proved by the absence of those lines, so quote the full log for the run.

## Cleanup

```sh
kill "$(cat "$S/harness.pid")"
rm -rf "$S"
```

Kill only the PID you started. Copy evidence out of `$S` before removing it.
