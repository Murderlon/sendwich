import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { s3Upload } from "puppy/client";
import type { S3Request, S3SignedRequest } from "puppy/client";

import { gate, run } from "../client/fixtures.js";
import { sign, signRequest } from "./backend.js";

const minio = "http://localhost:9002/puppy";

const MiB = 1024 * 1024;

const patterned = (size: number) => {
  const bytes = new Uint8Array(size);

  for (let index = 0; index < size; index += 1) {
    bytes[index] = index % 251;
  }

  return bytes;
};

const clip = (size = 11 * MiB) =>
  new File([patterned(size)], "clip.mp4", { type: "video/mp4" });

const stepOf = (request: S3Request) =>
  request.operation === "uploadPart"
    ? `uploadPart ${request.partNumber}`
    : request.operation;

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and these thunks hand fetch's and the response's Promises to Effect and to s3Upload
const stored = (key: string) =>
  Effect.gen(function* readBack() {
    const url = yield* sign("GET", key);

    const response = yield* Effect.promise(() =>
      // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test reads the object back through the platform fetch
      fetch(url)
    );

    const bytes = new Uint8Array(
      yield* Effect.promise(() => response.arrayBuffer())
    );

    return {
      same: Buffer.from(bytes).equals(Buffer.from(patterned(11 * MiB))),
      status: response.status,
      type: response.headers.get("content-type"),
    };
  });

const inProgress = (prefix: string) =>
  Effect.gen(function* listUploads() {
    const url = yield* sign("GET", "", { prefix, uploads: "" });

    const response = yield* Effect.promise(() =>
      // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test lists the bucket's multipart uploads through the platform fetch
      fetch(url)
    );

    const text = yield* Effect.promise(() => response.text());

    return Array.from(
      text.matchAll(/<Upload>.*?<Key>(?<key>[^<]+)<\/Key>/gsu),
      ({ groups }) => groups?.key
    );
  });

describe.skipIf(process.env.PUPPY_MINIO !== "1")(
  "s3Upload multipart on MinIO",
  () => {
    it.live(
      "uploads an 11 MiB file in three parts and stores the same bytes with the file's type",
      () =>
        Effect.gen(function* uploadInParts() {
          const steps: string[] = [];

          const outcome = yield* run(
            s3Upload({
              key: () => "u3/round-trip.mp4",
              multipart: true,
              sign: (request) => {
                steps.push(stepOf(request));

                return signRequest(request);
              },
            }).upload,
            [clip()]
          );

          expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
            {
              key: "u3/round-trip.mp4",
              location: `${minio}/u3/round-trip.mp4`,
            },
          ]);
          expect(steps).toStrictEqual([
            "createMultipartUpload",
            "uploadPart 1",
            "uploadPart 2",
            "uploadPart 3",
            "completeMultipartUpload",
          ]);
          expect(yield* stored("u3/round-trip.mp4")).toStrictEqual({
            same: true,
            status: 200,
            type: "video/mp4",
          });
          expect(yield* inProgress("u3/round-trip.mp4")).toStrictEqual([]);
        }),
      30_000
    );

    it.live(
      "fails forbidden when one part's signature is forged, then retry(id) resumes from that part",
      () =>
        Effect.gen(function* resumeAfterForgery() {
          const steps: string[] = [];
          let forged = false;

          const uploader = s3Upload({
            key: () => "u3/forged-part.mp4",
            multipart: true,
            sign: (request) => {
              steps.push(stepOf(request));

              return signRequest(request).then(({ url }) => {
                const forge =
                  !forged &&
                  request.operation === "uploadPart" &&
                  request.partNumber === 2;

                forged ||= forge;

                return {
                  url: forge
                    ? url.replace(
                        /X-Amz-Signature=[0-9a-f]+/u,
                        `X-Amz-Signature=${"0".repeat(64)}`
                      )
                    : url,
                };
              });
            },
          }).uploader();

          uploader.add([clip()]);

          const first = yield* run(uploader.upload);

          uploader.retry(first.failed[0]?.id);

          const second = yield* run(uploader.upload);

          expect([
            first.failed.map(({ attempts, error }) => [
              attempts,
              error.code,
              error.retryable,
            ]),
            second.completed.map(({ result }) => result.key),
            steps,
          ]).toStrictEqual([
            [[1, "forbidden", false]],
            ["u3/forged-part.mp4"],
            [
              "createMultipartUpload",
              "uploadPart 1",
              "uploadPart 2",
              "uploadPart 2",
              "uploadPart 3",
              "completeMultipartUpload",
            ],
          ]);
          expect(yield* stored("u3/forged-part.mp4")).toStrictEqual({
            same: true,
            status: 200,
            type: "video/mp4",
          });
        }),
      30_000
    );

    it.live(
      "aborts the multipart upload when the file is canceled mid-upload",
      () =>
        Effect.gen(function* cancelInParts() {
          const steps: string[] = [];
          const reached = gate<string>();
          const held = gate<S3SignedRequest>();

          const uploader = s3Upload({
            key: () => "u3/canceled.mp4",
            multipart: true,
            sign: (request) => {
              steps.push(stepOf(request));

              if (
                request.operation === "uploadPart" &&
                request.partNumber === 2
              ) {
                reached.open(request.operation);

                return held.promise;
              }

              return signRequest(request);
            },
          }).uploader();

          uploader.add([clip()]);
          yield* Effect.forkChild(run(uploader.upload));
          yield* Effect.promise(() => reached.promise);

          const during = yield* inProgress("u3/canceled.mp4");

          uploader.cancel(uploader.getSnapshot().files[0]?.id);

          const after = yield* inProgress("u3/canceled.mp4").pipe(
            Effect.repeat({
              schedule: Schedule.spaced("50 millis"),
              until: (keys) => keys.length === 0,
            })
          );

          expect([during, after, steps]).toStrictEqual([
            ["u3/canceled.mp4"],
            [],
            [
              "createMultipartUpload",
              "uploadPart 1",
              "uploadPart 2",
              "abortMultipartUpload",
            ],
          ]);
        }),
      30_000
    );
  }
);
// oxlint-enable typescript/promise-function-async
