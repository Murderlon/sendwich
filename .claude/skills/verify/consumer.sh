#!/usr/bin/env bash
set -euo pipefail

root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
dir="$(realpath -m "${1:?usage: consumer.sh <scratch-dir>}")"

mkdir -p "$dir/pkg" "$dir/consumer"
(cd "$root" && pnpm --filter sendwich pack --pack-destination "$dir/pkg" >/dev/null)
cd "$dir/consumer"
printf '%s\n' '{"private":true,"type":"module"}' > package.json
pnpm add "$dir"/pkg/sendwich-*.tgz >/dev/null
listing="$(pnpm list --depth Infinity --parseable)"
frameworks="$(grep -E '/(react|react-dom|vue|svelte)$' <<<"$listing" || true)"
if [ -n "$frameworks" ]; then
  printf 'sendwich installed a framework into a server-only app:\n%s\n' "$frameworks" >&2
  exit 1
fi
for template in "$root/.claude/skills/verify/consumer/"*.mts.tmpl; do
  cp "$template" "$(basename "$template" .tmpl)"
done
"$root/node_modules/.bin/tsc" --noEmit --strict --module nodenext --target es2023 --lib es2023 \
  --types node --typeRoots "$root/node_modules/@types" --allowImportingTsExtensions --skipLibCheck \
  *.mts
node -e "import('sendwich/client').then(() => console.log('consumer ready in $dir/consumer'))"
