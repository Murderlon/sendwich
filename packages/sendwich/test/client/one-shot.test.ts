import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { httpUpload } from "sendwich/client";
import type { Progress } from "sendwich/client";
import { vi } from "vitest";

import {
  advance,
  echo,
  endpoint,
  fakeTime,
  fileId,
  pngFile,
  poll,
  quiet,
  receiver,
  run,
} from "./fixtures.js";

const photos = () =>
  httpUpload({ accept: ["image/png"], maxSize: "1KB", url: endpoint });

describe("httpUpload(...).upload", () => {
  it.effect(
    "uploads a File and a DroppedFile, keeping the dropped path, and reports progress up to the whole batch",
    () =>
      Effect.gen(function* uploadOnce() {
        const backend = receiver();
        const progress: Progress[] = [];

        const a = pngFile("a.png");
        const b = pngFile("b.png");

        const result = yield* run(
          photos().upload,
          [{ file: a, relativePath: "trip/day-1/a.png" }, b],
          {
            onProgress: (event) => {
              progress.push(event);
            },
          }
        );

        expect(result).toStrictEqual({
          canceled: [],
          completed: ["a.png", "b.png"].map((name, index) => ({
            file: index === 0 ? a : b,
            id: fileId,
            meta: {},
            name,
            preview: null,
            relativePath: index === 0 ? "trip/day-1/a.png" : null,
            result: { name },
            size: 12,
            status: "complete",
            type: "image/png",
          })),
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
          canceled: [],
          completed: [],
          failed: [],
          rejections: [
            {
              file: big,
              id: fileId,
              maxSize: 1000,
              message: "big.png is 1,001 bytes. The limit is 1,000 bytes.",
              reason: "size",
              size: 1001,
            },
          ],
        });
        expect(backend.sent).toStrictEqual([]);
      })
  );

  it.effect(
    "resolves with the file canceled when the signal aborts mid-request",
    () =>
      Effect.gen(function* uploadAborted() {
        const controller = new AbortController();
        const signals: AbortSignal[] = [];

        vi.stubGlobal("fetch", (request: Request) => {
          signals.push(request.signal);
          controller.abort();

          return Promise.resolve(Response.json({}));
        });

        const outcome = yield* run(photos().upload, [pngFile()], {
          signal: controller.signal,
        });

        expect([
          outcome.canceled.map(({ name, status }) => [name, status]),
          outcome.completed,
          outcome.failed,
          signals.map((signal) => signal.aborted),
        ]).toStrictEqual([[["me.png", "canceled"]], [], [], [true]]);
      })
  );

  it.effect(
    "links each completed, failed and canceled entry to the File the caller passed, the dropped one's file included",
    () =>
      Effect.gen(function* linkInputs() {
        const controller = new AbortController();
        const a = pngFile("a.png");
        const b = pngFile("b.png");
        const c = pngFile("c.png");

        receiver((sent) => {
          if (sent.name === "a.png") {
            return echo(sent);
          }

          if (sent.name === "b.png") {
            return { body: { error: "not a photo" }, status: 415 };
          }

          controller.abort();

          return "hold";
        });

        const outcome = yield* run(
          photos().upload,
          [a, { file: b, relativePath: "trip/b.png" }, c],
          { concurrency: 1, signal: controller.signal }
        );

        expect([
          outcome.completed.map(({ file, name }) => [name, file === a]),
          outcome.failed.map(({ file, name }) => [name, file === b]),
          outcome.canceled.map(({ file, name }) => [name, file === c]),
        ]).toStrictEqual([
          [["a.png", true]],
          [["b.png", true]],
          [["c.png", true]],
        ]);
      })
  );

  it.effect(
    "keeps a file the backend stored in completed when the signal aborts a later one",
    () =>
      Effect.gen(function* uploadAbortedAfterOne() {
        const controller = new AbortController();

        const backend = receiver((sent) => {
          if (sent.name === "a.png") {
            return echo(sent);
          }

          controller.abort();

          return "hold";
        });

        const outcome = yield* run(
          photos().upload,
          [pngFile("a.png"), pngFile("b.png")],
          { concurrency: 1, signal: controller.signal }
        );

        expect([
          outcome.completed.map(({ name, result }) => [name, result]),
          outcome.canceled.map(({ name }) => name),
          backend.sent.map((sent) => [sent.name, sent.state()]),
        ]).toStrictEqual([
          [["a.png", { name: "a.png" }]],
          ["b.png"],
          [
            ["a.png", 200],
            ["b.png", "aborted"],
          ],
        ]);
      })
  );

  it.effect(
    "sends nothing and resolves with every file canceled when the signal aborted before the call",
    () =>
      Effect.gen(function* uploadAbortedBefore() {
        const backend = receiver();

        const outcome = yield* run(
          photos().upload,
          [pngFile("a.png"), pngFile("b.png")],
          { signal: AbortSignal.abort() }
        );

        expect([
          outcome.canceled.map(({ name }) => name),
          outcome.completed,
          outcome.failed,
          backend.sent,
        ]).toStrictEqual([["a.png", "b.png"], [], [], []]);
      })
  );

  it.effect(
    "cancels the response body when the signal aborts while it arrives",
    () =>
      Effect.gen(function* uploadAbortedMidBody() {
        const controller = new AbortController();
        const cancelled: unknown[] = [];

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

        const outcome = yield* run(photos().upload, [pngFile()], {
          signal: controller.signal,
        });

        expect([
          outcome.canceled.map(({ name }) => name),
          cancelled.length,
        ]).toStrictEqual([["me.png"], 1]);
      })
  );

  it.live(
    "reports the speed dropping to 0 while a file waits out its backoff, at the bytes it reached",
    () =>
      Effect.gen(function* speedInBackoff() {
        yield* fakeTime;

        const backend = receiver(() => "hold");
        const progress: Progress[] = [];

        yield* Effect.forkChild(
          run(
            httpUpload({ url: endpoint }).upload,
            [pngFile("big.png", new Uint8Array(2000))],
            {
              onProgress: (event) => {
                progress.push(event);
              },
              retry: { attempts: 2 },
            }
          )
        );

        yield* poll(() => backend.sent.length === 1);
        backend.sent[0]?.progress(500);
        yield* advance(100);
        backend.sent[0]?.drop();
        yield* quiet;

        expect(progress).toStrictEqual([
          {
            bytesPerSecond: 5000,
            eta: 0.3,
            loaded: 500,
            percent: 25,
            total: 2000,
          },
          {
            bytesPerSecond: 0,
            eta: null,
            loaded: 500,
            percent: 25,
            total: 2000,
          },
        ]);
      })
  );

  it.live(
    "retries a file the endpoint failed once when retry.attempts is 2, after the backoff",
    () =>
      Effect.gen(function* retryOnce() {
        yield* fakeTime;

        const backend = receiver((sent) =>
          backend.sent.indexOf(sent) === 0
            ? { body: { error: "busy" }, status: 503 }
            : echo(sent)
        );

        const done = yield* Effect.forkChild(
          run(photos().upload, [pngFile("a.png")], { retry: { attempts: 2 } })
        );

        yield* poll(() => backend.sent.length === 1);
        yield* advance(999);
        const backingOff = backend.log();

        yield* advance(1);

        const result = yield* Fiber.join(done);

        expect([
          backingOff,
          result.completed.map((file) => file.name),
          result.failed,
          backend.log(),
        ]).toStrictEqual([
          ["POST a.png 503"],
          ["a.png"],
          [],
          ["POST a.png 503", "POST a.png 200"],
        ]);
      })
  );

  it.effect("sends one file at a time when concurrency is 1", () =>
    Effect.gen(function* uploadInTurn() {
      const backend = receiver(() => "hold");
      const open: number[] = [];

      const done = yield* Effect.forkChild(
        run(photos().upload, [pngFile("a.png"), pngFile("b.png")], {
          concurrency: 1,
        })
      );

      for (const index of [0, 1]) {
        yield* poll(() => backend.sent.length === index + 1);
        yield* quiet;
        open.push(backend.open().length);
        backend.sent[index]?.respond(200, { name: backend.sent[index].name });
      }

      const result = yield* Fiber.join(done);

      expect([
        open,
        result.completed.map((file) => file.name),
        backend.log(),
      ]).toStrictEqual([
        [1, 1],
        ["a.png", "b.png"],
        ["POST a.png 200", "POST b.png 200"],
      ]);
    })
  );

  it.effect(
    "rejects with a TypeError naming the option when concurrency or retry.attempts is not a whole number of 1 or more, before any request",
    () =>
      Effect.gen(function* uploadInvalid() {
        const backend = receiver();

        const exits = yield* Effect.all(
          [{ concurrency: 0 }, { retry: { attempts: 1.5 } }].map((options) =>
            Effect.exit(run(photos().upload, [pngFile()], options))
          )
        );

        const [concurrency, attempts] = exits.map((exit) => {
          const failure = Exit.isFailure(exit)
            ? Cause.squash(exit.cause)
            : exit;

          return failure instanceof TypeError ? failure.message : failure;
        });

        expect([concurrency, attempts]).toStrictEqual([
          'sendwich upload options are not valid: concurrency is not a whole number of 1 or more. Pass how many files upload at once, such as 3.\n  at ["concurrency"]',
          'sendwich upload options are not valid: retry.attempts is not a whole number of 1 or more. Pass how many times to try each file, such as 3.\n  at ["retry"]["attempts"]',
        ]);
        expect(backend.sent).toStrictEqual([]);
      })
  );
});
