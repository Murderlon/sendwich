import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { tusUpload } from "puppy/client";
import { inject } from "vitest";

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

const endpointFor = (mode: "flaky" | "forbidden" | "ok" | "stall") =>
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
              "puppy/client cannot send the headers content-type, upload-offset from the headers option of tusUpload, because tus-js-client sets them on each request. Remove them from headers.",
            ],
          ],
          ...Array.from({ length: 2 }, () => [
            [
              "server",
              "puppy/client could not build the upload metadata from the metadata option of tusUpload: it did not return an object of string values whose keys are not empty and hold no space or comma. Return an object of metadata keys to string values.",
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
});
