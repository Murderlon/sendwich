#!/usr/bin/env bash
set -euo pipefail

root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
dir="$(realpath -m "${1:?usage: browser.sh <scratch-dir>}")/browser"
version="$(sed -n 's/^  playwright: //p' "$root/pnpm-workspace.yaml")"

mkdir -p "$dir"
cd "$dir"
npm init -y >/dev/null
npm pkg set type=module
npm install --no-audit --no-fund "playwright@$version" >/dev/null
"$dir/node_modules/.bin/playwright" install chromium >/dev/null
cp "$root/.claude/skills/verify/browser/drive.mts.tmpl" drive.mts
echo "driver ready in $dir (playwright $version)"
