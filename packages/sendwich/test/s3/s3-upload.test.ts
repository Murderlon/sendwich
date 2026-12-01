import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { s3Upload, signWithCredentials } from "sendwich/client";

import { run } from "../client/fixtures.js";
import { assumeRole, sign, signRequest } from "./backend.js";

const minio = "http://localhost:9002/sendwich";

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

describe.skipIf(process.env.SENDWICH_MINIO !== "1")("s3Upload on MinIO", () => {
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
        [
          new File(["temporary sendwich"], "temporary.txt", {
            type: "text/plain",
          }),
        ]
      );

      expect(outcome.failed).toStrictEqual([]);
      expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
        { key: "u4/temporary.txt" },
      ]);
      expect(yield* stored("u4/temporary.txt")).toStrictEqual({
        body: "temporary sendwich",
        status: 200,
        type: "text/plain",
      });
    })
  );
  it.live(
    "upload() signs and PUTs a key with a space and a non-ASCII character, and MinIO stores the bytes there",
    () =>
      Effect.gen(function* uploadToMinio() {
        const outcome = yield* run(
          s3Upload({
            key: ({ file }) => `folder/${file.name}`,
            sign: signRequest,
          }).upload,
          [
            new File(["hello sendwich"], "café sendwich.txt", {
              type: "text/plain",
            }),
          ]
        );

        expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
          {
            key: "folder/café sendwich.txt",
          },
        ]);
        expect(yield* stored("folder/café sendwich.txt")).toStrictEqual({
          body: "hello sendwich",
          status: 200,
          type: "text/plain",
        });
      })
  );

  it.live(
    "fails forbidden with the S3 error code when the signature is wrong",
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
          outcome.failed.map(({ attempts, error }) => ({
            attempts,
            code: error.code,
            namesS3Code: error.detail.startsWith(
              `S3 refused the upload to ${minio}/u2/forged.txt with 403 SignatureDoesNotMatch.`
            ),
            retryable: error.retryable,
          }))
        ).toStrictEqual([
          {
            attempts: 1,
            code: "forbidden",
            namesS3Code: true,
            retryable: false,
          },
        ]);
        expect((yield* stored("u2/forged.txt")).status).toBe(404);
      })
  );
});
