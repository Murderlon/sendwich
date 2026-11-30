# sendwich examples

Each example is the same small account page, built with a different framework. Copy the one that matches your stack.

The page has two cards:

- **Profile photo.** Click, drop or paste a photo onto the round avatar. sendwich resizes it to a 512 px WebP in the browser and uploads it straight to a private S3 bucket with `s3Upload`. The app's `s3Handler` route signs the upload and saves the photo for the signed-in user. The page shows the photo from a presigned URL, and shows it again after a reload.
- **New support request.** A subject, a message and up to 10 attachments (PDF or images, 25 MB each), each with an optional caption. Send request uploads the attachments to the app's own `/api/attachments` route with `httpUpload`, then sends the request with the attachment ids. A failed file shows Retry, and Send request retries it too.

| Example | Framework | Look at |
| --- | --- | --- |
| [`nextjs`](nextjs) | Next.js App Router, `sendwich/react` | `components/`, `app/actions.ts` (a Server Action), `app/api/` |
| [`nuxt`](nuxt) | Nuxt, `sendwich/vue` | `app/components/`, `server/api/` |
| [`sveltekit`](sveltekit) | SvelteKit, `sendwich/svelte` | `src/lib/*.svelte`, `src/routes/+page.server.ts` (a form action) |
| [`vanilla`](vanilla) | No framework, `sendwich/dom` | `src/main.ts`, `server.ts` (`node:http` with Vite as middleware) |

Every example styles the page with Tailwind CSS. Its `upload.ts` declares both uploads, `rules.ts` holds the avatar and attachment rules, which the browser checks as a courtesy and the server enforces, and `support.ts` is the attachment and request backend.

## Run an example

The examples import sendwich from this repository, so build it once. The profile photo needs MinIO:

```sh
pnpm install
pnpm build
docker compose -f examples/compose.minio.yaml up -d
pnpm --filter example-nextjs dev     # or example-nuxt, example-sveltekit, example-vanilla
```

| Example             | URL                                                 |
| ------------------- | --------------------------------------------------- |
| `example-nextjs`    | http://localhost:3001                               |
| `example-nuxt`      | http://localhost:3000                               |
| `example-sveltekit` | http://localhost:5173                               |
| `example-vanilla`   | http://localhost:5173 (`PORT` and `HOST` change it) |

Rebuild with `pnpm build` after you change sendwich itself.

## Configuration

The S3 settings live in each example's `s3.ts`. Their defaults match `compose.minio.yaml`:

| Variable               | Default                                        |
| ---------------------- | ---------------------------------------------- |
| `S3_ENDPOINT`          | `http://localhost:9010/playground`             |
| `S3_REGION`            | `us-east-1`                                    |
| `S3_ACCESS_KEY_ID`     | `playground`                                   |
| `S3_SECRET_ACCESS_KEY` | `playgroundsecret`                             |
| `SENDWICH_SECRET`      | a fixed demo value; set your own in production |

## What is fake

The signed-in user is always `demo-user`. Set the cookie `signed-out=1` to see every route refuse. Each attachment records who uploaded it, and a request accepts only the sender's own attachments. The backend keeps attachments, requests and the saved avatar in memory, so a restart forgets them, and it stores the attachment details but not their bytes. A real app keeps the files and the records in its own storage.
