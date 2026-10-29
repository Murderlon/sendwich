import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { httpUpload } from "puppy/client";
import type { Progress } from "puppy/client";
import { vi } from "vitest";

import { endpoint, pngFile, receiver, run } from "./fixtures.js";

const photos = () =>
  httpUpload({ accept: ["image/png"], maxSize: "1KB", url: endpoint });

describe("httpUpload(...).upload", () => {
  it.effect(
    "uploads a File and a DroppedFile, keeping the dropped path, and reports progress up to the whole batch",
    () =>
      Effect.gen(function* uploadOnce() {
        const backend = receiver();
        const progress: Progress[] = [];

        const result = yield* run(
          photos().upload,
          [
            { file: pngFile("a.png"), relativePath: "trip/day-1/a.png" },
            pngFile("b.png"),
          ],
          {
            onProgress: (event) => {
              progress.push(event);
            },
          }
        );

        expect(result).toStrictEqual({
          completed: ["a.png", "b.png"].map((name, index) => ({
            id: `file-${index}`,
            key: null,
            meta: {},
            name,
            preview: null,
            ref: null,
            relativePath: index === 0 ? "trip/day-1/a.png" : null,
            result: { name },
            size: 12,
            status: "complete",
            type: "image/png",
            url: null,
          })),
          error: null,
          failed: [],
          rejections: [],
        });
        expect([
          progress.at(-1)?.loaded,
          progress.at(-1)?.percent,
        ]).toStrictEqual([24, 100]);
        expect(backend.log()).toStrictEqual([
          "POST a.png 200",
          "POST b.png 200",
        ]);
      })
  );

  it.effect(
    "rejects a file over maxSize with reason size before any request",
    () =>
      Effect.gen(function* uploadTooLarge() {
        const backend = receiver();
        const big = pngFile("big.png", new Uint8Array(1001).fill(1));

        const result = yield* run(photos().upload, [big]);

        expect(result).toStrictEqual({
          completed: [],
          error: null,
          failed: [],
          rejections: [
            {
              file: big,
              id: "file-0",
              maxSize: 1000,
              message: "big.png is 1001 bytes, over the limit of 1000 bytes.",
              reason: "size",
              size: 1001,
            },
          ],
        });
        expect(backend.sent).toStrictEqual([]);
      })
  );

  it.effect(
    "rejects with the caller's AbortError when the signal aborts mid-request",
    () =>
      Effect.gen(function* uploadAborted() {
        const controller = new AbortController();
        const signals: AbortSignal[] = [];

        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this fetch answers like the platform's
        vi.stubGlobal("fetch", (request: Request) => {
          signals.push(request.signal);
          controller.abort();

          return Promise.resolve(Response.json({}));
        });

        const exit = yield* Effect.exit(
          run(photos().upload, [pngFile()], { signal: controller.signal })
        );

        expect([
          Exit.isFailure(exit) && Cause.squash(exit.cause),
          signals.map((signal) => signal.aborted),
        ]).toMatchObject([{ name: "AbortError" }, [true]]);
      })
  );

  it.effect(
    "cancels the response body when the signal aborts while it arrives",
    () =>
      Effect.gen(function* uploadAbortedMidBody() {
        const controller = new AbortController();
        const cancelled: unknown[] = [];

        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this fetch answers like the platform's
        vi.stubGlobal("fetch", () =>
          Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                cancel: (reason) => {
                  cancelled.push(reason);
                },
                pull: () => {
                  controller.abort();
                },
                start: (body) => {
                  body.enqueue(new TextEncoder().encode("{"));
                },
              }),
              { status: 200 }
            )
          )
        );

        const exit = yield* Effect.exit(
          run(photos().upload, [pngFile()], { signal: controller.signal })
        );

        expect([
          Exit.isFailure(exit) && Cause.squash(exit.cause),
          cancelled.length,
        ]).toMatchObject([{ name: "AbortError" }, 1]);
      })
  );
});
