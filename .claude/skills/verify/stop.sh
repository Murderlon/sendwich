#!/usr/bin/env bash
set -euo pipefail

dir="$(realpath -m "${1:?usage: stop.sh <scratch-dir>}")"

for pidfile in "$dir"/*.pid; do
  [ -e "$pidfile" ] || continue
  kill -- "-$(cat "$pidfile")" 2>/dev/null || true
  rm "$pidfile"
done

for record in "$dir"/*.compose; do
  [ -e "$record" ] || continue
  docker compose --progress quiet -p "$(basename "$record" .compose)" -f "$(cat "$record")" down --volumes --remove-orphans
  rm "$record"
done
