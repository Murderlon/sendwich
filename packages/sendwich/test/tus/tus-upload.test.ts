import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { tusUpload } from "sendwich/client";
import type { NoMeta, TusResult, UploadFile } from "sendwich/client";
import { inject, vi } from "vitest";

import { run, until } from "../client/fixtures.js";

const Stored = Schema.Struct({
  aborted: Schema.Boolean,
  authorization: Schema.NullOr(Schema.String),
  length: Schema.Number,
  metadata: Schema.Record(Schema.String, Schema.String),
  offsets: Schema.Array(Schema.Number),
  received: Schema.String,
  url: Schema.String,
});

const Seen = Schema.Struct({
  posts: Schema.Number,
  uploads: Schema.Array(Stored),
});

const refusedDetail: unknown = expect.stringContaining(
  "refused the upload (status 403)"
);

const tinyFile = () => new File(["x"], "x.txt");

const endpointFor = (
  mode: "flaky" | "forbidden" | "hold" | "ok" | "pause" | "stall"
) =>
  Random.nextInt.pipe(
    Effect.map((scope) => `${inject("tusEndpoint")}/${scope}/${mode}/`)
  );

const seenAt = (endpoint: string) =>
  Effect.promise(() =>
    // @effect-diagnostics-next-line globalFetchInEffect:off -- the test reads what the fake tus server recorded through platform fetch
    fetch(endpoint).then((response) => response.text())
  ).pipe(
    Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Seen))),
    Effect.orDie
  );

const seenWhen = (
  endpoint: string,
  ready: (seen: typeof Seen.Type) => boolean
) =>
  seenAt(endpoint).pipe(
    Effect.repeat({ schedule: Schedule.spaced("20 millis"), until: ready })
  );

const completedAt = (endpoint: string, urls: readonly string[]) => {
  expect(urls).toHaveLength(1);
  expect(urls.every((url) => url.startsWith(endpoint))).toBe(true);
};

const digits = () =>
  new File(["0123456789"], "digits.txt", { lastModified: 1_700_000_000_000 });

const stalledAtFive = (endpoint: string) =>
  seenWhen(endpoint, ({ uploads }) =>
    uploads.some(({ offsets }) => offsets.length === 2)
  );

const abortedAt = (endpoint: string) =>
  seenWhen(endpoint, ({ uploads }) => uploads.every(({ aborted }) => aborted));

const askServer = (endpoint: string, query: "parked" | "release") =>
  Effect.promise(() =>
    // @effect-diagnostics-next-line globalFetchInEffect:off -- the test steers the fake tus server through platform fetch
    fetch(`${endpoint}?${query}`).then((response) => response.text())
  );

const headParked = (endpoint: string) =>
  askServer(endpoint, "parked").pipe(
    Effect.repeat({
      schedule: Schedule.spaced("20 millis"),
      until: (parked) => parked === "true",
    })
  );

const resumedOnce = (endpoint: string, url: string | undefined) => ({
  posts: 1,
  uploads: [
    {
      aborted: true,
      authorization: null,
      length: 10,
      metadata: { filename: "digits.txt" },
      offsets: [0, 5, 5],
      received: "0123456789",
      url: url ?? `no url at ${endpoint}`,
    },
  ],
});

const storedKeys = (endpoint: string) =>
  Object.keys(localStorage).filter(
    (key) => key.startsWith("tus::") && key.includes(endpoint)
  );

const urlsOf = (files: readonly UploadFile<TusResult, NoMeta>[]) =>
  files.flatMap((file) =>
    file.status === "complete" ? [file.result.url] : []
  );

describe("tusUpload in Chromium against a tus server", () => {
  it.live(
    "completes a file at the server's upload url with its bytes, the metadata from meta and the headers from input",
    () =>
      Effect.gen(function* uploadOne() {
        const endpoint = yield* endpointFor("ok");

        const file = new File(["hello tus"], "hello.txt", {
          type: "text/plain",
        });

        const { completed, failed } = yield* run(
          tusUpload<{ readonly album: string }, { readonly token: string }>({
            endpoint,
            headers: ({ input }) => ({
              authorization: `Bearer ${input.token}`,
            }),
            metadata: ({ meta }) => ({ album: meta.album ?? "none" }),
          }).upload,
          [file],
          { input: { token: "t-1" }, meta: () => ({ album: "summer" }) }
        );

        const urls = completed.map(({ result }) => result.url);

        expect(failed).toStrictEqual([]);
        completedAt(endpoint, urls);
        expect(yield* seenAt(endpoint)).toStrictEqual({
          posts: 1,
          uploads: [
            {
              aborted: false,
              authorization: "Bearer t-1",
              length: 9,
              metadata: {
                album: "summer",
                filename: "hello.txt",
                filetype: "text/plain",
              },
              offsets: [0],
              received: "hello tus",
              url: urls[0],
            },
          ],
        });
      })
  );

  it.live(
    "resumes from the server's offset when a PATCH fails partway, even when the metadata callback answers differently on each call",
    () =>
      Effect.gen(function* resumeAfterFailure() {
        const endpoint = yield* endpointFor("flaky");
        const calls: string[] = [];

        const { completed, failed } = yield* run(
          tusUpload({
            endpoint,
            metadata: () => {
              calls.push(`call ${calls.length + 1}`);

              return { call: calls.at(-1) ?? "" };
            },
          }).upload,
          [new File(["0123456789"], "digits.txt")]
        );

        const urls = completed.map(({ result }) => result.url);

        expect(failed).toStrictEqual([]);
        completedAt(endpoint, urls);
        expect(yield* seenAt(endpoint)).toStrictEqual({
          posts: 1,
          uploads: [
            {
              aborted: false,
              authorization: null,
              length: 10,
              metadata: { call: "call 1", filename: "digits.txt" },
              offsets: [0, 5],
              received: "0123456789",
              url: urls[0],
            },
          ],
        });
      }),
    10_000
  );

  it.live(
    "creates a new upload on retry when the file's meta changed, so the server stores the new metadata",
    () =>
      Effect.gen(function* retryWithNewMeta() {
        const endpoint = yield* endpointFor("flaky");

        const uploader = tusUpload<{ readonly album: string }>({
          endpoint,
          metadata: ({ meta }) => ({ album: meta.album ?? "none" }),
        }).uploader({
          meta: () => ({ album: "summer" }),
          retry: { attempts: 1 },
        });

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            uploader.destroy();
          })
        );

        uploader.add([new File(["0123456789"], "digits.txt")]);

        const { failed } = yield* Effect.promise(() => uploader.upload());
        const id = failed[0]?.id ?? "";

        uploader.setMeta(id, { album: "winter" });
        uploader.retry(id);

        const { files } = yield* until(uploader, (snapshot) =>
          snapshot.files.every(({ status }) => status === "complete")
        );

        const { posts, uploads } = yield* seenAt(endpoint);

        expect({
          completedAt: files.map((file) =>
            file.status === "complete" ? file.result.url : file.status
          ),
          posts,
          uploads: uploads.map(({ metadata, offsets, received }) => ({
            album: metadata.album,
            offsets,
            received,
          })),
        }).toStrictEqual({
          completedAt: [uploads[1]?.url],
          posts: 2,
          uploads: [
            { album: "summer", offsets: [0], received: "01234" },
            { album: "winter", offsets: [0], received: "0123456789" },
          ],
        });
      }).pipe(Effect.scoped)
  );

  it.live(
    "refuses headers tus-js-client sets and metadata keys tus cannot carry before any request",
    () =>
      Effect.gen(function* refuseAtBoundary() {
        const endpoint = yield* endpointFor("ok");

        const results = yield* Effect.all([
          run(
            tusUpload({
              endpoint,
              headers: {
                "Content-Type": "application/json",
                "Upload-Offset": "0",
              },
            }).upload,
            [tinyFile()]
          ),
          run(
            tusUpload({
              endpoint,
              metadata: () => ({ "department,region": "east" }),
            }).upload,
            [tinyFile()]
          ),
          run(
            tusUpload({ endpoint, metadata: () => ({ "two words": "x" }) })
              .upload,
            [tinyFile()]
          ),
        ]);

        expect(
          results.map(({ failed }) =>
            failed.map(({ error }) => [error.code, error.detail])
          )
        ).toStrictEqual([
          [
            [
              "server",
              "sendwich/client cannot send the headers content-type, upload-offset from the headers option of tusUpload, because tus-js-client sets them on each request. Remove them from headers.",
            ],
          ],
          ...Array.from({ length: 2 }, () => [
            [
              "server",
              "sendwich/client could not build the upload metadata from the metadata option of tusUpload: it did not return an object of string values whose keys are not empty and hold no space or comma. Return an object of metadata keys to string values.",
            ],
          ]),
        ]);
        expect(yield* seenAt(endpoint)).toStrictEqual({
          posts: 0,
          uploads: [],
        });
      })
  );

  it.live(
    "fails a file the server refuses to create as forbidden without retrying",
    () =>
      Effect.gen(function* refuseCreation() {
        const endpoint = yield* endpointFor("forbidden");

        const { completed, failed } = yield* run(
          tusUpload({ endpoint }).upload,
          [new File(["secret"], "secret.txt")]
        );

        expect(completed).toStrictEqual([]);
        expect(
          failed.map(({ attempts, error }) => ({ attempts, error }))
        ).toStrictEqual([
          {
            attempts: 1,
            error: {
              code: "forbidden",
              data: { reason: "no uploads here" },
              detail: refusedDetail,
              message: "You are not allowed to upload this file.",
              retryable: false,
            },
          },
        ]);
        expect(yield* seenAt(endpoint)).toStrictEqual({
          posts: 1,
          uploads: [],
        });
      })
  );

  it.live(
    "pauses a file mid-upload, frees the PATCH, and resumes with a PATCH at the offset the server holds",
    () =>
      Effect.gen(function* pauseAndResume() {
        const endpoint = yield* endpointFor("pause");
        const uploader = tusUpload({ chunkSize: 5, endpoint }).uploader();

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            uploader.destroy();
          })
        );

        uploader.add([digits()]);

        const id = uploader.getSnapshot().files[0]?.id ?? "";
        const outcome = uploader.upload();

        yield* stalledAtFive(endpoint);
        uploader.pause(id);

        const { files, resumable, status } = uploader.getSnapshot();

        yield* abortedAt(endpoint);
        uploader.resume(id);

        const { completed, failed } = yield* Effect.promise(() => outcome);

        expect({
          completed: completed.map(({ name }) => name),
          failed,
          paused: [files.map((file) => file.status), status, resumable],
        }).toStrictEqual({
          completed: ["digits.txt"],
          failed: [],
          paused: [["paused"], "paused", true],
        });
        expect(yield* seenAt(endpoint)).toStrictEqual(
          resumedOnce(endpoint, completed[0]?.result.url)
        );
      }).pipe(Effect.scoped)
  );

  it.live(
    "counts only the bytes sent since a resume toward its speed, not the offset the server already held",
    () =>
      Effect.gen(function* resumedRate() {
        const endpoint = yield* endpointFor("hold");
        const uploader = tusUpload({ chunkSize: 5, endpoint }).uploader();

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            vi.useRealTimers();
            uploader.destroy();
          })
        );

        uploader.add([digits()]);

        const id = uploader.getSnapshot().files[0]?.id ?? "";

        void uploader.upload();
        yield* stalledAtFive(endpoint);
        uploader.pause(id);
        yield* abortedAt(endpoint);

        vi.useFakeTimers({ toFake: ["Date"] });
        uploader.resume(id);
        yield* headParked(endpoint);
        vi.setSystemTime((yield* Clock.currentTimeMillis) + 1000);
        yield* askServer(endpoint, "release");

        const progressOf = () => {
          const [file] = uploader.getSnapshot().files;

          return file?.status === "uploading" ? file.progress : null;
        };

        yield* Effect.repeat(Effect.sleep("20 millis"), {
          until: () => progressOf()?.loaded === 10,
        });

        expect(progressOf()).toStrictEqual({
          bytesPerSecond: 5,
          eta: 0,
          loaded: 10,
          percent: 100,
          total: 10,
        });
      }).pipe(Effect.scoped)
  );

  it.live(
    "resumes a canceled file at the server's offset when it is retried, since cancel keeps the partial upload",
    () =>
      Effect.gen(function* cancelThenRetry() {
        const endpoint = yield* endpointFor("pause");
        const uploader = tusUpload({ chunkSize: 5, endpoint }).uploader();

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            uploader.destroy();
          })
        );

        uploader.add([digits()]);

        const id = uploader.getSnapshot().files[0]?.id ?? "";
        const outcome = uploader.upload();

        yield* stalledAtFive(endpoint);
        uploader.cancel(id);

        const { canceled } = yield* Effect.promise(() => outcome);

        yield* abortedAt(endpoint);
        uploader.retry(id);

        const { files } = yield* until(uploader, (snapshot) =>
          snapshot.files.every((file) => file.status === "complete")
        );

        expect(canceled.map(({ name }) => name)).toStrictEqual(["digits.txt"]);
        expect(yield* seenAt(endpoint)).toStrictEqual(
          resumedOnce(endpoint, urlsOf(files)[0])
        );
      }).pipe(Effect.scoped)
  );

  it.live(
    "resumes after a reload from the upload localStorage kept for the same file, and drops that entry once the upload succeeds",
    () =>
      Effect.gen(function* resumeAfterReload() {
        const endpoint = yield* endpointFor("pause");
        const before = tusUpload({ chunkSize: 5, endpoint }).uploader();

        before.add([digits()]);

        const gone = before.upload();

        yield* stalledAtFive(endpoint);
        before.destroy();
        yield* Effect.promise(() => gone);
        yield* abortedAt(endpoint);

        const kept = storedKeys(endpoint);
        const after = tusUpload({ chunkSize: 5, endpoint }).uploader();

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            after.destroy();
          })
        );

        after.add([digits()]);

        const { completed } = yield* Effect.promise(() => after.upload());

        expect({
          completed: completed.map(({ name }) => name),
          kept: kept.length,
          left: storedKeys(endpoint),
        }).toStrictEqual({ completed: ["digits.txt"], kept: 1, left: [] });
        expect(yield* seenAt(endpoint)).toStrictEqual(
          resumedOnce(endpoint, completed[0]?.result.url)
        );
      }).pipe(Effect.scoped)
  );

  it.live("aborts the in-flight PATCH when the file is canceled", () =>
    Effect.gen(function* cancelUpload() {
      const endpoint = yield* endpointFor("stall");
      const uploader = tusUpload({ endpoint }).uploader();

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          uploader.destroy();
        })
      );

      uploader.add([new File(["never arrives"], "stuck.txt")]);

      const outcome = uploader.upload();

      yield* seenWhen(endpoint, ({ uploads }) =>
        uploads.some(({ offsets }) => offsets.length === 1)
      );

      uploader.cancel();

      const { uploads } = yield* seenWhen(endpoint, (seen) =>
        seen.uploads.every(({ aborted }) => aborted)
      );

      expect(
        uploads.map(({ aborted, offsets }) => ({ aborted, offsets }))
      ).toStrictEqual([{ aborted: true, offsets: [0] }]);

      const { canceled, completed, failed } = yield* Effect.promise(
        () => outcome
      );

      expect({
        canceled: canceled.map(({ name }) => name),
        completed,
        failed,
      }).toStrictEqual({ canceled: ["stuck.txt"], completed: [], failed: [] });
    }).pipe(Effect.scoped)
  );

  it.live(
    "starts a new upload for a different file with the name, type, size and modified time of a stored one, so the bytes never mix",
    () =>
      Effect.gen(function* refuseLookalike() {
        const endpoint = yield* endpointFor("pause");
        const before = tusUpload({ chunkSize: 5, endpoint }).uploader();

        before.add([digits()]);

        const gone = before.upload();

        yield* stalledAtFive(endpoint);
        before.destroy();
        yield* Effect.promise(() => gone);
        yield* abortedAt(endpoint);

        const after = tusUpload({ chunkSize: 5, endpoint }).uploader();

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            after.destroy();
          })
        );

        after.add([
          new File(["9876543210"], "digits.txt", {
            lastModified: digits().lastModified,
          }),
        ]);

        const { completed } = yield* Effect.promise(() => after.upload());
        const { posts, uploads } = yield* seenAt(endpoint);

        expect({
          completed: completed.map(({ name }) => name),
          posts,
          received: uploads.map(({ received }) => received),
        }).toStrictEqual({
          completed: ["digits.txt"],
          posts: 2,
          received: ["01234", "9876543210"],
        });
      }).pipe(Effect.scoped)
  );

  it.live(
    "uploads the file when localStorage refuses to store its upload url",
    () =>
      Effect.gen(function* storageFull() {
        const endpoint = yield* endpointFor("ok");

        const setItem = vi
          .spyOn(Storage.prototype, "setItem")
          .mockImplementation(() => {
            throw new DOMException("The quota is full.", "QuotaExceededError");
          });

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            setItem.mockRestore();
          })
        );

        const { completed, failed } = yield* run(
          tusUpload({ chunkSize: 5, endpoint }).upload,
          [digits()]
        );

        const { posts, uploads } = yield* seenAt(endpoint);

        expect({
          completed: completed.map(({ name }) => name),
          failed,
          posts,
          received: uploads.map(({ received }) => received),
        }).toStrictEqual({
          completed: ["digits.txt"],
          failed: [],
          posts: 1,
          received: ["0123456789"],
        });
      }).pipe(Effect.scoped)
  );
});

describe("tusUpload options", () => {
  it.each([
    [
      { endpoint: "" },
      'sendwich tusUpload options are not valid: endpoint is not a non-empty string. Pass the URL of the tus server, such as "https://tus.example.com/files/".\n  at ["endpoint"]',
    ],
    [
      { chunkSize: 0, endpoint: "https://tus.example.com/files/" },
      'sendwich tusUpload options are not valid: chunkSize is not a whole number of 1 or more. Pass the bytes each PATCH request sends, such as 5000000.\n  at ["chunkSize"]',
    ],
    [
      {
        endpoint: "https://tus.example.com/files/",
        metadata: { album: "trip" },
      },
      'sendwich tusUpload options are not valid: metadata is not a function. Pass a function that returns the upload metadata of each file.\n  at ["metadata"]',
    ],
    [
      { endpoint: "https://tus.example.com/files/", headers: 1 },
      'sendwich tusUpload options are not valid: headers is not an object or a function. Pass an object of header names to string values, or a function that returns one.\n  at ["headers"]',
    ],
    [
      { endpoint: "https://tus.example.com/files/", maxSize: "4 MB" },
      'sendwich tusUpload options are not valid: "4 MB" is not a size. Write digits and then one of B, KB, MB, GB, KiB, MiB and GiB with no space between, such as "4MB" or "1.5GiB", or a byte count such as 4000000.\n  at ["maxSize"]',
    ],
  ])("throws a TypeError at construction for %j", (options, message) => {
    // @ts-expect-error -- the test passes options a JavaScript caller could, which the types reject.
    expect(() => tusUpload(options)).toThrow(new TypeError(message));
  });
});
