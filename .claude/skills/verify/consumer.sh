#!/usr/bin/env bash
set -euo pipefail

root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
dir="$(realpath -m "${1:?usage: consumer.sh <scratch-dir>}")"

mkdir -p "$dir/pkg" "$dir/consumer"
(cd "$root" && pnpm --filter puppy pack --pack-destination "$dir/pkg" >/dev/null)
cd "$dir/consumer"
npm init -y >/dev/null
npm pkg set type=module
npm install --no-audit --no-fund "$dir/pkg/puppy-0.0.0.tgz" >/dev/null
for template in "$root/.claude/skills/verify/consumer/"*.mts.tmpl; do
  cp "$template" "$(basename "$template" .tmpl)"
done
"$root/node_modules/.bin/tsc" --noEmit --strict --module nodenext --target es2023 --lib es2023 \
  --types node --typeRoots "$root/node_modules/@types" --allowImportingTsExtensions --skipLibCheck \
  router.mts upload.mts uploader.mts
node -e "import('puppy/server').then(() => import('puppy/client')).then(() => console.log('consumer ready in $dir/consumer'))"
