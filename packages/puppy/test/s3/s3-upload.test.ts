import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { s3Upload, signWithCredentials } from "puppy/client";

import { run } from "../client/fixtures.js";
import { assumeRole, sign, signRequest } from "./backend.js";

const minio = "http://localhost:9002/puppy";

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and these thunks hand fetch's and the response's Promises to Effect and to s3Upload
const stored = (key: string) =>
  Effect.gen(function* readBack() {
    const url = yield* sign("GET", key);

    const response = yield* Effect.promise(() =>
      // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test reads the object back through the platform fetch
      fetch(url)
    );

    return {
      body: yield* Effect.promise(() => response.text()),
      status: response.status,
      type: response.headers.get("content-type"),
    };
  });

describe.skipIf(process.env.PUPPY_MINIO !== "1")("s3Upload on MinIO", () => {
  it.live("uploads with temporary credentials from STS AssumeRole", () =>
    Effect.gen(function* uploadWithCredentials() {
      const credentials = yield* assumeRole;

      const outcome = yield* run(
        s3Upload({
          key: () => "u4/temporary.txt",
          sign: signWithCredentials({
            credentials: () => credentials,
            endpoint: minio,
            region: "us-east-1",
          }),
        }).upload,
        [new File(["temporary puppy"], "temporary.txt", { type: "text/plain" })]
      );

      expect(outcome.failed).toStrictEqual([]);
      expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
        { key: "u4/temporary.txt", location: `${minio}/u4/temporary.txt` },
      ]);
      expect(yield* stored("u4/temporary.txt")).toStrictEqual({
        body: "temporary puppy",
        status: 200,
        type: "text/plain",
      });
    })
  );
  it.live(
    "upload() PUTs the bytes at the key with the file's type, and resolves with the key and location",
    () =>
      Effect.gen(function* uploadToMinio() {
        const outcome = yield* run(
          s3Upload({
            key: ({ file }) => `u2/one-shot/${file.name}`,
            sign: signRequest,
          }).upload,
          [new File(["hello puppy"], "café note.txt", { type: "text/plain" })]
        );

        expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
          {
            key: "u2/one-shot/café note.txt",
            location: `${minio}/u2/one-shot/caf%C3%A9%20note.txt`,
          },
        ]);
        expect(yield* stored("u2/one-shot/café note.txt")).toStrictEqual({
          body: "hello puppy",
          status: 200,
          type: "text/plain",
        });
      })
  );

  it.live(
    "uploader() completes a file under the default key, typed application/octet-stream when the file has no type",
    () =>
      Effect.gen(function* uploadWithUploader() {
        const uploader = s3Upload({ sign: signRequest }).uploader();

        uploader.add([new File(["raw bytes"], "blob.bin")]);
        const { completed } = yield* run(uploader.upload);
        const key = completed.at(0)?.result.key ?? "";

        expect(key).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/blob\.bin$/u
        );
        expect(yield* stored(key)).toStrictEqual({
          body: "raw bytes",
          status: 200,
          type: "application/octet-stream",
        });
      })
  );

  it.live(
    "fails forbidden with MinIO's reason when the signature is wrong",
    () =>
      Effect.gen(function* uploadForged() {
        const outcome = yield* run(
          s3Upload({
            key: () => "u2/forged.txt",
            sign: (request) =>
              signRequest(request).then(({ url }) => ({
                url: url.replace(
                  /X-Amz-Signature=[0-9a-f]+/u,
                  `X-Amz-Signature=${"0".repeat(64)}`
                ),
              })),
          }).upload,
          [new File(["nope"], "forged.txt", { type: "text/plain" })]
        );

        expect(
          outcome.failed.map(({ attempts, error }) => [
            attempts,
            error.code,
            error.message,
            error.retryable,
          ])
        ).toStrictEqual([
          [
            1,
            "forbidden",
            `S3 refused the upload to ${minio}/u2/forged.txt with 403 SignatureDoesNotMatch. The request signature we calculated does not match the signature you provided. Check your key and signing method. Check that the sign option signs putObject (a PUT of the key) with the headers it returns, using current credentials that may write to the bucket.`,
            false,
          ],
        ]);
        expect((yield* stored("u2/forged.txt")).status).toBe(404);
      })
  );
});
// oxlint-enable typescript/promise-function-async
