#!/usr/bin/env bash
set -euo pipefail

root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
dir="$(realpath -m "${1:?usage: apps.sh <scratch-dir>}")/apps"
templates="$root/.claude/skills/verify/apps"
catalog() { sed -n "s|^  \"\{0,1\}$1\"\{0,1\}: ||p" "$root/pnpm-workspace.yaml"; }

rm -rf "$dir"
mkdir -p "$dir/pkg"
(cd "$root" && pnpm --filter zoomies pack --pack-destination "$dir/pkg" >/dev/null)
tarball="$(echo "$dir"/pkg/zoomies-*.tgz)"

fresh() {
  mkdir -p "$dir/$1"
  cd "$dir/$1"
  printf '%s\n' '{"private":true,"type":"module"}' > package.json
}

fresh node-server
pnpm add "$tarball" >/dev/null
listing="$(pnpm list --depth Infinity --parseable)"
installed="$(grep -E '/(react|react-dom|vue|svelte)$' <<<"$listing" || true)"
if [ -n "$installed" ]; then
  printf 'node-server installed a framework:\n%s\n' "$installed" >&2
  exit 1
fi
node -e '
import("zoomies/server").then(async ({ s3Handler }) => {
  const handler = s3Handler({
    authorize: () => ({ deny: "probe" }),
    bucket: { credentials: { accessKeyId: "probe", secretAccessKey: "probe" }, endpoint: "http://127.0.0.1:9/probe", region: "us-east-1" },
    name: "probe",
    secret: "p".repeat(32),
  });
  console.log(`node-server: zoomies/server presigned ${await handler.url("probe.txt")}`);
});
'
echo "node-server ready in $dir/node-server, with no react, vue or svelte installed"

app() {
  local name="$1" plugin="$2"
  shift 2
  fresh "$name"
  pnpm add "$tarball" "$@" >/dev/null
  pnpm add -D "vite@$(catalog vite)" "$plugin" >/dev/null
  for template in "$templates/$name/"*.tmpl; do
    cp "$template" "$(basename "$template" .tmpl)"
  done
  node_modules/.bin/vite build --logLevel warn
  echo "$name ready in $dir/$name"
}

app react @vitejs/plugin-react@6.3.0 "react@$(catalog react)" "react-dom@$(catalog react-dom)"
app vue @vitejs/plugin-vue@6.0.11 "vue@$(catalog vue)"
app svelte "@sveltejs/vite-plugin-svelte@$(catalog @sveltejs/vite-plugin-svelte)" "svelte@$(catalog svelte)"
