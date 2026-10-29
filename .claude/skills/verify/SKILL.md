---
name: verify
description: Drive puppy the way an app developer does. Build the package, start the live server harness, install the packed tarball into a scratch Node consumer, and upload files with puppy/client, or drive the vanilla playground in Chromium with Playwright for puppy/dom and the bindings. Use to prove an upload, server, client or DOM change on the real built artifact, not in unit tests.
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

   Flags: `--storage memory|null|disk`, `--dir <path>` for disk, `--allowed-origin <origin>` (repeatable), `--clock-offset-ms <n>`, `--stall-after-publish`, `--drop-puts <n>` (destroys the socket of the first `n` PUTs, logged as `fault dropped PUT`, so the client sees a network failure), `--presign` (every route uploads straight to a fake create-only bucket the harness serves under `/bucket/`, with CORS for a cross-origin page; the log shows `bucket PUT <key> <status>` per object and `request POST /api/upload?route=<name>&action=complete` per file, and no `request PUT /api/upload` line). Routes: `avatar` (PNG up to 4 MB), `attachments` (PDF up to 300 MB, `image/*` up to 8 MB, 10 files), `collide` (fixed key), `private` (needs a `session` cookie, else `forbidden`), `profile` (WebP up to 4 MB, one file), `gallery` (`image/*` up to 25 MB, 50 files).

   The harness also serves `/api/plain`, a plain multipart receiver for `httpUpload` with no puppy router behind it. It answers 201 with `{ id, parts }` and logs one `plain <method> <part>=<value> ... idempotency=<key> auth=<yes|no>` line per request. File parts log as `<name> <type> <size>`, and a raw body logs as `raw <content-type> <bytes>`. `?status=<n>` makes it answer `n` with `{ message }` instead.

4. Build the consumer: `.claude/skills/verify/consumer.sh "$S"`. It packs the tarball, runs `npm install` of it into `$S/consumer`, writes `router.mts`, `upload.mts` and `uploader.mts` there from the `consumer/*.mts.tmpl` templates (templates, so the repo lint never type-checks a file outside a package), and type-checks the three files against the installed `.d.ts` with the repo's `tsc`. Ready on `consumer ready in <dir>`. A type error stops the script before that line.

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
- `router.mts` mirrors the harness routes so the result type matches the server. It also declares a custom error shape through `declare module "puppy/server" { interface Register { errorData: ... } }` with a matching `formatError`, and `upload.mts` prints `error.data code=<code> field=<field> message=<message>` from that type. The harness has no `formatError`, so its `data` is only `{ message }`. To see the custom shape on the wire, serve the consumer's own router, which needs no harness:

  ```sh
  node router.mts --port 0 > "$S/router.log" 2>&1 &
  echo $! > "$S/router.pid"
  timeout 10 sh -c 'until grep -q "ready on" "$1/router.log"; do sleep 0.1; done' sh "$S"
  CONSUMER=$(grep -o "http://[0-9.:]*" "$S/router.log")
  node upload.mts --url "$CONSUMER/api/upload" --route private a.png   # error.data code=forbidden field=session message=Sign in to upload
  ```

  It reads the `session` cookie into the context, like the harness. Stop it with `kill "$(cat "$S/router.pid")"`.

- A typed lane writes its own `.mts` beside it and checks it with the repo's compiler:

  ```sh
  R=$(git rev-parse --show-toplevel)
  "$R/node_modules/.bin/tsc" --noEmit --strict --module nodenext --target es2023 --lib es2023 \
    --types node --typeRoots "$R/node_modules/@types" --allowImportingTsExtensions --skipLibCheck lane.mts
  ```

- Inspect the client bundle with `grep -rn createPuppy packages/puppy/dist/client` (expect no hits).

`uploader.mts` drives the stateful uploader: `upload.<route>.uploader({ concurrency })`, `add(files)`, `subscribe`, then `await upload()`. It prints one line per file status change and per `status` change, each with milliseconds since start, then the result JSON with the snapshot emission count.

```sh
node uploader.mts --url "$URL/api/upload" --route attachments a.png b.png c.png   # each line ends in complete, status complete
node uploader.mts --url "$URL/api/upload" --route attachments --concurrency 3 *.png
node uploader.mts --url "$URL/api/upload" --route attachments --cancel-ms 50 big.pdf  # cancels the first uploading file
node uploader.mts --url "$URL/api/upload" --route attachments --destroy-ms 50 big.pdf # prints emissions after destroy
node uploader.mts --url "$URL/api/upload" --route avatar --size-message "Too big" big.png
```

Every PUT logs `puts in flight <n>` in `harness.log` as it reaches the router, so the highest `n` bounds the PUTs in flight.

## Browser harness

`puppy/dom` and the framework bindings run in a page. Drive them through `examples/playground-vanilla`, a Vite app that imports the built `packages/puppy/dist`, against the live server harness.

1. Build and start the harness as in Launch, so `$S` and `$URL` are set.
2. Start the playground. Vite proxies `/api` to the harness and keeps the page's `Host`, so the upload is same-origin and needs no `--allowed-origin`:

   ```sh
   PUPPY_SERVER="$URL" pnpm --filter playground-vanilla exec vite --port 0 --host 127.0.0.1 > "$S/vite.log" 2>&1 &
   echo $! > "$S/vite.pid"
   timeout 20 sh -c 'until grep -q "Local:" "$1/vite.log"; do sleep 0.2; done' sh "$S"
   PG=$(sed 's/\x1b\[[0-9;]*m//g' "$S/vite.log" | grep -o "http://127.0.0.1:[0-9]*/")
   ```

3. Build the driver: `.claude/skills/verify/browser.sh "$S"`. It installs the catalog's `playwright` into `$S/browser`, runs `playwright install chromium`, and copies `browser/drive.mts.tmpl` to `$S/browser/drive.mts`. Ready on `driver ready in <dir>`.

The Standalone section `#standalone-drop` (list `#standalone-files`) is an `httpUpload` uploader posting multipart to `/api/plain` with `accept: ["image/*", ".heic"]` and a `label` field. Its completed items show `complete` followed by the receiver's JSON. The page has an Attachments section (a click-root dropzone `#attachments-drop` wrapping a `required` file input inside a form with a Save button, `paste: true` on the dropzone, so paste on the document, list `#attachments-files`) and an Avatar section on the PNG-only route (a `noClick` root `#avatar-drop` with its own `browse` button, list `#avatar-files`). Both upload on add. Each list item carries `data-state` and shows the name, the `relativePath`, the status, and Retry for a failed file. Rejections and batch errors render as `role="alert"`. The Profile photo section `#profile-drop` (list `#profile-files`) resizes any image to a 512 px WebP with `resizeImage` and shows a `preview: true` object URL. The Gallery section `#gallery-drop` (list `#gallery-files`) shows `preview: { size: 320 }` thumbnails. Each item with a preview renders an `img.preview`, and every item shows its current type and byte size in a `small`. The Detach bindings button `#detach` calls every cleanup.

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
- Drop a folder with the real CDP drag first: `drop <dir>/` passes the directory to `Input.dispatchDragEvent`, and Chromium 156 reads its entries (P12 lane 4, `evidence/p12/worker-1/dom-folder.txt`). Older Chromium builds handed CDP directory drags `FileSystemEntry` objects whose `file()` and `readEntries()` failed with `EncodingError`. Only if the list stays empty, use `folder`, which reads the files on disk and dispatches a drop whose entries wrap their real bytes, and say in the evidence that the drop was synthesized.
- The browser's `required` bubble is browser chrome, not page content, so it does not appear in screenshots. `submit` prints `valueMissing`, `validationMessage` and whether the input took focus instead.
- For a network failure, start a second harness with `--drop-puts 3` and point a second playground at it. Through the Vite proxy a dropped socket reaches the page as a 502, which the uploader retries and then shows as failed with Retry. Playwright's `setOffline` (`--offline-ms`) does not cut a PUT that is already in flight to loopback.

Stop the playground with the harness: `kill "$(cat "$S/vite.pid")"`.

### Svelte playground

`examples/playground-svelte` is a SvelteKit app with adapter-node that mounts puppy's `router.fetch` itself, so it needs no harness. It builds against the built `dist`, so run `pnpm build` first. Its origin is fixed at build time (`PLAYGROUND_ORIGIN`, default `http://127.0.0.1:4173`), so serve it on that address:

```sh
pnpm --filter playground-svelte build:app
cd examples/playground-svelte
BODY_SIZE_LIMIT=Infinity PORT=4173 HOST=127.0.0.1 node build &   # drop BODY_SIZE_LIMIT for adapter-node's 512K default
```

`/` renders the 07-svelte.md example: a click-root `.drop` with paste on the document, `preview: true` and `resizeImage({ maxWidth: 2048 })`, a list whose items carry `data-state` and a `.status` line (`<status>: <code> (<hint>), <message>` when failed), Cancel, Retry, Remove, and Upload. The "Show the uploader" checkbox unmounts it. `/two` renders two uploaders. For SSR hydration warnings use `pnpm exec vite dev --port 5174 --host 127.0.0.1`; production builds never print them.

### Vue playground (Nuxt)

`examples/playground-vue` is a Nuxt app with its own server: `server/api/upload.ts` mounts a puppy router (memory storage) with `router.fetch`, so it needs no harness. It imports the built `dist`, so run `pnpm build` first. Start it and wait for `Ready`:

```sh
pnpm --filter playground-vue exec nuxt dev --port 3414 --host 127.0.0.1 > "$S/nuxt.log" 2>&1 &
echo $! > "$S/nuxt.pid"
timeout 60 sh -c 'until grep -q "Ready in" "$1/nuxt.log"; do sleep 0.5; done' sh "$S"
```

- The page is server-rendered. Pass `--ready "[data-hydrated=true]"` to `drive.mts` so it acts only after hydration. A drop before hydration lands on inert server HTML.
- Attachments (`#attachments-drop`, list `#attachments-files`) is the 06-vue.md example: a `noClick` root with its own `browse` button, paste on the document, captions, Cancel, Retry, and an Upload button (no auto upload). The Ticket field changes the `input` read at upload time. "Unmount attachments" toggles the component. Avatar (`#avatar-drop`, list `#avatar-files`) is a click root on an `image/*` route with auto upload that resizes to a 512 px WebP and shows the `preview: true` image inside the root.
- A file whose name contains `flaky` fails its first three PUTs with a 500, one more than the default retry budget, so it ends `failed` with Retry, and Retry completes it.
- `puppy uploaded attachments <name> ticket=<id> caption=<caption>` lines in `nuxt.log` are the server's record.

Stop it with `kill "$(cat "$S/nuxt.pid")"`.

### React playground

`examples/playground-react` is a Next App Router app with its own router: `app/api/upload` mounts `puppy/next`, `app/files` serves stored avatars, and `app/actions.ts` holds the `saveProfile` and `saveAttachments` server actions. It needs no live harness. Next resolves `puppy` and `@puppy/react` to `dist`, so build both first.

```sh
pnpm --filter puppy build && pnpm --filter @puppy/react build
pnpm --filter playground-react dev > "$S/next.log" 2>&1 &   # http://localhost:3001, uploads land in examples/playground-react/.puppy-uploads
```

The avatar root is `.avatar-drop` (click root, `required` input, paste on the document) inside a form whose Save button runs `saveProfile`, and `#saved-avatar` shows the saved image. The attachments form lists files as `li[data-state]` with a caption input, Retry and Remove, and its submit uploads then calls `saveAttachments`, which `#saved-attachments` lists. `Unmount attachments` toggles the form for unmount lanes. `next.log` prints `onUploaded attachments ... caption=...`, `saveProfile key=...` and `saveAttachments ticket=... refs=<n>`. To fail one file on every attempt, abort its PUTs with `page.route("**/api/upload**", ...)`, keyed on the PUT's token header, because the uploader retries a single network failure. Stop the server with `pkill -f "next dev --port 3001"` from a shell whose own command line does not contain that string.

## Evidence

Save each lane's terminal transcript, the command line, and the matching slice of `harness.log` to the evidence dir. The harness log is the side-effect record: `request` and `response` lines per call, `storage put <key>` per object, `hook onUploaded` per completed file. A claim such as "no request was sent" or "no object was published" is proved by the absence of those lines, so quote the full log for the run.

## Cleanup

```sh
kill "$(cat "$S/harness.pid")"
rm -rf "$S"
```

Kill only the PID you started. Copy evidence out of `$S` before removing it.
