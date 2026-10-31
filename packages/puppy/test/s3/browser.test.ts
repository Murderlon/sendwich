import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { s3Upload, signWithCredentials } from "puppy/client";
import { afterEach, vi } from "vitest";

import { objectUrl, presign } from "../../src/protocol/sigv4.js";
import { gate } from "../client/fixtures.js";

const endpoint = "http://localhost:9002/puppy";

const credentials = {
  accessKeyId: "puppyminio",
  expiration: "2100-01-01T00:00:00Z",
  secretAccessKey: "puppyminiosecret",
};

const signRequest = signWithCredentials({
  credentials: () => credentials,
  endpoint,
  region: "us-east-1",
});

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and these boundaries hand platform and signer Promises to Effect
afterEach(() => {
  vi.restoreAllMocks();
});

describe.skipIf(process.env.PUPPY_MINIO !== "1")(
  "s3Upload in Chromium on MinIO",
  () => {
    it.live.each([
      { multipart: false, name: "single.bin", size: 19 },
      { multipart: true, name: "multipart.bin", size: 11 * 1024 * 1024 },
    ])(
      "uploads $name through XHR with browser credentials and bucket CORS",
      ({ multipart, name, size }) =>
        Effect.gen(function* uploadFromPage() {
          const bytes = Uint8Array.from(
            { length: size },
            (_, index) => index % 251
          );

          const file = new File([bytes], name);
          const key = `u5/browser/${name}`;
          const fetched = vi.spyOn(globalThis, "fetch");
          const progress: number[] = [];
          const flushed = gate<null>();

          const uploader = s3Upload({
            key: () => key,
            multipart,
            sign: (request) =>
              request.operation === "completeMultipartUpload"
                ? flushed.promise.then(() => signRequest(request))
                : signRequest(request),
          }).uploader();

          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              flushed.open(null);
              uploader.destroy();
            })
          );
          uploader.subscribe(({ files }) => {
            for (const current of files) {
              if (current.status === "uploading") {
                progress.push(current.progress.loaded);

                if (current.progress.loaded === file.size) {
                  flushed.open(null);
                }
              }
            }
          });
          uploader.add([file]);

          const outcome = yield* Effect.promise(() => uploader.upload());

          expect(outcome.failed).toStrictEqual([]);
          expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
            { key, location: `${endpoint}/${key}` },
          ]);
          expect(
            uploader.getSnapshot().files.map((current) => current.status)
          ).toStrictEqual(["complete"]);
          expect(fetched).not.toHaveBeenCalled();

          if (multipart) {
            expect(Math.max(...progress)).toBe(file.size);

            const url = yield* presign(
              { ...credentials, region: "us-east-1" },
              {
                expiresIn: 60,
                method: "GET",
                url: objectUrl(new URL(endpoint), key),
              }
            );

            const response = yield* Effect.promise(() =>
              // @effect-diagnostics-next-line globalFetchInEffect:off -- the browser integration test reads the stored object through platform fetch
              fetch(url)
            );

            expect(response.status).toBe(200);

            const stored = new Uint8Array(
              yield* Effect.promise(() => response.arrayBuffer())
            );

            expect(stored.byteLength).toBe(file.size);
            expect(stored.every((byte, index) => byte === bytes[index])).toBe(
              true
            );
          }
        }).pipe(Effect.scoped),
      30_000
    );
  }
);
// oxlint-enable typescript/promise-function-async
