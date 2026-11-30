# Example apps

Run Setup in SKILL.md and `"$V/browser.sh" "$S"`, and read browser.md for `drive.mts`. The four apps in `examples/` (`nextjs`, `nuxt`, `sveltekit`, `vanilla`) render the same account page and resolve `sendwich` to `dist`. Read `examples/README.md` for what each one shows and the files to read for its markup.

Every app has the same hooks and server log lines:

| Hook | Meaning |
| --- | --- |
| `#avatar-drop` | The round profile photo, a dropzone root that also takes clicks, Enter and paste |
| `#saved-avatar` | The photo's `img`, only while the avatar is complete; its `src` is `result.url` |
| `#attachments-drop`, `#attachments-files` | The support request's dropzone and its file list, one `li[data-state]` per file |
| `input[name=subject]`, `#attachments-files li:nth-child(<n>) input` | The subject field and the caption of file `<n>` |
| `#request-problem` | The alert under the file list when a send fails |
| `#request-sent` | The confirmation after a request is stored |

- `/api/attachments` logs `received <name> <type> <size> caption="<caption>"` for each file and answers `{ id, name, size }`.
- Send request runs `uploader.upload()`, then posts the subject, message and attachment ids. The server logs `request #<n> <subject> attachments=<k>`, and refuses a blank subject or an unknown id without a `request` line.
- The avatar uploads to S3 through an `s3Handler` route at `/api/uploads/avatar`, which logs `saved avatar avatars/demo-user/<uuid> for demo-user`. The cookie `signed-out=1` makes it refuse with `Sign in to upload an avatar.`.

The avatar stores into the private `playground` bucket on port 9010. Start the bucket first:

```sh
"$V/minio.sh" "$S" examples                       # reuses a MinIO already on 9010
cd "$S/browser" && F="$S/files"
```

## Start an app

Start one app, then set `D` for it. `--ready` waits until the page has bound its dropzones; a drop before that is lost.

```sh
# Next.js. Its first start can print a security advisory and exit after the first page load:
# if next.log then ends in "Exit status 1", start it again.
PG=$("$V/start.sh" "$S" next "Ready in" pnpm --filter example-nextjs dev) && curl -s -o /dev/null "$PG" && D="node drive.mts --url $PG"
# Nuxt
PG=$("$V/start.sh" "$S" nuxt "Local:" pnpm --filter example-nuxt exec nuxt dev --port 3414 --host 127.0.0.1) && D="node drive.mts --url $PG --ready [data-hydrated=true]"
# SvelteKit
PG=$("$V/start.sh" "$S" sveltekit "Local:" pnpm --filter example-sveltekit dev --port 5174 --host 127.0.0.1 --strictPort) && D="node drive.mts --url $PG --ready [data-hydrated=true]"
# Vanilla
PG=$(PORT=5175 HOST=127.0.0.1 "$V/start.sh" "$S" vanilla "Local:" pnpm --filter example-vanilla dev) && D="node drive.mts --url $PG --ready #avatar-drop[role=button]"
```

## Drive it

The same commands work for every app. Put the app's name in each `--out`.

```sh
$D --out "$OUT/<app>-empty" a11y                                   # empty-state screenshot
$D --out "$OUT/<app>-avatar" --target "#avatar-drop" --wait-for "#saved-avatar" drop "$F/big.png"
$D --out "$OUT/<app>-reload" a11y                                  # img "Your profile photo", then "Saved"
$D --out "$OUT/<app>-deny" --cookie signed-out=1 --target "#avatar-drop" --wait-for "#saved-avatar" --timeout-ms 4000 drop "$F/big.png"
$D --out "$OUT/<app>-request" --fill 'input[name=subject]=Broken export' --fill '#attachments-files li:nth-child(1) input=Front of the box' \
  --click-after 'button:text-is("Send request")' --wait-for "#request-sent" drop "$F/a.png" "$F/doc.pdf"
$D --out "$OUT/<app>-signed-out" --cookie signed-out=1 --fill 'input[name=subject]=Nope' --click-after 'button:text-is("Send request")' --wait-for "#request-problem" drop "$F/a.png"
$D --out "$OUT/<app>-no-subject" --fill 'input[name=subject]=   ' --click-after 'button:text-is("Send request")' --wait-for "#request-problem" drop "$F/a.png"
```

- The avatar run prints `found #saved-avatar:` and the presigned URL. `curl -s -o /dev/null -w '%{http_code} %{content_type}' <url>` answers `200 image/webp`. The same object without a signature answers 403, and so does `curl -I`, because the URL is signed for `GET`.
- The deny run prints `alert Sign in to upload an avatar.` and times out, and the server log gains no `saved avatar` line.
- The request run prints `found #request-sent: Request #<n> sent with 2 attachments`, then `a.png · Front of the box` and `doc.pdf`. The server log has two `received` lines, the first with `caption="Front of the box"`, then `request #<n> Broken export attachments=2`.
- The signed-out run prints `alert You are not allowed to upload this file.` and `found #request-problem: Some attachments did not upload. Retry or remove them.`, and the server log has no `received` line: `/api/attachments` answers 401 to a signed-out user.
- The no-subject run uploads the file, prints `found #request-problem: Add a subject so we know what your request is about.`, and the server log has a `received` line and no `request` line. The subject is three spaces, so the browser's `required` check passes and the server refuses it.

### Fail an attachment

`--fail-attachments <status>` answers the first `--fail-times` POSTs to `/api/attachments` (default 1) with that status, and prints `answered attachment <status>`. The upload makes one attempt, so that file fails, the row shows `The upload did not go through. Try again later.` with Retry, and `#request-problem` reads `Some attachments did not upload. Retry or remove them.`. Each `--click-after` waits for its button, prints the alerts shown before it clicks, and then clicks:

```sh
$D --out "$OUT/<app>-retry" --fail-attachments 503 --fill 'input[name=subject]=Retry works' \
  --click-after 'button:text-is("Send request")' --click-after 'button:text-is("Retry") >> visible=true' --click-after 'button:text-is("Send request")' \
  --wait-for "#request-sent" drop "$F/a.png" "$F/doc.pdf"
```

The server log has one `received` line per file and one `request` line with `attachments=2`. Send request alone also retries the failed file, because `upload()` sends every idle and failed file.

### Fail an avatar completion

`drive.mts` prints `route <type> [<operation>]` for each call to an `/api/uploads/` route. `--fail-complete <status>` answers the first `--fail-times` complete messages (default 1) with that status, and prints `answered complete <status>` for each. The avatar makes 3 attempts, so:

- `--fail-complete 503` fails once. The automatic retry prints one more `route complete` and no `route sign`, then `#saved-avatar` appears.
- `--fail-complete 503 --fail-times 3` fails the file. The alert reads `The upload did not go through. Try again later.`, never the route's URL or status, and the server log has no `saved avatar` line. Add `--click-after 'button:text-is("Retry") >> visible=true'`: the retry prints one `route complete` and no `route sign`, and the server log gains the `saved avatar` line.

```sh
$D --out "$OUT/<app>-complete-failed" --target "#avatar-drop" --fail-complete 503 --fail-times 3 --click-after 'button:text-is("Retry") >> visible=true' --wait-for "#saved-avatar" drop "$F/big.png"
```

## Notes per app

- Nuxt and SvelteKit server-render the page and set `data-hydrated="true"` on `<main>` once it hydrates.
- SvelteKit's `build:app` and `start` scripts serve the production build. Start it with `PORT=4173 HOST=127.0.0.1`, the origin the build trusts for form posts unless you set `ORIGIN` when you build, and with `BODY_SIZE_LIMIT=Infinity`, because adapter-node refuses a body over 512 KB.
- The vanilla server sends `/api/*` to its handlers and everything else to Vite. The page fetches `/api/account` before it binds the dropzones, so `#avatar-drop[role=button]` means it is ready.
