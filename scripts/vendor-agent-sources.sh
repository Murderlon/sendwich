#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PREFIX="${ROOT}/.agent_sources/github.com"
REFRESH=false

for arg in "$@"; do
  case "$arg" in
    --refresh) REFRESH=true ;;
    -h | --help)
      echo "Usage: $0 [--refresh]"
      exit 0
      ;;
    *)
      echo "Unknown arg: $arg" >&2
      exit 1
      ;;
  esac
done

clone_source() {
  local owner="$1" repo="$2" remote="$3" ref="$4" note="${5:-}"
  local dest="${PREFIX}/${owner}/${repo}"
  local metadata="${dest}/.agent-source.json"
  local commit=""

  if [[ -d "${dest}/.git" ]]; then
    if [[ "$REFRESH" != true ]]; then
      echo "skip ${owner}/${repo} (exists; pass --refresh to replace)"
      return 0
    fi
    rm -rf "$dest"
  elif [[ -e "$dest" ]]; then
    rm -rf "$dest"
  fi

  mkdir -p "$(dirname "$dest")"
  echo "clone ${owner}/${repo} @ ${ref}"
  git clone --depth 1 --branch "$ref" "$remote" "$dest"
  commit="$(git -C "$dest" rev-parse HEAD)"

  cat >"$metadata" <<JSON
{
  "type": "github-repo-source",
  "owner": "${owner}",
  "repo": "${repo}",
  "remote": "${remote}",
  "ref": "${ref}",
  "commit": "${commit}",
  "addedAt": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")",
  "note": "${note:-Project-local shallow git source mirror. Refresh: ./scripts/vendor-agent-sources.sh --refresh}"
}
JSON

  echo "  -> ${dest} (${commit})"
}

EFFECT_VERSION="$(sed -n 's/^  effect: *"\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "${ROOT}/pnpm-workspace.yaml")"
if [[ -z "$EFFECT_VERSION" ]]; then
  echo "No effect entry in the pnpm-workspace.yaml catalog." >&2
  exit 1
fi

clone_source Effect-TS effect https://github.com/Effect-TS/effect.git "effect@${EFFECT_VERSION}" \
  "Effect v4 monorepo matching the catalog pin effect@${EFFECT_VERSION}."
clone_source kitlangton effect-solutions https://github.com/kitlangton/effect-solutions.git main \
  "Idiomatic Effect patterns guide (Kit Langton)."
clone_source pingdotgg uploadthing https://github.com/pingdotgg/uploadthing.git main \
  "uploadthing: file router, framework adapters, Effect-based server internals. Prior art for sendwich's API."
clone_source transloadit uppy https://github.com/transloadit/uppy.git main \
  "Uppy: client core, restrictions, upload state, framework bindings, image processing. Prior art for sendwich's client."

echo "done: agent sources under ${PREFIX}"
