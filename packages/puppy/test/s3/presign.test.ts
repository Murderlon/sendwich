import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { sign } from "./backend.js";

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and these thunks hand fetch and response Promises to Effect
describe.skipIf(process.env.PUPPY_MINIO !== "1")("MinIO presigned URLs", () => {
  it.live.each(["test.txt", "folder/café puppy.txt"])(
    "PUTs bytes and GETs the same bytes at %s",
    (key) =>
      Effect.gen(function* roundTrip() {
        const putUrl = yield* sign("PUT", key);

        const put = yield* Effect.promise(() =>
          // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test sends a real request through the platform fetch
          fetch(putUrl, {
            body: Uint8Array.from([0, 1, 127, 128, 255]),
            method: "PUT",
          })
        );

        expect([
          put.status,
          yield* Effect.promise(() => put.text()),
        ]).toStrictEqual([200, ""]);

        const getUrl = yield* sign("GET", key, {
          "response-content-type": "text/plain; charset=utf-8",
        });

        const get = yield* Effect.promise(() =>
          // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test sends a real request through the platform fetch
          fetch(getUrl)
        );

        expect(get.status).toBe(200);
        expect(get.headers.get("content-type")).toBe(
          "text/plain; charset=utf-8"
        );

        const bytes = yield* Effect.promise(() => get.arrayBuffer());
        expect([...new Uint8Array(bytes)]).toStrictEqual([0, 1, 127, 128, 255]);
      })
  );
});
// oxlint-enable typescript/promise-function-async
