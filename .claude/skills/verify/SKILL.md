---
name: verify
description: Prove a zoomies change on the built artifact the way an app developer uses it. Drives the packed tarball from a Node consumer against a live receiver or MinIO, and drives the playgrounds in Chromium. Use after you change client, server, DOM, image, binding or playground code.
---

# Verify zoomies end to end

The user is an app developer who installs the tarball and calls zoomies from app code. Every lane drives that path on the built `dist`. Read only the lanes your change touches:

| Change touches | Lane |
| --- | --- |
| `httpUpload`, the uploader store, retries, restrictions | [http.md](http.md) |
| `s3Upload`, `signWithCredentials`, `s3Handler` | [s3.md](s3.md) |
| `zoomies/dom`, `zoomies/image` | [browser.md](browser.md) |
| a binding, a playground, the S3 avatars | [playgrounds.md](playgrounds.md) |
| the package manifest, the export map, a binding | [apps.md](apps.md) |

## Setup

From the repo root of the checkout under test:

```sh
R=$PWD V="$PWD/.claude/skills/verify"
pnpm install --frozen-lockfile && pnpm build
S=$(mktemp -d /tmp/puppy-verify.XXXXXX)
OUT=/tmp/puppy-verify-evidence-<slug> && mkdir -p "$OUT"
node "$V/fixtures.mts" "$S/files"
```

Every lane reads `dist`, so rebuild after each source change. `fixtures.mts` prints each fixture it writes, with its size. The PNGs are real images that a canvas can decode.

`"$V/start.sh" "$S" <name> <ready-regex> <command>...` starts a server in its own process group. It logs to `$S/<name>.log`, waits up to `READY_TIMEOUT` seconds (60 by default) for the regex, and prints the first URL in the log. If the server times out or exits, it prints the log tail and fails.

## Evidence

Save each run's command line and transcript to `$OUT`, with the matching slice of the server log. The server log records the side effects. Prove that no request was sent by quoting the full log for the run and showing no `request` line in it. Use one `--out` directory per browser run, because each run overwrites its screenshots.

## Cleanup

After the last drive, run `"$V/stop.sh" "$S" && rm -rf "$S"`. `stop.sh` kills every process group that `start.sh` recorded in `$S` and brings down every compose project that `minio.sh` started. Evidence stays in `$OUT`.
