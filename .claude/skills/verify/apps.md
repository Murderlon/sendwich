# Fresh apps lane

Run Setup in SKILL.md and `"$V/browser.sh" "$S"` first. `apps.sh` packs the tarball and installs it into four fresh apps under `$S/apps`. Each app has its own `package.json` and takes nothing from the workspace.

- `node-server` installs only the tarball. The script fails if `react`, `react-dom`, `vue` or `svelte` is anywhere in its dependency tree. It then imports `zoomies/server` and prints a URL that `s3Handler(...).url` presigned.
- `react`, `vue` and `svelte` are plain Vite apps copied from `apps/<name>/*.tmpl`. Each page passes `httpUpload` from `zoomies/client` to `useUploader` and `useDropzone` from its binding, and uploads on add to `/api/plain`. The dropzone is `#drop`, and each item of the `#files` list carries `data-state`. The framework, `vite` and `@sveltejs/vite-plugin-svelte` take their catalog versions. The React and Vue plugins are pinned in `apps.sh`. `vite preview` proxies `/api` to `$PUPPY_SERVER`.

`apps.sh` runs `vite build` in each framework app and prints `<name> ready` for each app. The Svelte plugin loads `zoomies/svelte` through the export map's `svelte` condition and compiles the binding's `.svelte.js` rune files. When a build or page fails because of the export map, the manifest or a binding, that is a defect in the package, not in the app.

```sh
URL=$("$V/start.sh" "$S" harness "ready on" node "$R/packages/puppy/test/live/server.ts")
"$V/apps.sh" "$S"
cd "$S/browser" && F="$S/files"
for app in react vue svelte; do
  PG=$(PUPPY_SERVER="$URL" "$V/start.sh" "$S" "app-$app" "Local:" "$S/apps/$app/node_modules/.bin/vite" preview "$S/apps/$app" --port 0 --host 127.0.0.1)
  node drive.mts --url "$PG" --out "$OUT/$app" --target "#drop" --list "#files" drop "$F/a.png"
done
```

Each drive ends with `complete a.png {"id":"plain-<n>",...}`. For each app, `harness.log` gains `request POST /api/plain origin=<that app's URL>`, then `plain POST file=a.png image/png 178`.
