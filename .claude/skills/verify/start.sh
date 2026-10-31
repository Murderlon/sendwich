#!/usr/bin/env bash
set -euo pipefail

dir="$(realpath -m "${1:?usage: start.sh <scratch-dir> <name> <ready-pattern> <command>...}")"
name="${2:?missing name}"
ready="${3:?missing ready pattern}"
shift 3
log="$dir/$name.log"

mkdir -p "$dir"
setsid "$@" > "$log" 2>&1 < /dev/null &
echo $! > "$dir/$name.pid"

if ! timeout "${READY_TIMEOUT:-60}" sh -c 'until grep -qE "$1" "$2"; do kill -0 "$3" 2>/dev/null || exit 1; sleep 0.2; done' sh "$ready" "$log" "$!"; then
  tail -n 20 "$log" >&2
  exit 1
fi

sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -oE 'https?://[^ /]+' | head -n 1
