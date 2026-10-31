# Framework playgrounds

Run Setup in SKILL.md and `"$V/browser.sh" "$S"`, and read browser.md for `drive.mts`. Each playground resolves `puppy` and its binding to `dist`. Each has its own `api/upload` route, which logs `received ...` and answers without storing the file, so no harness is needed. Read the playground's components for its markup.

Each playground's avatar uploads to S3 through an `s3Handler` route at `/api/uploads/avatar`. That route stores into the private `playground` bucket on port 9010. Start the bucket first:

```sh
"$V/minio.sh" "$S" examples                       # reuses a MinIO already on 9010
cd "$S/browser" && F="$S/files"
```

When an avatar completes, its component posts the file's token once to `POST /api/me/avatar`, which calls `verify` with the signed-in user as owner and answers `{ key, url }`. `#saved-avatar` then reads `Saved as avatars/demo-user/<uuid>` and shows an `img` whose `src` is the presigned URL. `curl -sI <src>` answers 200 with `image/webp`, and the same object without a signature answers 403. A refused save shows its message in a `role="alert"`. The cookie `signed-out=1` makes the route refuse with `Sign in to upload an avatar.`.

## Svelte (SvelteKit, adapter-node)

The build fixes the origin, `http://127.0.0.1:4173` by default, so serve the app there:

```sh
pnpm --filter playground-svelte build:app
PG=$(BODY_SIZE_LIMIT=Infinity PORT=4173 HOST=127.0.0.1 "$V/start.sh" "$S" svelte "Listening" pnpm --filter playground-svelte start)
D="node drive.mts --url $PG"
$D --out "$OUT/sv-avatar" --target "#avatar-drop" --wait-for "#saved-avatar" drop "$F/big.png"
$D --out "$OUT/sv-deny" --cookie signed-out=1 --target "#avatar-drop" --wait-for "#saved-avatar" --timeout-ms 5000 drop "$F/big.png"
$D --out "$OUT/sv-files" --target ".drop:not(#avatar-drop)" --list ul --click-after 'button:text-is("Upload")' drop "$F/a.png" "$F/doc.pdf"
```

Both dropzones on `/` take paste, so a pasted image lands in both. `/two` renders two uploaders. To see SSR hydration warnings, run `vite dev` instead; a production build never prints them.

## Vue (Nuxt)

```sh
PG=$("$V/start.sh" "$S" nuxt "Ready in" pnpm --filter playground-vue exec nuxt dev --port 3414 --host 127.0.0.1)
D="node drive.mts --url $PG --ready [data-hydrated=true]"
$D --out "$OUT/vue-avatar" --target "#avatar-drop" --list "#avatar-files" --wait-for "#saved-avatar" drop "$F/big.png"
$D --out "$OUT/vue-files" --click-after 'button:text-is("Upload")' drop "$F/a.png" "$F/doc.pdf"   # nuxt.log: received a.png ticket=...
$D --out "$OUT/vue-deny" --cookie signed-out=1 --target "#avatar-drop" --list "#avatar-files" --wait-for "#saved-avatar" --timeout-ms 4000 drop "$F/a.png"   # alert
```

The page is server-rendered, so `--ready` waits for hydration. A drop before hydration lands on inert server HTML.

## React (Next)

```sh
PG=$("$V/start.sh" "$S" next "Local:" pnpm --filter playground-react dev)
D="node drive.mts --url $PG"
$D --out "$OUT/react-avatar" --target .avatar-drop --wait-for "#saved-avatar" drop "$F/big.png"
$D --out "$OUT/react-files" --target "form > div" --list "form ul" --click-after "form > button" drop "$F/a.png"   # next.log: received a.png ...
$D --out "$OUT/react-deny" --cookie signed-out=1 --target .avatar-drop --wait-for "#saved-avatar" --timeout-ms 4000 drop "$F/a.png"   # alert
```

The app listens on port 3001. To fail one file, answer its POST from Playwright with `page.route("**/api/upload", ...)`. The uploader makes one attempt.
