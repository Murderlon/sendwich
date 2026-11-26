import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { s3Upload } from "sendwich/client";
import type { S3Request } from "sendwich/client";
import { vi } from "vitest";

import {
  advance,
  fakeTime,
  gate,
  poll,
  presignedFor,
  quiet,
  receiver,
  run,
  s3Bucket,
  textFile,
} from "./fixtures.js";

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | number;
}

const MiB = 1024 * 1024;

const created = (uploadId: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<InitiateMultipartUploadResult><Bucket>photos</Bucket><Key>videos/big.mp4</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`;

const completed = `<?xml version="1.0" encoding="UTF-8"?>\n<CompleteMultipartUploadResult><Location>${s3Bucket}/videos/big.mp4</Location><Key>videos/big.mp4</Key></CompleteMultipartUploadResult>`;

const s3Error = (code: string, message: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${message}</Message></Error>`;

const s3Answer = (uploadId: string, { method, url }: Seen) => {
  const query = new URL(url).searchParams;

  if (method === "POST" && query.has("uploads")) {
    return new Response(created(uploadId));
  }

  if (method === "PUT" && query.has("partNumber")) {
    return new Response(null, {
      headers: { ETag: `"etag-${query.get("partNumber") ?? ""}"` },
    });
  }

  return new Response(method === "POST" ? completed : null, {
    status: method === "DELETE" ? 204 : 200,
  });
};

const serve = (answer: (seen: Seen, index: number) => Response) => {
  const seen: Seen[] = [];

  vi.stubGlobal("fetch", (request: Request) =>
    request.text().then((text) => {
      const entry: Seen = {
        body: text.length > 1024 ? text.length : text,
        headers: Object.fromEntries(request.headers),
        method: request.method,
        url: request.url,
      };

      seen.push(entry);

      return answer(entry, seen.length - 1);
    })
  );

  return seen;
};

const lineOf = ({ method, url }: Seen) =>
  `${method} ${url.slice(s3Bucket.length).replace("&X-Amz-Signature=s", "").replace("?X-Amz-Signature=s", "")}`;

const video = () =>
  new File(["a".repeat(5 * MiB), "bcd"], "big.mp4", { type: "video/mp4" });

const videos = (options: { readonly timeout?: number } = {}) =>
  s3Upload({
    key: ({ file }) => `videos/${file.name}`,
    multipart: true,
    sign: presignedFor,
    ...options,
  });

const answerer = (backend: ReturnType<typeof receiver>) => {
  let opened = 0;

  return Effect.sync(() => {
    for (const entry of backend.open()) {
      const query = new URL(entry.url).searchParams;

      if (query.has("uploads")) {
        opened += 1;
        entry.reply(200, created(`up-${opened}`), {});
      } else if (entry.method === "PUT") {
        entry.reply(200, "", {
          etag: `"etag-${query.get("partNumber") ?? ""}"`,
        });
      } else {
        entry.reply(
          entry.method === "DELETE" ? 204 : 200,
          entry.method === "POST" ? completed : "",
          {}
        );
      }
    }
  });
};

const answerRounds = (answer: Effect.Effect<void>) =>
  Effect.repeat(quiet.pipe(Effect.andThen(answer)), { times: 9 });

const sentLines = (backend: ReturnType<typeof receiver>) =>
  backend.sent.map(
    (entry) =>
      `${entry.method} ${entry.url.slice(s3Bucket.length).replace(/&?X-Amz-Signature=s/u, "")} ${entry.state()}`
  );

const traced = (
  uploader: ReturnType<ReturnType<typeof videos>["uploader"]>
) => {
  const seen: string[] = [];
  const snapshots: string[] = [];

  uploader.subscribe((snapshot) => {
    const {
      files: [file],
      progress,
    } = snapshot;

    const line = `${file?.status ?? "none"} ${file?.status === "uploading" ? file.progress.loaded : "-"} ${progress.loaded}`;

    if (seen.at(-1) !== line) {
      seen.push(line);
    }

    snapshots.push(JSON.stringify(snapshot));
  });

  return {
    repeats: () =>
      snapshots.filter((snapshot, at) => snapshot === snapshots[at - 1]).length,
    seen,
  };
};

const restarted = [
  "POST /videos/big.mp4?uploads 200",
  "PUT /videos/big.mp4?partNumber=1&uploadId=up-1 aborted",
  "DELETE /videos/big.mp4?uploadId=up-1 204",
  "POST /videos/big.mp4?uploads 200",
  "PUT /videos/big.mp4?partNumber=1&uploadId=up-2 200",
  "PUT /videos/big.mp4?partNumber=2&uploadId=up-2 200",
  "POST /videos/big.mp4?uploadId=up-2 200",
];

describe("s3Upload multipart", () => {
  it.effect(
    "creates the upload, PUTs each 5 MiB slice, and completes it with every part's ETag, signing each step with its own operation and the UploadId S3 escaped",
    () =>
      Effect.gen(function* uploadInParts() {
        const seen = serve((entry) => s3Answer("u&#x70;&#45;1", entry));
        const types: string[] = [];

        const outcome = yield* run(
          s3Upload({
            key: ({ file }) => `videos/${file.name}`,
            multipart: true,
            sign: (request) => {
              if (request.operation === "createMultipartUpload") {
                types.push(request.contentType);
              }

              return {
                ...presignedFor(request),
                headers: { "x-amz-acl": "private" },
              };
            },
          }).upload,
          [video()]
        );

        expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
          { key: "videos/big.mp4" },
        ]);
        expect(types).toStrictEqual(["video/mp4"]);
        expect(seen).toStrictEqual([
          {
            body: "",
            headers: { "content-type": "video/mp4", "x-amz-acl": "private" },
            method: "POST",
            url: `${s3Bucket}/videos/big.mp4?uploads&X-Amz-Signature=s`,
          },
          {
            body: 5 * MiB,
            headers: { "x-amz-acl": "private" },
            method: "PUT",
            url: `${s3Bucket}/videos/big.mp4?partNumber=1&uploadId=up-1&X-Amz-Signature=s`,
          },
          {
            body: "bcd",
            headers: { "x-amz-acl": "private" },
            method: "PUT",
            url: `${s3Bucket}/videos/big.mp4?partNumber=2&uploadId=up-1&X-Amz-Signature=s`,
          },
          {
            body: '<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>"etag-1"</ETag></Part><Part><PartNumber>2</PartNumber><ETag>"etag-2"</ETag></Part></CompleteMultipartUpload>',
            headers: {
              "content-type": "application/xml",
              "x-amz-acl": "private",
            },
            method: "POST",
            url: `${s3Bucket}/videos/big.mp4?uploadId=up-1&X-Amz-Signature=s`,
          },
        ]);
      })
  );

  it.live(
    "reports the bytes of finished parts plus the loaded bytes of the part in flight",
    () =>
      Effect.gen(function* reportPartProgress() {
        yield* fakeTime;

        const backend = receiver(() => "hold");
        const uploader = videos().uploader();
        const loaded: number[] = [];

        uploader.subscribe(({ files: [file] }) => {
          if (
            file?.status === "uploading" &&
            loaded.at(-1) !== file.progress.loaded
          ) {
            loaded.push(file.progress.loaded);
          }
        });

        const answer = (index: number, text: string, etag: string | null) =>
          Effect.gen(function* answerRequest() {
            yield* poll(() => backend.sent.length > index);
            backend.sent[index]?.reply(
              200,
              text,
              etag === null ? {} : { etag }
            );
            yield* advance(100);
          });

        const progress = (index: number, bytes: number) =>
          Effect.gen(function* reportBytes() {
            yield* poll(() => backend.sent.length > index);
            backend.sent[index]?.progress(bytes);
            yield* advance(100);
          });

        uploader.add([video()]);
        yield* Effect.forkChild(run(uploader.upload));
        yield* answer(0, created("up-1"), null);
        yield* progress(1, 1000);
        yield* answer(1, "", '"etag-1"');
        yield* progress(2, 2);
        yield* answer(2, "", '"etag-2"');
        yield* answer(3, completed, null);

        expect(loaded).toStrictEqual([
          0,
          1000,
          5 * MiB,
          5 * MiB + 2,
          5 * MiB + 3,
        ]);
        expect(
          uploader.getSnapshot().files.map(({ status }) => status)
        ).toStrictEqual(["complete"]);
      })
  );

  it.effect(
    "fails server, not retryable, naming ExposeHeaders when a part's reply hides its ETag, and aborts the upload once upload() is done with it",
    () =>
      Effect.gen(function* uploadWithoutEtag() {
        const seen = serve((entry) =>
          entry.method === "PUT"
            ? new Response(null, { status: 200 })
            : s3Answer("up-1", entry)
        );

        const outcome = yield* run(videos().upload, [video()]);

        yield* poll(() => seen.length === 3);

        expect(
          outcome.failed.map(({ attempts, error }) => [attempts, error])
        ).toStrictEqual([
          [
            1,
            {
              code: "server",
              detail: `S3 stored part 1 of ${s3Bucket}/videos/big.mp4, but the browser could not read its ETag header. Add ETag to ExposeHeaders in the bucket's CORS rules.`,
              message: "This file could not be uploaded.",
              retryable: false,
            },
          ],
        ]);
        expect(seen.map(lineOf)).toStrictEqual([
          "POST /videos/big.mp4?uploads",
          "PUT /videos/big.mp4?partNumber=1&uploadId=up-1",
          "DELETE /videos/big.mp4?uploadId=up-1",
        ]);
      })
  );

  it.live(
    "starts over under the same key when S3 answers NoSuchUpload",
    () =>
      Effect.gen(function* restartGoneUpload() {
        let uploads = 0;

        const seen = serve((entry, index) => {
          if (index === 2) {
            return new Response(
              s3Error(
                "NoSuchUpload",
                "The specified multipart upload does not exist."
              ),
              { status: 404 }
            );
          }

          if (entry.method === "POST" && entry.url.includes("?uploads")) {
            uploads += 1;
          }

          return s3Answer(`up-${uploads}`, entry);
        });

        const outcome = yield* run(videos().upload, [video()]);

        expect([
          outcome.completed.map(({ result }) => result),
          seen.map(lineOf),
        ]).toStrictEqual([
          [{ key: "videos/big.mp4" }],
          [
            "POST /videos/big.mp4?uploads",
            "PUT /videos/big.mp4?partNumber=1&uploadId=up-1",
            "PUT /videos/big.mp4?partNumber=2&uploadId=up-1",
            "POST /videos/big.mp4?uploads",
            "PUT /videos/big.mp4?partNumber=1&uploadId=up-2",
            "PUT /videos/big.mp4?partNumber=2&uploadId=up-2",
            "POST /videos/big.mp4?uploadId=up-2",
          ],
        ]);
      }),
    10_000
  );

  it.live.each([
    {
      answer: "an error document",
      body: `<?xml version="1.0" encoding="UTF-8"?>\n<Error xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Code>InternalError</Code><Message>We encountered an internal error. Please try again.</Message></Error>`,
      error: {
        code: "server",
        detail: `S3 refused the upload to ${s3Bucket}/videos/big.mp4 with 200 InternalError. We encountered an internal error. Please try again. Try again later.`,
        message: "The upload did not go through. Try again later.",
        retryable: true,
      },
    },
    {
      answer: "no CompleteMultipartUploadResult",
      body: "",
      error: {
        code: "server",
        detail: `S3 refused the upload to ${s3Bucket}/videos/big.mp4 with 200. Check that the sign option signs completeMultipartUpload (a POST of the key with uploadId in the query) in an existing bucket.`,
        message: "This file could not be uploaded.",
        retryable: false,
      },
    },
  ])(
    "fails a complete that S3 answers with 200 and $answer, and the retry resends only the complete",
    ({ body, error }) =>
      Effect.gen(function* retryComplete() {
        const seen = serve((entry, index) =>
          index === 3
            ? new Response(body, { status: 200 })
            : s3Answer("up-1", entry)
        );

        const uploader = videos().uploader({ retry: { attempts: 1 } });

        uploader.add([video()]);

        const first = yield* run(uploader.upload);

        uploader.retry(first.failed[0]?.id);

        const second = yield* run(uploader.upload);

        expect([
          first.failed.map((file) => file.error),
          second.completed.map(({ result }) => result),
          seen.map(lineOf),
        ]).toStrictEqual([
          [error],
          [{ key: "videos/big.mp4" }],
          [
            "POST /videos/big.mp4?uploads",
            "PUT /videos/big.mp4?partNumber=1&uploadId=up-1",
            "PUT /videos/big.mp4?partNumber=2&uploadId=up-1",
            "POST /videos/big.mp4?uploadId=up-1",
            "POST /videos/big.mp4?uploadId=up-1",
          ],
        ]);
      })
  );

  it.live(
    "counts only the bytes a retry sends toward its speed, not the parts S3 already holds",
    () =>
      Effect.gen(function* retryRate() {
        yield* fakeTime;

        const backend = receiver(() => "hold");
        const uploader = videos().uploader({ retry: { attempts: 2 } });

        const answer = (index: number, status: number, text: string) =>
          Effect.gen(function* answerRequest() {
            yield* poll(() => backend.sent.length > index);
            backend.sent[index]?.reply(
              status,
              text,
              status === 200 ? { etag: `"etag-${index}"` } : {}
            );
            yield* quiet;
          });

        const progressOf = () => {
          const [file] = uploader.getSnapshot().files;

          return file?.status === "uploading" ? file.progress : file?.status;
        };

        uploader.add([video()]);
        yield* Effect.forkChild(run(uploader.upload));
        yield* answer(0, 200, created("up-1"));
        yield* answer(1, 200, "");
        yield* answer(2, 503, s3Error("SlowDown", "Reduce your request rate"));
        yield* advance(1000);
        yield* poll(() => backend.sent.length > 3);
        yield* advance(100);

        const resumed = progressOf();

        backend.sent[3]?.progress(2);
        yield* advance(100);

        expect([sentLines(backend), resumed, progressOf()]).toStrictEqual([
          [
            "POST /videos/big.mp4?uploads 200",
            "PUT /videos/big.mp4?partNumber=1&uploadId=up-1 200",
            "PUT /videos/big.mp4?partNumber=2&uploadId=up-1 503",
            "PUT /videos/big.mp4?partNumber=2&uploadId=up-1 open",
          ],
          {
            bytesPerSecond: 0,
            eta: null,
            loaded: 5 * MiB,
            percent: 99,
            total: 5 * MiB + 3,
          },
          {
            bytesPerSecond: 10,
            eta: 0.1,
            loaded: 5 * MiB + 2,
            percent: 99,
            total: 5 * MiB + 3,
          },
        ]);
      })
  );

  it.live(
    "keeps a file uploading at the bytes S3 holds through its backoff and the retry, so neither its bar nor the overall one drops",
    () =>
      Effect.gen(function* retryKeepsProgress() {
        yield* fakeTime;

        const backend = receiver(() => "hold");
        const uploader = videos().uploader({ retry: { attempts: 2 } });
        const { repeats, seen } = traced(uploader);

        uploader.add([video()]);
        yield* Effect.forkChild(run(uploader.upload));
        yield* poll(() => backend.sent.length === 1);
        backend.sent[0]?.reply(200, created("up-1"), {});
        yield* poll(() => backend.sent.length === 2);
        backend.sent[1]?.reply(200, "", { etag: '"etag-1"' });
        yield* poll(() => backend.sent.length === 3);
        yield* advance(100);
        backend.sent[2]?.progress(1);
        yield* advance(100);
        backend.sent[2]?.reply(
          503,
          s3Error("SlowDown", "Reduce your request rate"),
          {}
        );
        yield* quiet;
        yield* advance(1000);
        yield* poll(() => backend.sent.length === 4);
        yield* advance(100);
        backend.sent[3]?.progress(2);
        yield* advance(100);

        expect(repeats()).toBe(0);
        expect(seen).toStrictEqual([
          "idle - 0",
          "queued - 0",
          "uploading 0 0",
          `uploading ${5 * MiB} ${5 * MiB}`,
          `uploading ${5 * MiB + 1} ${5 * MiB + 1}`,
          `uploading ${5 * MiB} ${5 * MiB}`,
          `uploading ${5 * MiB + 2} ${5 * MiB + 2}`,
        ]);
      })
  );

  it.live(
    "keeps a resumed file uploading at the bytes it reached while onBeforeUpload runs, and goes on from the parts S3 holds",
    () =>
      Effect.gen(function* resumeKeepsProgress() {
        yield* fakeTime;

        const backend = receiver(() => "hold");
        const opened = gate<null>();
        let asked = 0;

        const uploader = videos().uploader({
          onBeforeUpload: () => {
            asked += 1;

            return asked === 1
              ? undefined
              : opened.promise.then((): undefined => {});
          },
        });

        const { repeats, seen } = traced(uploader);

        uploader.add([video()]);

        const id = uploader.getSnapshot().files[0]?.id ?? "";

        yield* Effect.forkChild(run(uploader.upload));
        yield* poll(() => backend.sent.length === 1);
        backend.sent[0]?.reply(200, created("up-1"), {});
        yield* poll(() => backend.sent.length === 2);
        backend.sent[1]?.reply(200, "", { etag: '"etag-1"' });
        yield* poll(() => backend.sent.length === 3);
        yield* advance(100);
        uploader.pause(id);
        uploader.resume(id);
        yield* poll(() => asked === 2);

        const waiting = seen.at(-1);

        opened.open(null);
        yield* poll(() => backend.sent.length === 4);
        yield* advance(100);
        backend.sent[3]?.progress(2);
        yield* advance(100);

        expect(repeats()).toBe(0);
        expect([waiting, seen]).toStrictEqual([
          `uploading ${5 * MiB} ${5 * MiB}`,
          [
            "idle - 0",
            "queued - 0",
            "uploading 0 0",
            `uploading ${5 * MiB} ${5 * MiB}`,
            `paused - ${5 * MiB}`,
            `uploading ${5 * MiB} ${5 * MiB}`,
            `uploading ${5 * MiB + 2} ${5 * MiB + 2}`,
          ],
        ]);
      })
  );

  it.live(
    "keeps uploading in parts when a retry finds the upload open, even if the multipart function now answers false",
    () =>
      Effect.gen(function* retryOpenUpload() {
        let inParts = true;

        const seen = serve((entry, index) =>
          index === 1
            ? new Response(s3Error("AccessDenied", "Access Denied"), {
                status: 403,
              })
            : s3Answer("up-1", entry)
        );

        const uploader = s3Upload({
          key: ({ file }) => `videos/${file.name}`,
          multipart: () => inParts,
          sign: presignedFor,
        }).uploader();

        uploader.add([video()]);
        const first = yield* run(uploader.upload);

        inParts = false;
        uploader.retry(first.failed[0]?.id);

        const retried = yield* run(uploader.upload);

        expect([
          retried.completed.map(({ result }) => result),
          seen.map(lineOf),
        ]).toStrictEqual([
          [{ key: "videos/big.mp4" }],
          [
            "POST /videos/big.mp4?uploads",
            "PUT /videos/big.mp4?partNumber=1&uploadId=up-1",
            "PUT /videos/big.mp4?partNumber=1&uploadId=up-1",
            "PUT /videos/big.mp4?partNumber=2&uploadId=up-1",
            "POST /videos/big.mp4?uploadId=up-1",
          ],
        ]);
      })
  );

  it.effect.each(["direct", "listener"] as const)(
    "aborts the canceled upload and opens a new one when retry(id) restarts the file, called %s",
    (via) =>
      Effect.gen(function* retryCanceledParts() {
        const backend = receiver(() => "hold");
        const uploader = videos().uploader();
        const answerOpen = answerer(backend);

        uploader.add([video()]);
        yield* Effect.forkChild(run(uploader.upload));
        yield* poll(() => backend.sent.length === 1);
        yield* answerOpen;
        yield* poll(() => backend.sent.length === 2);

        const id = uploader.getSnapshot().files[0]?.id ?? "";

        if (via === "listener") {
          const stop = uploader.subscribe(({ files: [file] }) => {
            if (file?.status === "canceled") {
              stop();
              uploader.retry(id);
            }
          });

          uploader.cancel(id);
        } else {
          uploader.cancel(id);
          uploader.retry(id);
        }

        yield* answerRounds(answerOpen);

        expect([
          sentLines(backend),
          uploader.getSnapshot().files.map(({ status }) => status),
        ]).toStrictEqual([restarted, ["complete"]]);
      })
  );

  it.effect(
    "opens the new upload only after the canceled one is aborted, when retry(id) restarts the file twice while the abort is pending",
    () =>
      Effect.gen(function* retryAfterAbort() {
        const backend = receiver(() => "hold");
        const abort = gate<null>();

        const uploader = s3Upload({
          key: ({ file }) => `videos/${file.name}`,
          multipart: true,
          sign: (request) =>
            request.operation === "abortMultipartUpload"
              ? abort.promise.then(() => presignedFor(request))
              : presignedFor(request),
        }).uploader();

        const answerOpen = answerer(backend);

        uploader.add([video()]);
        yield* Effect.forkChild(run(uploader.upload));
        yield* poll(() => backend.sent.length === 1);
        yield* answerOpen;
        yield* poll(() => backend.sent.length === 2);

        const id = uploader.getSnapshot().files[0]?.id ?? "";

        for (let restart = 0; restart < 2; restart += 1) {
          uploader.cancel(id);
          uploader.retry(id);
          yield* answerRounds(answerOpen);
        }

        const whileAborting = sentLines(backend);

        abort.open(null);
        yield* answerRounds(answerOpen);

        expect([
          whileAborting,
          sentLines(backend),
          uploader.getSnapshot().files.map(({ status }) => status),
        ]).toStrictEqual([restarted.slice(0, 2), restarted, ["complete"]]);
      })
  );

  it.live(
    "applies the stall timeout to parts but not to create or complete",
    () =>
      Effect.gen(function* stallParts() {
        yield* fakeTime;

        const backend = receiver(() => "hold");

        const uploader = videos({ timeout: 1000 }).uploader({
          retry: { attempts: 2 },
        });

        const answer = (index: number, text: string, etag: string | null) =>
          Effect.gen(function* answerRequest() {
            yield* poll(() => backend.sent.length > index);
            backend.sent[index]?.reply(
              200,
              text,
              etag === null ? {} : { etag }
            );
            yield* quiet;
          });

        uploader.add([video()]);
        yield* Effect.forkChild(run(uploader.upload));
        yield* poll(() => backend.sent.length === 1);
        yield* advance(5000);
        yield* answer(0, created("up-1"), null);
        yield* advance(1000);
        yield* advance(1000);
        yield* answer(2, "", '"etag-1"');
        yield* answer(3, "", '"etag-2"');
        yield* advance(5000);
        yield* answer(4, completed, null);

        expect([
          backend.sent.map((entry) => `${entry.method} ${entry.state()}`),
          uploader.getSnapshot().files.map(({ status }) => status),
        ]).toStrictEqual([
          ["POST 200", "PUT aborted", "PUT 200", "PUT 200", "POST 200"],
          ["complete"],
        ]);
      })
  );
});

const operationsFor = (
  multipart: boolean | ((file: File) => boolean) | undefined,
  files: readonly File[]
) =>
  Effect.gen(function* chooseOperations() {
    serve((entry) => s3Answer("up-1", entry));

    const signed: string[] = [];

    const options = {
      key: ({ file }: { readonly file: File }) => `videos/${file.name}`,
      sign: (request: S3Request) => {
        signed.push(`${request.operation} ${request.key}`);

        return presignedFor(request);
      },
    };

    const outcome = yield* run(
      s3Upload(multipart === undefined ? options : { ...options, multipart })
        .upload,
      files
    );

    return { failed: outcome.failed.map(({ error }) => error), signed };
  });

describe("s3Upload's multipart option", () => {
  it.effect.each([
    {
      expected: ["putObject videos/clip.mp4"],
      multipart: undefined,
      size: 100 * MiB,
    },
    {
      expected: [
        "createMultipartUpload videos/clip.mp4",
        ...Array.from({ length: 21 }, () => "uploadPart videos/clip.mp4"),
        "completeMultipartUpload videos/clip.mp4",
      ],
      multipart: undefined,
      size: 100 * MiB + 1,
    },
    {
      expected: ["putObject videos/clip.mp4"],
      multipart: false,
      size: 100 * MiB + 1,
    },
    {
      expected: [
        "createMultipartUpload videos/clip.mp4",
        "uploadPart videos/clip.mp4",
        "completeMultipartUpload videos/clip.mp4",
      ],
      multipart: true,
      size: 3,
    },
    { expected: ["putObject videos/clip.mp4"], multipart: true, size: 0 },
  ])(
    "signs $expected.0 first for $size bytes when multipart is $multipart",
    ({ expected, multipart, size }) =>
      Effect.gen(function* chooseBySize() {
        const result = yield* operationsFor(multipart, [
          new File([new Uint8Array(size)], "clip.mp4", { type: "video/mp4" }),
        ]);

        expect(result).toStrictEqual({ failed: [], signed: expected });
      })
  );

  it.effect("asks a multipart function about each file", () =>
    Effect.gen(function* chooseByFunction() {
      const result = yield* operationsFor(
        (file) => file.name.endsWith(".mp4"),
        [textFile("clip.mp4", "video/mp4"), textFile("note.txt", "text/plain")]
      );

      expect([result.failed, result.signed.toSorted()]).toStrictEqual([
        [],
        [
          "completeMultipartUpload videos/clip.mp4",
          "createMultipartUpload videos/clip.mp4",
          "putObject videos/note.txt",
          "uploadPart videos/clip.mp4",
        ],
      ]);
    })
  );

  it.effect.each([
    {
      detail: "it did not return a boolean",
      multipart: () => "yes",
    },
    {
      detail: "no rule for clips",
      multipart: () => {
        throw new Error("no rule for clips");
      },
    },
  ])(
    "fails the file with server, not retryable, and signs nothing when the multipart function answers: $detail",
    ({ detail, multipart }) =>
      Effect.gen(function* chooseBadly() {
        const result = yield* operationsFor(
          // @ts-expect-error -- the test passes a function a JavaScript caller could, which the types reject.
          multipart,
          [textFile("clip.mp4", "video/mp4")]
        );

        expect(result).toStrictEqual({
          failed: [
            {
              code: "server",
              detail: `sendwich/client could not choose how to upload clip.mp4 with the multipart option of s3Upload: ${detail}. Return true to upload the file in parts, or false to send it in one PUT.`,
              message: "This file could not be uploaded.",
              retryable: false,
            },
          ],
          signed: [],
        });
      })
  );
});
