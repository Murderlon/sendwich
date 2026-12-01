# Browser lane

Run Setup in SKILL.md first. `packages/sendwich/test/browser` is a Vite test page, not an example. It wires four `httpUpload` uploaders to `sendwich/dom` and imports `dist` through the package's own exports. Read `index.html` and `src/main.ts` for each section's ids, accept rules and list markup. Every section uploads on add to the live harness, through a Vite proxy that keeps the page's origin.

```sh
URL=$("$V/start.sh" "$S" harness "ready on" node "$R/packages/sendwich/test/live/server.ts")
PG=$(SENDWICH_LIVE_SERVER="$URL" "$V/start.sh" "$S" vite "Local:" pnpm --filter sendwich exec vite test/browser --port 0 --host 127.0.0.1)
"$V/browser.sh" "$S"
cd "$S/browser" && F="$S/files"
```

`browser.sh` installs the Playwright version pinned in the catalog, with its Chromium, and copies `browser/drive.mts.tmpl` to `drive.mts`. Doctor: `curl -sf "$PG" > /dev/null`.

## drive.mts

`drive.mts` performs one action on `--target` (default `#attachments-drop`). It then prints the `--list` items (default `#attachments-files`) and every `role="alert"` until the items settle, or until `--timeout-ms` runs out. Each item prints as its `data-state`, then its text nodes. Every run writes `<action>.png`, `dragging.png` for drops, and a `.webm` video into `--out`. Its usage line lists every flag.

After the action, `drive.mts` runs each `--fill <selector>=<text>` (split at the last `=`), then each `--click-after`, in order. `--wait-for <selector>` stops the watch when that element appears and prints its text and its link's `href` or its own `src`.

```sh
D="node drive.mts --url $PG"
$D --out "$OUT/drop" drop "$F/a.png" "$F/b.png" "$F/c.png"   # real CDP drag; prints data-state while dragging
$D --out "$OUT/pick" pick "$F/a.png"                         # Tab to the dropzone, Enter, file chooser
$D --out "$OUT/dir" drop "$F/trip/"                          # real CDP directory drag; items show relativePath
$D --out "$OUT/paste" paste "$F/c.png"                       # focus --target (click a noClick root), clipboard write, then Control+V
$D --out "$OUT/submit" submit                                # Save: required input validity, focus, saved count
$D --out "$OUT/a11y" a11y
$D --out "$OUT/avatar" --target "#avatar-drop" --list "#avatar-files" --timeout-ms 2000 drop "$F/doc.pdf"  # PNG only: alert
$D --out "$OUT/profile" --target "#profile-drop" --list "#profile-files" drop "$F/big.png"   # resized to WebP, with preview
$D --out "$OUT/detach" --click "#detach" --timeout-ms 1500 drop "$F/a.png"   # no listener left: no item
```

- If the directory drag leaves the list empty, `folder <dir>` dispatches a synthesized drop whose entries wrap the real bytes. State in the evidence that the drop was synthesized.
- The browser's `required` bubble is browser chrome and does not appear in screenshots, so `submit` prints the input's validity instead.
- For a network failure, point a second fixture server at a harness that drops the first POST. The Vite proxy turns the dropped socket into a 502, and the fixture makes one attempt, so the item shows `failed` with Retry:

  ```sh
  FAULT=$("$V/start.sh" "$S" fault "ready on" node "$R/packages/sendwich/test/live/server.ts" --drop-posts 1)
  PG2=$(SENDWICH_LIVE_SERVER="$FAULT" "$V/start.sh" "$S" vite-fault "Local:" pnpm --filter sendwich exec vite test/browser --port 0 --host 127.0.0.1)
  node drive.mts --url "$PG2" --out "$OUT/fault" drop "$F/a.png"
  ```
