# Framework playgrounds

Run Setup in SKILL.md and `"$V/browser.sh" "$S"`, and read browser.md for `drive.mts`. Each playground resolves `sendwich` and its binding entry to `dist`. Each has its own `api/upload` route, which logs `received ...` and answers without storing the file, so no harness is needed. Read the playground's components for its markup.

Each playground's avatar uploads to S3 through an `s3Handler` route at `/api/uploads/avatar`. That route stores into the private `playground` bucket on port 9010. Start the bucket first:

```sh
"$V/minio.sh" "$S" examples                       # reuses a MinIO already on 9010
cd "$S/browser" && F="$S/files"
```

After S3 stores an avatar, the client posts the complete message to the same route. Its `onUploaded` logs `saved avatar avatars/demo-user/<uuid> for demo-user` in the server log and answers `{ key, url }`. The file completes only with that answer. `#saved-avatar` then reads `Saved as avatars/demo-user/<uuid>` and shows an `img` whose `src` is `result.url`, a presigned URL. `curl -s -o /dev/null -w '%{http_code} %{content_type}' <src>` answers `200 image/webp`, and the same object without a signature answers 403. The URL is presigned for `GET`, so `curl -I` answers 403 too. The cookie `signed-out=1` makes the route refuse with `Sign in to upload an avatar.`.

### Fail a completion

`drive.mts` prints `route <type> [<operation>]` for each call to an `/api/uploads/` route. `--fail-complete <status>` answers the first `--fail-times` complete messages (default 1) with that status, and prints `answered complete <status>` for each. The avatar makes 3 attempts, so:

- `--fail-complete 503` fails once. The automatic retry prints one more `route complete` and no `route sign`, then `#saved-avatar` appears.
- `--fail-complete 503 --fail-times 3` fails the file. The alert reads `The upload did not go through. Try again later.`, never the route's URL or status, and the server log has no `saved avatar` line. Add `--click-after 'button:text-is("Retry")'`: the retry prints one `route complete` and no `route sign`, and the server log gains the `saved avatar` line.

```sh
$D --out "$OUT/<fw>-complete-failed" --target <avatar-drop> --fail-complete 503 --fail-times 3 --click-after 'button:text-is("Retry")' --wait-for "#saved-avatar" drop "$F/big.png"
```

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

Both dropzones on `/` take paste, and a paste lands only in the zone it was made in: `paste` with `--target "#avatar-drop"` adds to the avatar and leaves the attachments list empty. `/two` renders two uploaders. To see SSR hydration warnings, run `vite dev` instead; a production build never prints them.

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
