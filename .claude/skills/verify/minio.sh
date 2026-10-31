#!/usr/bin/env bash
set -euo pipefail

root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
dir="$(realpath -m "${1:?usage: minio.sh <scratch-dir> test|examples}")"
id="$(basename "$dir" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9')"

case "${2:?usage: minio.sh <scratch-dir> test|examples}" in
  test)
    port=9002 file="$root/packages/puppy/test/s3/compose.minio.yaml" project="puppy-verify-$id" bucket=puppy ;;
  examples)
    port=9010 file="$root/examples/compose.minio.yaml" project="puppy-playground-$id" bucket=playground ;;
  *) echo "unknown bucket $2" >&2; exit 1 ;;
esac

if [ -e "$dir/$project.compose" ]; then
  echo "reusing $project"
elif curl -sf "http://localhost:$port/minio/health/live" > /dev/null; then
  [ "$2" = examples ] || { echo "port $port is taken by another MinIO; wait for it to stop" >&2; exit 1; }
  echo "reusing the MinIO already on port $port"
else
  echo "$file" > "$dir/$project.compose"
  docker compose --progress quiet -p "$project" -f "$file" up -d --wait minio
  docker compose -p "$project" -f "$file" exec -T minio \
    sh -c "mc mb --ignore-existing local/$bucket && mc anonymous set download local/$bucket" > /dev/null
fi

echo "minio ready at http://localhost:$port/$bucket"
