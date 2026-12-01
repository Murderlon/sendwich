import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { constVoid } from "effect/Function";
import { httpUpload } from "sendwich/client";
import type {
  FailedFile,
  NoMeta,
  Uploader,
  UploaderOptions,
} from "sendwich/client";
import { vi } from "vitest";

import {
  advance,
  echo,
  endpoint,
  fakeTime,
  fileId,
  gate,
  jpeg,
  png,
  pngFile,
  poll,
  quiet,
  receiver,
  rethrown,
  run,
  textFile,
  until,
} from "./fixtures.js";

interface Caption {
  readonly caption?: string;
}

interface Album {
  readonly album: string;
}

const limits = {
  accept: ["image/png"],
  maxSize: "1KB",
  messages: {
    size: ({
      file,
      maxSize,
    }: {
      readonly file: File;
      readonly maxSize: number;
    }) => `${file.name} is too big. Pick a photo under ${maxSize / 1000} KB.`,
  },
  url: endpoint,
} as const;

const gallery = () =>
  httpUpload<unknown, Caption>({
    ...limits,
    fields: ({ meta }) =>
      meta.caption === undefined ? {} : { caption: meta.caption },
    maxFiles: 3,
  });

const refuse = () => false as const;

const failedRows = (files: readonly FailedFile<unknown>[]) =>
  files.map(({ attempts, error, name, status }) => [
    name,
    status,
    attempts,
    error,
  ]);

const named = (
  files: readonly { readonly name: string; readonly status: string }[]
) => files.map(({ name, status }) => ({ name, status }));

const photo = (name: string) =>
  new File([png], name, { lastModified: 1, type: "image/png" });

const backingOff = ({
  files: [file],
}: ReturnType<Uploader<unknown, unknown>["getSnapshot"]>) =>
  file?.status === "uploading" &&
  file.progress.loaded > 0 &&
  file.progress.bytesPerSecond === 0;

const resendAfterBackoff = (
  failFirst: (
    uploader: Uploader<unknown, unknown>,
    answer: () => void
  ) => Effect.Effect<void>
) =>
  Effect.gen(function* backoffEnds() {
    yield* fakeTime;

    const backend = receiver(() => "hold");

    const uploader = httpUpload({ url: endpoint }).uploader({
      retry: { attempts: 2 },
    });

    uploader.add([pngFile("a.png")]);

    const sending = yield* Effect.forkChild(run(uploader.upload));

    yield* poll(() => backend.sent.length === 1);
    backend.sent[0]?.progress(100);
    yield* advance(100);
    yield* failFirst(uploader, () => {
      backend.sent[0]?.respond(503, { message: "busy" });
    });
    yield* quiet;
    yield* advance(60_000);

    const resent = uploader.getSnapshot().files.map(({ status }) => status);

    backend.sent[1]?.respond(200, { name: "a.png" });

    const result = yield* backend.sent.length === 2
      ? Fiber.join(sending)
      : Effect.succeed(null);

    expect({
      completed: result?.completed.map(({ name }) => name) ?? null,
      log: backend.log(),
      resent,
    }).toStrictEqual({
      completed: ["a.png"],
      log: ["POST a.png 503", "POST a.png 200"],
      resent: ["uploading"],
    });
  });

describe("httpUpload(...).uploader", () => {
  it.effect(
    "lists a file added from a listener before the upload() or reset() called after it",
    () =>
      Effect.gen(function* reentrantAdds() {
        const backend = receiver();
        const sender = httpUpload({ url: endpoint }).uploader();
        const resetter = httpUpload({ url: endpoint }).uploader();
        const uploads: ReturnType<typeof sender.upload>[] = [];

        const once = (uploader: typeof sender, then: () => void) => {
          const stop = uploader.subscribe(({ files }) => {
            if (files.length === 1 && files[0]?.status === "idle") {
              stop();
              uploader.add([textFile("b.txt", "text/plain")]);
              then();
            }
          });
        };

        once(sender, () => {
          uploads.push(sender.upload());
        });
        sender.add([textFile("a.txt", "text/plain")]);
        yield* poll(() => sender.getSnapshot().files.length === 2);

        const results = yield* run(() => Promise.all(uploads));

        once(resetter, () => {
          resetter.reset();
        });
        resetter.add([textFile("c.txt", "text/plain")]);
        yield* quiet;

        expect({
          completed: results.map(({ completed }) => named(completed)),
          resetter: named(resetter.getSnapshot().files),
          sent: backend.sent.map(({ name }) => name),
        }).toStrictEqual({
          completed: [
            [
              { name: "a.txt", status: "complete" },
              { name: "b.txt", status: "complete" },
            ],
          ],
          resetter: [],
          sent: ["a.txt", "b.txt"],
        });
      })
  );

  it.effect(
    "reads status error while a file failed, success once every file left is stored, idle with a file waiting, and idle after cancel-all",
    () =>
      Effect.gen(function* statusReads() {
        receiver((sent) =>
          sent.name === "bad.png" ? { body: {}, status: 415 } : echo(sent)
        );

        const uploader = gallery().uploader();
        const statuses: string[] = [];

        uploader.subscribe(({ status }) => {
          if (statuses.at(-1) !== status) {
            statuses.push(status);
          }
        });

        uploader.add([pngFile("a.png"), pngFile("bad.png")]);
        yield* run(uploader.upload);

        uploader.remove(uploader.getSnapshot().failed[0]?.id ?? "");
        uploader.add([pngFile("c.png")]);
        yield* until(uploader, ({ files }) => files.length === 2);

        const held = gallery().uploader();

        receiver(() => "hold");
        held.add([pngFile("d.png")]);

        const pending = held.upload();

        yield* until(held, ({ status }) => status === "uploading");
        held.cancel();
        yield* run(() => pending);

        expect([statuses, held.getSnapshot().status]).toStrictEqual([
          ["idle", "uploading", "error", "success", "idle"],
          "idle",
        ]);
      })
  );

  it.effect(
    "shows listeners a file that finished its transform as idle before the waiting upload() queues it",
    () =>
      Effect.gen(function* idleBeforeQueued() {
        receiver();
        const transformed = gate<File>();
        const seen: string[] = [];

        const uploader = gallery().uploader({
          transform: () => transformed.promise,
        });

        uploader.subscribe(({ files }) => {
          const status = files[0]?.status ?? "none";

          if (seen.at(-1) !== status) {
            seen.push(status);
          }
        });

        uploader.add([pngFile("a.png")]);

        const uploading = yield* Effect.forkChild(run(uploader.upload));

        yield* quiet;
        transformed.open(pngFile("a.png"));

        const result = yield* Fiber.join(uploading);

        expect([seen, result.completed.map(({ name }) => name)]).toStrictEqual([
          ["preparing", "idle", "queued", "uploading", "complete"],
          ["a.png"],
        ]);
      })
  );

  it.effect(
    "resolves upload() with the completed file when a listener resets the uploader as it reports success",
    () =>
      Effect.gen(function* resetOnSuccess() {
        receiver();

        const uploader = gallery().uploader();

        uploader.subscribe(({ status }) => {
          if (status === "success") {
            uploader.reset();
          }
        });

        uploader.add([pngFile("a.png")]);

        const result = yield* run(uploader.upload);

        expect([
          result.completed.map(({ name, result: answer }) => [name, answer]),
          uploader.getSnapshot().files,
        ]).toStrictEqual([[["a.png", { name: "a.png" }]], []]);
      })
  );

  it.effect(
    "sends nothing for a file a listener cancels as it is queued, when another listener sets its meta as its transform finishes",
    () =>
      Effect.gen(function* cancelQueuedAfterTransform() {
        const backend = receiver();
        const transformed = gate<File>();
        let captioned = false;

        const uploader = gallery().uploader({
          transform: () => transformed.promise,
        });

        uploader.subscribe(({ files: [file] }) => {
          if (file?.status === "idle" && !captioned) {
            captioned = true;
            uploader.setMeta(file.id, { caption: "Beach" });
          }
        });

        uploader.subscribe(({ files: [file] }) => {
          if (file?.status === "queued") {
            uploader.cancel(file.id);
          }
        });

        uploader.add([pngFile("a.png")]);

        const uploading = yield* Effect.forkChild(run(uploader.upload));

        yield* quiet;
        transformed.open(pngFile("a.png"));

        const result = yield* Fiber.join(uploading);

        expect([
          result.canceled.map(({ name }) => name),
          backend.sent,
        ]).toStrictEqual([["a.png"], []]);
      })
  );

  it.effect(
    "sends a failed file again on upload(), so fixing the meta and pressing Upload retries it, and leaves a file the transform failed alone",
    () =>
      Effect.gen(function* uploadFailedAgain() {
        const backend = receiver((sent) =>
          sent.fields.caption === undefined
            ? { body: { error: "caption required" }, status: 422 }
            : echo(sent)
        );

        const uploader = gallery().uploader({
          transform: (file) => {
            if (file.name === "broken.png") {
              throw new Error("canvas lost");
            }

            return file;
          },
        });

        uploader.add([pngFile("a.png"), pngFile("broken.png")]);

        const first = yield* run(uploader.upload);
        const id = first.failed.find(({ name }) => name === "a.png")?.id ?? "";

        uploader.setMeta(id, { caption: "Invoice" });

        const second = yield* run(uploader.upload);

        expect([
          first.failed.map(({ error, name }) => [name, error.code]),
          second.completed.map(({ name, result }) => [name, result]),
          second.failed.map(({ error, name }) => [name, error.code]),
          backend.log(),
        ]).toStrictEqual([
          [
            ["a.png", "bad_input"],
            ["broken.png", "transform"],
          ],
          [["a.png", { caption: "Invoice", name: "a.png" }]],
          [["broken.png", "transform"]],
          ["POST a.png 422", "POST a.png 200"],
        ]);
      })
  );

  it.effect(
    "uploads three files and resolves with each endpoint's answer, with the progress of the whole batch",
    () =>
      Effect.gen(function* uploadThree() {
        const backend = receiver();
        const uploader = gallery().uploader();

        uploader.add([pngFile("a.png"), pngFile("b.png"), pngFile("c.png")]);

        const result = yield* run(uploader.upload);

        expect(result.completed.map((file) => file.result)).toStrictEqual([
          { name: "a.png" },
          { name: "b.png" },
          { name: "c.png" },
        ]);
        expect(uploader.getSnapshot().progress).toStrictEqual({
          bytesPerSecond: 0,
          eta: null,
          loaded: 36,
          percent: 100,
          total: 36,
        });
        expect(backend.log()).toStrictEqual([
          "POST a.png 200",
          "POST b.png 200",
          "POST c.png 200",
        ]);
      })
  );

  it.effect(
    "checks a picked file against source before its transform runs and the transform's output against accept, and offers source.accept to the picker",
    () =>
      Effect.gen(function* convertOnAdd() {
        const backend = receiver();
        const transformed: string[] = [];
        const pdf = new File([png], "notes.pdf", { type: "application/pdf" });
        const heic = new File([jpeg], "photo.heic", { type: "image/heic" });
        const tiff = new File([jpeg], "scan.tiff", { type: "image/tiff" });

        const huge = new File([new Uint8Array(5000)], "huge.heic", {
          type: "image/heic",
        });

        const uploader = gallery().uploader({
          source: { accept: ["image/heic", "image/tiff"], maxSize: "4KB" },
          transform: (file) => {
            transformed.push(file.name);

            return file.type === "image/heic"
              ? new Blob([png], { type: "image/png" })
              : file;
          },
        });

        uploader.add([pdf, heic, huge, tiff]);

        const result = yield* run(uploader.upload);
        const { accept, rejections } = uploader.getSnapshot();

        const untransformed = gallery().uploader({ source: { maxSize: 10 } });

        untransformed.add([pngFile("tiny.png")]);

        expect([
          accept,
          gallery().uploader().getSnapshot().accept,
        ]).toStrictEqual([["image/heic", "image/tiff"], ["image/png"]]);
        expect(rejections).toStrictEqual([
          {
            accept: ["image/heic", "image/tiff"],
            file: pdf,
            id: fileId,
            message:
              "notes.pdf is not an accepted type. Accepted types: image/heic, image/tiff.",
            reason: "type",
          },
          {
            file: huge,
            id: fileId,
            maxSize: 4000,
            message: "huge.heic is too big. Pick a photo under 4 KB.",
            reason: "size",
            size: 5000,
          },
          {
            accept: ["image/png"],
            file: tiff,
            id: fileId,
            message:
              "scan.tiff is not an accepted type. Accepted types: image/png.",
            reason: "type",
          },
        ]);
        expect(transformed).toStrictEqual(["photo.heic", "scan.tiff"]);
        expect(
          untransformed
            .getSnapshot()
            .rejections.map(({ message, reason }) => [reason, message])
        ).toStrictEqual([
          ["size", "tiny.png is too big. Pick a photo under 0.01 KB."],
        ]);
        expect(
          result.completed.map(({ name, result: body, size, type }) => ({
            body,
            name,
            size,
            type,
          }))
        ).toStrictEqual([
          {
            body: { name: "photo.png" },
            name: "photo.png",
            size: 12,
            type: "image/png",
          },
        ]);
        expect(backend.log()).toStrictEqual(["POST photo.png 200"]);
      })
  );

  it.effect(
    "checks a picked file against maxSize before its transform runs when source sets no maxSize",
    () =>
      Effect.sync(() => {
        const transformed: string[] = [];

        const uploader = gallery().uploader({
          transform: (file) => {
            transformed.push(file.name);

            return pngFile("small.png");
          },
        });

        uploader.add([
          new File([new Uint8Array(2000)], "big.png", { type: "image/png" }),
        ]);

        expect(
          uploader
            .getSnapshot()
            .rejections.map(({ message, reason }) => [reason, message])
        ).toStrictEqual([
          ["size", "big.png is too big. Pick a photo under 1 KB."],
        ]);
        expect(transformed).toStrictEqual([]);
      })
  );

  it.effect(
    "keeps reading uploading from the moment a transform ends until the batch sends the file, and reads idle again when onBeforeUpload refuses the batch",
    () =>
      Effect.gen(function* statusAcrossTransformEnd() {
        receiver();
        const ready = gate<File>();
        const transform = () => ready.promise;

        const uploaders = {
          auto: gallery().uploader({ autoUpload: true, transform }),
          autoRefused: gallery().uploader({
            autoUpload: true,
            onBeforeUpload: refuse,
            transform,
          }),
          manual: gallery().uploader({ transform }),
          manualRefused: gallery().uploader({
            onBeforeUpload: refuse,
            transform,
          }),
        };

        const statuses = Object.fromEntries(
          Object.entries(uploaders).map(([name, uploader]) => {
            const seen: string[] = [];

            uploader.subscribe(({ status }) => {
              if (seen.at(-1) !== status) {
                seen.push(status);
              }
            });

            return [name, seen];
          })
        );

        for (const uploader of Object.values(uploaders)) {
          uploader.add([pngFile("a.png")]);
        }

        const sending = [
          uploaders.manual.upload(),
          uploaders.manualRefused.upload(),
        ];

        yield* quiet;
        ready.open(pngFile("ready.png"));
        yield* run(() => Promise.all(sending));
        yield* until(uploaders.auto, ({ status }) => status === "success");
        yield* quiet;

        expect(statuses).toStrictEqual({
          auto: ["uploading", "success"],
          autoRefused: ["uploading", "idle"],
          manual: ["idle", "uploading", "success"],
          manualRefused: ["idle", "uploading", "idle"],
        });
      })
  );

  it.effect(
    "keeps the retry's transform running when the add that brought the file reaches it later",
    () =>
      Effect.gen(function* retryBeforeAddReaches() {
        const backend = receiver();
        const first = gate<File>();
        const retried = gate<File>();
        const calls: { name: string; signal: AbortSignal }[] = [];

        const uploader = gallery().uploader({
          transform: (file, { signal }) => {
            calls.push({ name: file.name, signal });

            if (file.name === "a.png") {
              return first.promise;
            }

            return calls.length === 2 ? retried.promise : pngFile("again.png");
          },
        });

        uploader.add([pngFile("a.png"), pngFile("b.png")]);
        yield* poll(() => calls.length === 1);

        const id = uploader.getSnapshot().files[1]?.id ?? "";

        uploader.cancel(id);
        uploader.retry(id);
        yield* poll(() => calls.length === 2);
        first.open(pngFile("a-ready.png"));
        yield* quiet;
        retried.open(pngFile("b-ready.png"));
        yield* quiet;

        expect([
          calls.map(({ name, signal }) => [name, signal.aborted]),
          uploader.getSnapshot().files.map((file) => [file.name, file.status]),
          backend.log(),
        ]).toStrictEqual([
          [
            ["a.png", false],
            ["b.png", false],
          ],
          [
            ["a-ready.png", "idle"],
            ["b-ready.png", "complete"],
          ],
          ["POST b-ready.png 200"],
        ]);
      })
  );

  it.effect(
    "fails a file whose transform throws with code transform before any attempt, then runs the transform again on retry(id) and uploads its output",
    () =>
      Effect.gen(function* retryTransformFailure() {
        const backend = receiver();
        let calls = 0;

        const uploader = gallery().uploader({
          transform: () => {
            calls += 1;

            if (calls === 1) {
              throw new Error("the decoder crashed");
            }

            return pngFile("resized.png");
          },
        });

        uploader.add([pngFile("photo.png")]);

        const { files } = yield* until(
          uploader,
          (snapshot) => snapshot.files[0]?.status === "failed"
        );

        uploader.retry(files[0]?.id ?? "");
        yield* quiet;

        expect([
          files.map((file) =>
            file.status === "failed"
              ? { attempts: file.attempts, error: file.error, name: file.name }
              : file.status
          ),
          uploader
            .getSnapshot()
            .files.map((file) =>
              file.status === "complete"
                ? [file.name, file.result]
                : file.status
            ),
          backend.log(),
        ]).toStrictEqual([
          [
            {
              attempts: 0,
              error: {
                code: "transform",
                detail:
                  "The transform option of the uploader threw for photo.png: the decoder crashed. Fix the transform, or catch the error and return the file unchanged.",
                message: "This file could not be prepared for upload.",
                retryable: false,
              },
              name: "photo.png",
            },
          ],
          [["resized.png", { name: "resized.png" }]],
          ["POST resized.png 200"],
        ]);
      })
  );

  it.effect(
    "destroy aborts in-flight requests, settles them as canceled, tells listeners once, and resolves every upload() with them",
    () =>
      Effect.gen(function* destroyMidUpload() {
        const backend = receiver(() => "hold");
        const uploader = gallery().uploader();
        const heard: string[][] = [];

        uploader.add([pngFile("a.png"), pngFile("b.png")]);
        yield* until(uploader, ({ files }) => files.length === 2);

        const done = yield* Effect.forkChild(run(uploader.upload));

        yield* poll(() => backend.sent.length === 2);
        uploader.subscribe(({ files }) => {
          heard.push(files.map(({ status }) => status));
        });

        uploader.destroy();
        uploader.add([pngFile("late.png")]);
        uploader.cancel();

        const first = yield* Fiber.join(done);
        const later = yield* run(uploader.upload);

        yield* quiet;

        const canceled = [
          { name: "a.png", status: "canceled" },
          { name: "b.png", status: "canceled" },
        ];

        expect([
          named(first.canceled),
          first.completed,
          first.failed,
          later,
          backend.log(),
          heard,
          named(uploader.getSnapshot().files),
          uploader.getSnapshot().status,
        ]).toStrictEqual([
          canceled,
          [],
          [],
          first,
          ["POST a.png aborted", "POST b.png aborted"],
          [["canceled", "canceled"]],
          canceled,
          "idle",
        ]);
      })
  );

  it.effect(
    "destroy cancels a file that waits for upload(), so a later upload() lists it as canceled",
    () =>
      Effect.gen(function* destroyIdle() {
        const backend = receiver();
        const uploader = gallery().uploader();

        uploader.add([pngFile("a.png")]);
        yield* until(uploader, ({ files }) => files.length === 1);
        uploader.destroy();

        const result = yield* run(uploader.upload);
        const canceled = [{ name: "a.png", status: "canceled" }];

        expect([
          named(result.canceled),
          result.completed,
          result.failed,
          backend.sent.length,
          named(uploader.getSnapshot().files),
        ]).toStrictEqual([canceled, [], [], 0, canceled]);
      })
  );

  it.effect(
    "replaces the file of a maxFiles 1 uploader when the same file is picked again after it failed, and uploads it",
    () =>
      Effect.gen(function* repickSingle() {
        receiver((sent) =>
          sent.fields.attempt === "first"
            ? { body: {}, status: 415 }
            : echo(sent)
        );

        let attempt = "first";

        const uploader = httpUpload({
          fields: () => ({ attempt }),
          maxFiles: 1,
          url: endpoint,
        }).uploader({ autoUpload: true });

        const portrait = photo("me.png");

        uploader.add([portrait]);

        const first = yield* until(
          uploader,
          ({ files }) => files[0]?.status === "failed"
        );

        attempt = "second";
        uploader.add([portrait]);

        const second = yield* until(
          uploader,
          ({ files }) => files[0]?.status === "complete"
        );

        expect([
          named(first.files),
          named(second.files),
          second.rejections,
          second.files[0]?.id === first.files[0]?.id,
        ]).toStrictEqual([
          [{ name: "me.png", status: "failed" }],
          [{ name: "me.png", status: "complete" }],
          [],
          false,
        ]);
      })
  );

  it("refuses the second copy of a file picked twice at once by a maxFiles 1 uploader as a duplicate, and replaces the listed file with the first", () => {
    const uploader = httpUpload({ maxFiles: 1, url: endpoint }).uploader();
    const portrait = photo("me.png");

    uploader.add([photo("old.png")]);
    uploader.add([portrait, portrait]);

    const { files, rejections } = uploader.getSnapshot();

    expect([
      named(files),
      rejections.map(({ file, reason }) => [file, reason]),
    ]).toStrictEqual([
      [{ name: "me.png", status: "idle" }],
      [[portrait, "duplicate"]],
    ]);
  });

  it.live(
    "emits progress at most once per 100 ms tick, holds it through the backoff, and starts it over when an automatic retry resends the file",
    () =>
      Effect.gen(function* throttleProgress() {
        yield* fakeTime;

        const backend = receiver(() => "hold");

        const uploader = httpUpload({ url: endpoint }).uploader({
          retry: { attempts: 2 },
        });

        const loaded: number[] = [];

        uploader.subscribe(({ files: [file] }) => {
          if (
            file?.status === "uploading" &&
            loaded.at(-1) !== file.progress.loaded
          ) {
            loaded.push(file.progress.loaded);
          }
        });

        const report = (attempt: number, from: number) => {
          for (let bytes = from; bytes <= from + 900; bytes += 100) {
            backend.sent[attempt]?.progress(bytes);
          }
        };

        uploader.add([pngFile("big.png", new Uint8Array(2000))]);
        yield* Effect.forkChild(run(uploader.upload));
        yield* poll(() => backend.sent.length === 1);
        yield* quiet;

        report(0, 100);
        const unticked = [...loaded];

        yield* advance(100);
        const ticked = [...loaded];
        const halfway = uploader.getSnapshot().progress;

        backend.sent[0]?.drop();
        yield* quiet;

        const [held] = uploader.getSnapshot().files;

        const frozen =
          held?.status === "uploading" ? held.progress : held?.status;

        yield* advance(1000);
        yield* poll(() => backend.sent.length === 2);
        yield* advance(100);
        report(1, 0);
        yield* advance(100);
        backend.sent[1]?.progress(2000);
        yield* advance(100);

        expect([unticked, ticked, frozen, loaded]).toStrictEqual([
          [0],
          [0, 1000],
          {
            bytesPerSecond: 0,
            eta: null,
            loaded: 1000,
            percent: 50,
            total: 2000,
          },
          [0, 1000, 900, 2000],
        ]);
        expect(halfway).toStrictEqual({
          bytesPerSecond: 10_000,
          eta: 0.1,
          loaded: 1000,
          percent: 50,
          total: 2000,
        });
      })
  );

  it.effect(
    "keeps a file queued when it is paused and resumed before its first attempt starts",
    () =>
      Effect.gen(function* resumeBeforeFirstAttempt() {
        const backend = receiver(() => "hold");

        const uploader = httpUpload({ url: endpoint }).uploader({
          concurrency: 1,
        });

        uploader.add([pngFile("a.png"), pngFile("b.png")]);

        const id = uploader.getSnapshot().files[1]?.id ?? "";

        void uploader.upload();
        yield* poll(() => backend.sent.length === 1);
        uploader.pause(id);
        uploader.resume(id);
        yield* quiet;

        expect(
          uploader.getSnapshot().files.map(({ status }) => status)
        ).toStrictEqual(["uploading", "queued"]);
      })
  );

  it.live(
    "keeps the bytes a file reached when it is paused while it waits out a backoff",
    () =>
      Effect.gen(function* pauseInBackoff() {
        yield* fakeTime;

        const backend = receiver(() => "hold");

        const uploader = httpUpload({ url: endpoint }).uploader({
          retry: { attempts: 2 },
        });

        uploader.add([pngFile("big.png", new Uint8Array(2000))]);

        const id = uploader.getSnapshot().files[0]?.id ?? "";

        yield* Effect.forkChild(run(uploader.upload));
        yield* poll(() => backend.sent.length === 1);
        backend.sent[0]?.progress(500);
        yield* advance(100);
        backend.sent[0]?.drop();
        yield* quiet;
        uploader.pause(id);

        const [file] = uploader.getSnapshot().files;

        expect(
          file?.status === "paused" ? file.progress : file?.status
        ).toStrictEqual({
          bytesPerSecond: 0,
          eta: null,
          loaded: 500,
          percent: 25,
          total: 2000,
        });
      })
  );

  it.live(
    "resends a file when its retry backoff ends even though the system clock reads a moment earlier than the timer",
    () =>
      resendAfterBackoff((uploader, answer) =>
        Effect.gen(function* backoffAgainstClockStep() {
          answer();
          yield* until(uploader, backingOff);
          yield* quiet;
          vi.setSystemTime((yield* Clock.currentTimeMillis) - 1);
        })
      )
  );

  it.live(
    "holds each retried file for its own full backoff when the system clock steps back between two failures",
    () =>
      Effect.gen(function* backoffAcrossClockRollback() {
        yield* fakeTime;

        const backend = receiver(() => "hold");

        const uploader = httpUpload({ url: endpoint }).uploader({
          concurrency: 2,
          retry: { attempts: 2 },
        });

        uploader.add([pngFile("a.png"), pngFile("b.png")]);
        yield* Effect.forkChild(run(uploader.upload));
        yield* poll(() => backend.sent.length === 2);

        backend.sent[0]?.respond(503, { message: "busy" });
        yield* quiet;
        yield* advance(800);
        vi.setSystemTime((yield* Clock.currentTimeMillis) - 900);
        backend.sent[1]?.respond(503, { message: "busy" });
        yield* quiet;
        yield* advance(200);

        const afterFirstBackoff = backend.log();

        yield* advance(800);

        expect([afterFirstBackoff, backend.log()]).toStrictEqual([
          ["POST a.png 503", "POST b.png 503", "POST a.png open"],
          [
            "POST a.png 503",
            "POST b.png 503",
            "POST a.png open",
            "POST b.png open",
          ],
        ]);
      })
  );

  it.live(
    "resends a file whose retry backoff ran out while a listener handled the snapshot that queued it",
    () =>
      resendAfterBackoff((uploader, answer) =>
        Effect.gen(function* backoffSpentInListener() {
          const jumpTo = (yield* Clock.currentTimeMillis) + 5000;
          let slowed = false;

          uploader.subscribe((snapshot) => {
            if (!slowed && backingOff(snapshot)) {
              slowed = true;
              vi.setSystemTime(jumpTo);
            }
          });

          answer();
          yield* until(uploader, () => slowed);
        })
      )
  );

  it.effect(
    "runs onBeforeAdd, onBeforeUpload and onFileComplete, and sends the meta setMeta set",
    () =>
      Effect.gen(function* runHooks() {
        const backend = receiver();
        const completed: string[] = [];

        const uploader = gallery().uploader({
          onBeforeAdd: (file) => (file.name.startsWith(".") ? false : file),
          onBeforeUpload: ({ files }) => (files.length > 1 ? false : undefined),
          onFileComplete: (file) => {
            completed.push(`${file.name} ${JSON.stringify(file.result)}`);
          },
        });

        uploader.add([
          pngFile(".hidden.png"),
          pngFile("a.png"),
          pngFile("b.png"),
        ]);

        const added = yield* until(uploader, ({ files }) => files.length === 2);
        const [first, second] = added.files;

        const declined = yield* run(uploader.upload);

        const declinedStatuses = uploader
          .getSnapshot()
          .files.map(({ status }) => status);

        uploader.remove(second?.id ?? "");
        uploader.setMeta(first?.id ?? "", { caption: "Invoice" });

        const result = yield* run(uploader.upload);

        expect([declined, declinedStatuses]).toStrictEqual([
          { canceled: [], completed: [], failed: [], rejections: [] },
          ["idle", "idle"],
        ]);
        expect(result.completed.map((file) => file.meta)).toStrictEqual([
          { caption: "Invoice" },
        ]);
        expect(backend.sent.map(({ fields }) => fields)).toStrictEqual([
          { caption: "Invoice" },
        ]);
        expect(completed).toStrictEqual([
          'a.png {"name":"a.png","caption":"Invoice"}',
        ]);
      })
  );

  it.effect(
    "sets each added file's meta from the meta option, so autoUpload sends it with the batch, and throws from add() when meta throws",
    () =>
      Effect.gen(function* metaOnAdd() {
        const backend = receiver();
        const called: string[] = [];

        const uploader = gallery().uploader({
          autoUpload: true,
          meta: (file) => {
            called.push(file.name);

            return { caption: `Caption for ${file.name}` };
          },
          onBeforeAdd: (file) => pngFile(`kept-${file.name}`),
        });

        uploader.add([pngFile("a.png"), pngFile("b.png")]);

        const { files } = yield* until(
          uploader,
          ({ status }) => status === "success"
        );

        const broken = gallery().uploader({
          meta: () => {
            throw new Error("the caption form is gone");
          },
        });

        expect(() => {
          broken.add([pngFile("c.png")]);
        }).toThrow("the caption form is gone");
        expect({
          broken: broken.getSnapshot().files,
          called,
          meta: files.map(({ meta, name }) => [name, meta]),
          sent: backend.sent.map(({ fields, name }) => [name, fields]),
        }).toStrictEqual({
          broken: [],
          called: ["kept-a.png", "kept-b.png"],
          meta: [
            ["kept-a.png", { caption: "Caption for kept-a.png" }],
            ["kept-b.png", { caption: "Caption for kept-b.png" }],
          ],
          sent: [
            ["kept-a.png", { caption: "Caption for kept-a.png" }],
            ["kept-b.png", { caption: "Caption for kept-b.png" }],
          ],
        });
      })
  );

  it.effect(
    "marks a queued or uploading file not editable and ignores setMeta on it and on an unknown id, and applies it to a failed or complete file, so the next upload() sends it",
    () =>
      Effect.gen(function* metaAtBatchStart() {
        const backend = receiver(() => "hold");
        const uploader = gallery().uploader({ concurrency: 1 });

        uploader.add([pngFile("a.png"), pngFile("b.png")]);

        const [first, second] = (yield* until(
          uploader,
          ({ files }) => files.length === 2
        )).files;

        const a = first?.id ?? "";
        const b = second?.id ?? "";

        const sending = uploader.upload();

        yield* poll(() => backend.open().length === 1);

        const busy = uploader.getSnapshot();

        uploader.setMeta(a, { caption: "Late" });
        uploader.setMeta(b, { caption: "Late" });
        uploader.setMeta("file-unknown", { caption: "Late" });
        yield* quiet;

        const ignored = uploader.getSnapshot();

        backend.open()[0]?.respond(422, { error: "caption required" });
        yield* poll(() => backend.open().length === 1);
        backend.open()[0]?.respond(200, { name: "b.png" });
        yield* run(() => sending);

        uploader.setMeta(a, { caption: "Fixed" });
        uploader.setMeta(b, { caption: "Edited" });

        const again = uploader.upload();

        yield* poll(() => backend.open().length === 1);
        backend.open()[0]?.respond(200, { name: "a.png" });
        yield* run(() => again);

        expect({
          busy: busy.files.map(({ editable, status }) => [status, editable]),
          ignored: ignored === busy,
          meta: uploader
            .getSnapshot()
            .files.map(({ editable, meta, name, status }) => [
              name,
              status,
              editable,
              meta,
            ]),
          sent: backend.sent.map(({ fields, name }) => [name, fields]),
        }).toStrictEqual({
          busy: [
            ["uploading", false],
            ["queued", false],
          ],
          ignored: true,
          meta: [
            ["a.png", "complete", true, { caption: "Fixed" }],
            ["b.png", "complete", true, { caption: "Edited" }],
          ],
          sent: [
            ["a.png", {}],
            ["b.png", {}],
            ["a.png", { caption: "Fixed" }],
          ],
        });
      })
  );

  it.effect(
    "rejects a file that matches a listed one or an earlier one of the same add on name, size, lastModified and path, before onBeforeAdd, and takes it again once canceled",
    () =>
      Effect.gen(function* rejectDuplicates() {
        receiver(() => "hold");
        const hooked: string[] = [];

        const uploader = httpUpload({ url: endpoint }).uploader({
          onBeforeAdd: (file) => {
            hooked.push(file.name);

            return file;
          },
        });

        uploader.add([photo("a.png")]);

        const a = photo("a.png");
        const b = photo("b.png");
        const again = photo("b.png");

        uploader.add([
          a,
          b,
          again,
          { file: photo("a.png"), relativePath: "trip/a.png" },
          new File([png], "a.png", { lastModified: 2, type: "image/png" }),
        ]);

        const { files, rejections } = yield* until(
          uploader,
          (snapshot) => snapshot.files.length === 4
        );

        const sending = uploader.upload();

        yield* until(
          uploader,
          (snapshot) => snapshot.files[0]?.status === "uploading"
        );
        uploader.cancel(files[0]?.id);
        uploader.add([photo("a.png")]);

        const readded = yield* until(
          uploader,
          (snapshot) => snapshot.files.length === 5
        );

        uploader.cancel();
        yield* run(() => sending);

        expect({
          files: readded.files.map(({ name, relativePath, status }) => [
            name,
            relativePath,
            status === "canceled" || status === "idle" ? status : "sending",
          ]),
          hooked,
          readded: readded.rejections,
          rejections,
        }).toStrictEqual({
          files: [
            ["a.png", null, "canceled"],
            ["b.png", null, "sending"],
            ["a.png", "trip/a.png", "sending"],
            ["a.png", null, "sending"],
            ["a.png", null, "idle"],
          ],
          hooked: ["a.png", "b.png", "a.png", "a.png", "a.png"],
          readded: [],
          rejections: [
            {
              file: a,
              id: fileId,
              message: "a.png is already in the list.",
              reason: "duplicate",
            },
            {
              file: again,
              id: fileId,
              message: "b.png is already in the list.",
              reason: "duplicate",
            },
          ],
        });
      })
  );

  it.effect(
    "lists a file only once an awaited onBeforeAdd resolves, with the file it returned and a preview made from that file, and never lists a file whose hook resolves false",
    () =>
      Effect.gen(function* cropDialog() {
        const created = yield* Effect.acquireRelease(
          Effect.sync(() => vi.spyOn(URL, "createObjectURL")),
          (spy) =>
            Effect.sync(() => {
              spy.mockRestore();
            })
        );

        const dialogs: ReturnType<typeof gate<File | false>>[] = [];

        const uploader = httpUpload({ url: endpoint }).uploader({
          onBeforeAdd: () => {
            const dialog = gate<File | false>();

            dialogs.push(dialog);

            return dialog.promise;
          },
          preview: true,
        });

        uploader.add([photo("a.png")]);
        yield* quiet;

        const whileOpen = uploader.getSnapshot().files;

        const cropped = new File([jpeg], "a-cropped.jpg", {
          type: "image/jpeg",
        });

        dialogs[0]?.open(cropped);

        const listed = yield* until(
          uploader,
          ({ files }) => (files[0]?.preview ?? null) !== null
        );

        uploader.add([photo("b.png")]);
        dialogs[1]?.open(false);
        yield* quiet;

        expect({
          files: listed.files.map(({ name, preview, size, status, type }) => [
            name,
            size,
            type,
            status,
            preview?.startsWith("blob:"),
          ]),
          later: named(uploader.getSnapshot().files),
          previewed: created.mock.calls.map(([source]) => source === cropped),
          whileOpen,
        }).toStrictEqual({
          files: [["a-cropped.jpg", jpeg.length, "image/jpeg", "idle", true]],
          later: [{ name: "a-cropped.jpg", status: "idle" }],
          previewed: [true],
          whileOpen: [],
        });
      })
  );

  it.effect(
    "lists the files of one add together and in the order passed once every awaited onBeforeAdd resolves, and drops only a file whose hook throws, rejects or returns neither a File nor false, rethrowing its error",
    () =>
      Effect.gen(function* oneAddWaits() {
        const thrown = yield* rethrown;
        const dialogs = new Map<string, ReturnType<typeof gate<File>>>();

        const uploader = httpUpload({ url: endpoint }).uploader({
          onBeforeAdd: (file) => {
            if (file.name === "throws.png") {
              throw new Error("the crop dialog crashed");
            }

            if (file.name === "rejects.png") {
              return Promise.reject(new Error("the crop dialog failed"));
            }

            if (file.name === "nothing.png") {
              // SAFETY: the test resolves the answer a JavaScript caller could return.
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the test forges an answer the types reject
              return Promise.resolve(undefined as never);
            }

            const dialog = gate<File>();

            dialogs.set(file.name, dialog);

            return dialog.promise;
          },
        });

        uploader.add([
          photo("a.png"),
          photo("throws.png"),
          photo("b.png"),
          photo("rejects.png"),
          photo("nothing.png"),
        ]);
        dialogs.get("b.png")?.open(photo("b-cropped.png"));
        yield* quiet;

        const halfDecided = uploader.getSnapshot().files;

        dialogs.get("a.png")?.open(photo("a-cropped.png"));

        const { files } = yield* until(
          uploader,
          (snapshot) => snapshot.files.length > 0
        );

        yield* quiet;

        expect({
          files: named(files),
          halfDecided,
          thrown: thrown.map((error) =>
            error instanceof Error ? error.message : error
          ),
        }).toStrictEqual({
          files: [
            { name: "a-cropped.png", status: "idle" },
            { name: "b-cropped.png", status: "idle" },
          ],
          halfDecided: [],
          thrown: [
            "the crop dialog crashed",
            "the crop dialog failed",
            "onBeforeAdd returned neither a File nor false for nothing.png. Return a File, or false to leave the file out.",
          ],
        });
      })
  );

  it.effect(
    "aborts the signal of an open onBeforeAdd on destroy(), and settles an upload() that waited for it",
    () =>
      Effect.gen(function* destroyAborts() {
        receiver();
        const signals: AbortSignal[] = [];

        const uploader = httpUpload({ url: endpoint }).uploader({
          onBeforeAdd: (_file, { signal }) => {
            signals.push(signal);

            return gate<File>().promise;
          },
        });

        uploader.add([photo("a.png")]);

        const sending = uploader.upload();

        uploader.destroy();

        const result = yield* run(() => sending);

        expect({
          aborted: signals.map(({ aborted }) => aborted),
          result,
        }).toStrictEqual({
          aborted: [true],
          result: { canceled: [], completed: [], failed: [], rejections: [] },
        });
      })
  );

  it.effect("words each rejection once under maxFiles 1", () =>
    Effect.gen(function* wordsOnce() {
      const worded: string[] = [];

      const uploader = httpUpload({
        accept: ["image/png"],
        maxFiles: 1,
        messages: {
          type: ({ file }: { readonly file: File }) => {
            worded.push(file.name);

            return `${file.name} is not a photo.`;
          },
        },
        url: endpoint,
      }).uploader();

      uploader.add([textFile("notes.txt", "text/plain")]);
      yield* quiet;

      expect({
        messages: uploader
          .getSnapshot()
          .rejections.map(({ message }) => message),
        worded,
      }).toStrictEqual({
        messages: ["notes.txt is not a photo."],
        worded: ["notes.txt"],
      });
    })
  );

  it.effect(
    "fails each file whose fields option throws with a server error that names it, so per-file UI shows it",
    () =>
      Effect.gen(function* refuseBatch() {
        const backend = receiver();

        const uploader = httpUpload({
          ...limits,
          fields: () => {
            throw new Error("the album is gone");
          },
          maxFiles: 3,
        }).uploader();

        uploader.add([pngFile("a.png"), pngFile("b.png")]);
        yield* until(uploader, ({ files }) => files.length === 2);

        const result = yield* run(uploader.upload);

        const refusal = {
          code: "server",
          detail:
            "sendwich/client could not build the form fields from the fields option of httpUpload: the album is gone. Return an object of field names to string values.",
          message: "This file could not be uploaded.",
          retryable: false,
        };

        expect([
          failedRows(result.failed),
          result.completed,
          failedRows(uploader.getSnapshot().failed),
          backend.sent,
        ]).toStrictEqual([
          [
            ["a.png", "failed", 1, refusal],
            ["b.png", "failed", 1, refusal],
          ],
          [],
          [
            ["a.png", "failed", 1, refusal],
            ["b.png", "failed", 1, refusal],
          ],
          [],
        ]);
      })
  );

  it.effect(
    "fails each file with a server error naming the input getter when it throws, settles upload(), and sends nothing",
    () =>
      Effect.gen(function* throwingInput() {
        const backend = receiver();

        const uploader = gallery().uploader({
          input: () => {
            throw new Error("input getter failed");
          },
        });

        uploader.add([pngFile("a.png")]);

        const first = yield* run(uploader.upload);

        expect([
          first.failed.map(({ attempts, error, name }) => [
            name,
            attempts,
            error,
          ]),
          named(uploader.getSnapshot().files),
          backend.sent,
        ]).toStrictEqual([
          [
            [
              "a.png",
              0,
              {
                code: "server",
                detail:
                  "The input option of the uploader threw: input getter failed. Fix the input getter so it returns the input of the batch.",
                message: "This file could not be uploaded.",
                retryable: false,
              },
            ],
          ],
          [{ name: "a.png", status: "failed" }],
          [],
        ]);
      })
  );

  it.effect(
    "reads input, meta and the hooks from an options getter at each use, and the other options once",
    () =>
      Effect.gen(function* optionsGetter() {
        const backend = receiver();
        const completed: string[] = [];

        const albums = httpUpload<unknown, unknown, Album>({
          fields: ({ input }) => ({ album: input.album }),
          url: endpoint,
        });

        let options: UploaderOptions<unknown, unknown, Album> = {
          autoUpload: false,
          input: { album: "A-1" },
          meta: () => ({ caption: "old" }),
          onBeforeUpload: () => false,
        };

        const uploader = albums.uploader(() => options);

        uploader.add([pngFile("a.png")]);
        options = {
          autoUpload: true,
          input: { album: "A-2" },
          meta: () => ({ caption: "new" }),
          onBeforeAdd: (file) => (file.name === "c.png" ? false : file),
          onFileComplete: ({ name }) => {
            completed.push(name);
          },
        };
        yield* run(uploader.upload);
        uploader.add([pngFile("b.png"), pngFile("c.png")]);
        yield* quiet;

        expect([
          backend.sent.map(({ fields, name }) => [name, fields]),
          named(uploader.getSnapshot().files),
          uploader.getSnapshot().files.map(({ meta }) => meta),
          completed,
        ]).toStrictEqual([
          [["a.png", { album: "A-2" }]],
          [
            { name: "a.png", status: "complete" },
            { name: "b.png", status: "idle" },
          ],
          [{ caption: "old" }, { caption: "new" }],
          ["a.png"],
        ]);
      })
  );

  it.effect(
    "starts from a snapshot with the handle's restrictions, or none for a handle that declares none, and sends nothing until upload",
    () =>
      Effect.gen(function* firstSnapshot() {
        const backend = receiver();
        const uploader = gallery().uploader();
        const first = uploader.getSnapshot();
        const open = httpUpload({ url: endpoint }).uploader();
        const openFirst = open.getSnapshot();

        const views: number[] = [];

        uploader.subscribe(({ files }) => {
          views.push(files.length);
        });
        open.add([
          textFile("README", ""),
          textFile("photos.zip", "application/zip", 2000),
        ]);
        yield* quiet;

        expect([
          openFirst.accept,
          openFirst.maxFiles,
          open.getSnapshot().files.map(({ name }) => name),
          open.getSnapshot().rejections,
        ]).toStrictEqual([[], null, ["README", "photos.zip"], []]);
        expect([
          first,
          uploader.getSnapshot(),
          views,
          backend.sent,
        ]).toStrictEqual([
          {
            accept: ["image/png"],
            failed: [],
            files: [],
            maxFiles: 3,
            progress: {
              bytesPerSecond: 0,
              eta: null,
              loaded: 0,
              percent: 0,
              total: 0,
            },
            rejections: [],
            resumable: false,
            status: "idle",
          },
          first,
          [],
          [],
        ]);
      })
  );

  it.effect(
    "gives files from different handles on one page different ids",
    () =>
      Effect.gen(function* idsAcrossHandles() {
        receiver();
        const photos = gallery().uploader();
        const portrait = httpUpload({ ...limits, maxFiles: 1 }).uploader();

        photos.add([pngFile("a.png")]);
        portrait.add([pngFile("b.png")]);

        const sent = yield* run(httpUpload({ url: endpoint }).upload, [
          pngFile("c.png"),
        ]);

        const ids = [
          photos.getSnapshot().files[0]?.id,
          portrait.getSnapshot().files[0]?.id,
          sent.completed[0]?.id,
        ];

        expect([ids, new Set(ids).size]).toStrictEqual([
          [fileId, fileId, fileId],
          3,
        ]);
      })
  );

  it.live(
    "pauses a file at its last progress with its request aborted, and sends it again from byte 0 on resume, since httpUpload cannot resume",
    () =>
      Effect.gen(function* pauseAndResume() {
        const backend = receiver(() => "hold");
        const uploader = httpUpload({ url: endpoint }).uploader();

        uploader.add([pngFile("a.png")]);

        const id = uploader.getSnapshot().files[0]?.id ?? "";
        const done = yield* Effect.forkChild(run(uploader.upload));

        yield* poll(() => backend.sent.length === 1);
        backend.sent[0]?.progress(6);
        yield* until(uploader, ({ progress }) => progress.loaded === 6);
        uploader.pause(id);

        const pausedAt = uploader.getSnapshot();

        uploader.resume(id);
        yield* poll(() => backend.sent.length === 2);
        backend.sent[1]?.progress(3);
        yield* until(uploader, ({ progress }) => progress.loaded === 3);
        backend.sent[1]?.respond(200, { name: "a.png" });

        const { completed } = yield* Fiber.join(done);

        expect({
          completed: named(completed),
          log: backend.log(),
          paused: {
            files: pausedAt.files,
            progress: pausedAt.progress,
            resumable: pausedAt.resumable,
            status: pausedAt.status,
          },
        }).toStrictEqual({
          completed: [{ name: "a.png", status: "complete" }],
          log: ["POST a.png aborted", "POST a.png 200"],
          paused: {
            files: [
              {
                editable: true,
                id,
                meta: {},
                name: "a.png",
                preview: null,
                progress: {
                  bytesPerSecond: 0,
                  eta: null,
                  loaded: 6,
                  percent: 50,
                  total: 12,
                },
                relativePath: null,
                size: 12,
                status: "paused",
                type: "image/png",
              },
            ],
            progress: {
              bytesPerSecond: 0,
              eta: null,
              loaded: 6,
              percent: 50,
              total: 12,
            },
            resumable: false,
            status: "paused",
          },
        });
      }),
    5000
  );

  it.effect.each(["cancel", "remove", "reset"] as const)(
    "settles upload() and aborts onBeforeUpload's signal when %s empties the batch it holds",
    (command) =>
      Effect.gen(function* emptyBatch() {
        const backend = receiver();
        const signals: AbortSignal[] = [];

        const uploader = gallery().uploader({
          onBeforeUpload: ({ signal }) => {
            signals.push(signal);

            return gate<undefined>().promise;
          },
        });

        uploader.add([pngFile("a.png")]);

        const id = uploader.getSnapshot().files[0]?.id ?? "";
        const done = yield* Effect.forkChild(run(uploader.upload));

        yield* poll(() => signals.length === 1);

        if (command === "reset") {
          uploader.reset();
        } else {
          uploader[command](id);
        }

        const result = yield* Fiber.join(done);

        expect({
          aborted: signals.map((signal) => signal.aborted),
          canceled: result.canceled.map(({ name }) => name),
          files: uploader.getSnapshot().files.map((file) => file.status),
          result: [result.completed, result.failed, result.rejections],
          sent: backend.sent.length,
        }).toStrictEqual({
          aborted: [true],
          canceled: command === "cancel" ? ["a.png"] : [],
          files: command === "cancel" ? ["canceled"] : [],
          result: [[], [], []],
          sent: 0,
        });
      })
  );

  it.effect(
    "sends nothing and calls no onBeforeUpload for a batch a listener cancels as it is queued, or a retry() with nothing failed",
    () =>
      Effect.gen(function* cancelQueued() {
        const backend = receiver();
        const hooked: number[] = [];

        const uploader = gallery().uploader({
          onBeforeUpload: ({ files }) => {
            hooked.push(files.length);
          },
        });

        uploader.subscribe(({ files: [file] }) => {
          if (file?.status === "queued") {
            uploader.cancel(file.id);
          }
        });

        uploader.add([pngFile("a.png")]);

        const result = yield* run(uploader.upload);

        uploader.retry();
        yield* quiet;

        expect([
          result.canceled.map(({ name, status }) => [name, status]),
          result.completed,
          result.failed,
          uploader.getSnapshot().files[0]?.status,
        ]).toStrictEqual([[["a.png", "canceled"]], [], [], "canceled"]);
        expect(hooked).toStrictEqual([]);
        expect(backend.sent).toStrictEqual([]);
      })
  );

  it.effect.each(["destroy", "unsubscribe"] as const)(
    "stops a notification pass for the later listeners when a listener calls %s, so they hear only what destroy settles",
    (action) =>
      Effect.gen(function* stopPass() {
        receiver();
        const uploader = gallery().uploader();
        const later: string[][] = [];
        const stops: (() => void)[] = [];

        uploader.subscribe(({ files }) => {
          if (files.length === 1 && action === "destroy") {
            uploader.destroy();
          }

          if (files.length === 1 && action === "unsubscribe") {
            for (const stop of stops) {
              stop();
            }
          }
        });

        stops.push(
          uploader.subscribe(({ files }) => {
            later.push(files.map(({ status }) => status));
          })
        );

        uploader.add([pngFile("a.png")]);
        yield* quiet;

        expect(later).toStrictEqual(action === "destroy" ? [["canceled"]] : []);
      })
  );

  it.effect(
    "skips a file canceled while an earlier transform runs and still auto-uploads the rest",
    () =>
      Effect.gen(function* cancelWhilePreparing() {
        const backend = receiver();
        const started: string[] = [];
        const first = gate<File>();

        const uploader = gallery().uploader({
          autoUpload: true,
          transform: (file) => {
            started.push(file.name);

            return file.name === "a.png" ? first.promise : gate<File>().promise;
          },
        });

        uploader.add([pngFile("a.png"), pngFile("b.png")]);
        yield* poll(() => started.length === 1);
        uploader.cancel(uploader.getSnapshot().files[1]?.id);
        first.open(pngFile("a.png"));

        const done = yield* until(
          uploader,
          ({ status }) => status === "success"
        );

        expect(named(done.files)).toStrictEqual([
          { name: "a.png", status: "complete" },
          { name: "b.png", status: "canceled" },
        ]);
        expect(started).toStrictEqual(["a.png"]);
        expect(backend.log()).toStrictEqual(["POST a.png 200"]);
      })
  );

  it.effect(
    "rethrows a throwing listener's error in a microtask and still notifies the rest and settles upload()",
    () =>
      Effect.gen(function* throwingListener() {
        const thrown = yield* rethrown;

        receiver();
        const uploader = gallery().uploader();
        const broke = new Error("the listener broke");
        let after = "none";

        uploader.subscribe(({ status }) => {
          if (status === "success") {
            throw broke;
          }
        });

        uploader.subscribe(({ status }) => {
          after = status;
        });

        uploader.add([pngFile("a.png")]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const result = yield* run(uploader.upload);

        yield* quiet;

        expect([
          result.completed.map((file) => file.name),
          after,
          thrown,
        ]).toStrictEqual([["a.png"], "success", [broke]]);
      })
  );

  it.effect(
    "returns the batch to idle and rethrows in a microtask when onBeforeUpload throws, and still resolves upload()",
    () =>
      Effect.gen(function* throwingBeforeUpload() {
        const thrown = yield* rethrown;
        const broke = new Error("the confirm dialog broke");

        receiver();

        const uploader = gallery().uploader({
          onBeforeUpload: () => {
            throw broke;
          },
        });

        uploader.add([pngFile("a.png")]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const result = yield* run(uploader.upload);

        yield* quiet;

        expect([
          result,
          uploader.getSnapshot().files.map(({ status }) => status),
          thrown,
        ]).toStrictEqual([
          { canceled: [], completed: [], failed: [], rejections: [] },
          ["idle"],
          [broke],
        ]);
      })
  );

  it.effect.each([
    ["pause", "approves"],
    ["pause", "refuses"],
    ["cancel", "approves"],
    ["cancel", "refuses"],
  ] as const)(
    "sends a file queued again with %s while an earlier onBeforeUpload is pending only with the later batch's input, after its hook %s",
    ([command, verdict]) =>
      Effect.gen(function* requeueDuringApproval() {
        receiver();

        let ticket = "A";
        const sentWith: string[] = [];

        const hooks: {
          readonly files: readonly string[];
          readonly input: string;
          readonly decide: (refused: boolean) => void;
        }[] = [];

        const uploader = httpUpload<unknown, NoMeta, string>({
          url: ({ file, input }) => {
            sentWith.push(`${file.name} ${input}`);

            return endpoint;
          },
        }).uploader({
          input: () => ticket,
          onBeforeUpload: ({ files, input }) => {
            const decision = gate<false | undefined>();

            hooks.push({
              decide: (refused) => {
                decision.open(refused ? false : undefined);
              },
              files: files.map(({ name }) => name),
              input,
            });

            return decision.promise;
          },
        });

        uploader.add([pngFile("a.png"), pngFile("b.png")]);
        void uploader.upload();
        yield* poll(() => hooks.length === 1);

        const id = uploader.getSnapshot().files[1]?.id ?? "";

        uploader[command](id);
        ticket = "B";

        if (command === "pause") {
          uploader.resume(id);
        } else {
          uploader.retry(id);
        }

        yield* poll(() => hooks.length === 2);
        hooks[0]?.decide(false);
        yield* quiet;
        hooks[1]?.decide(verdict === "refuses");
        yield* quiet;

        expect({
          files: named(uploader.getSnapshot().files),
          hooks: hooks.map(({ files, input }) => ({ files, input })),
          sentWith,
        }).toStrictEqual({
          files: [
            { name: "a.png", status: "complete" },
            {
              name: "b.png",
              status: verdict === "refuses" ? "idle" : "complete",
            },
          ],
          hooks: [
            { files: ["a.png", "b.png"], input: "A" },
            { files: ["b.png"], input: "B" },
          ],
          sentWith:
            verdict === "refuses" ? ["a.png A"] : ["a.png A", "b.png B"],
        });
      })
  );

  it.effect(
    "sends the file a listener picks to replace a maxFiles 1 file as its transform finishes, from the upload() that was waiting",
    () =>
      Effect.gen(function* replaceAsTransformEnds() {
        const backend = receiver();
        const transformed = gate<File>();
        let replaced = false;

        const uploader = httpUpload({ maxFiles: 1, url: endpoint }).uploader({
          transform: (file) =>
            file.name === "a.png" ? transformed.promise : file,
        });

        uploader.subscribe(({ files: [file] }) => {
          if (file?.name === "a.png" && file.status === "idle" && !replaced) {
            replaced = true;
            uploader.add([pngFile("b.png")]);
          }
        });

        uploader.add([pngFile("a.png")]);

        const uploading = yield* Effect.forkChild(run(uploader.upload));

        yield* quiet;
        transformed.open(pngFile("a.png"));

        const result = yield* Fiber.join(uploading);

        expect([
          result.completed.map(({ name }) => name),
          backend.log(),
        ]).toStrictEqual([["b.png"], ["POST b.png 200"]]);
      })
  );

  it.effect(
    "never starts the transform of a file a listener cancels as the transform before it finishes",
    () =>
      Effect.gen(function* cancelNextTransform() {
        receiver();
        const transformed = gate<File>();
        const started: string[] = [];

        const uploader = gallery().uploader({
          transform: (file) => {
            started.push(file.name);

            return file.name === "a.png" ? transformed.promise : file;
          },
        });

        uploader.subscribe(({ files: [first, second] }) => {
          if (first?.status === "idle" && second?.status === "preparing") {
            uploader.cancel(second.id);
          }
        });

        uploader.add([pngFile("a.png"), pngFile("b.png")]);
        yield* quiet;
        transformed.open(pngFile("a.png"));
        yield* quiet;

        expect([
          started,
          uploader
            .getSnapshot()
            .files.map(({ name, status }) => [name, status]),
        ]).toStrictEqual([
          ["a.png"],
          [
            ["a.png", "idle"],
            ["b.png", "canceled"],
          ],
        ]);
      })
  );
});

const savedFile = (id: string, name = `${id}.jpg`) => ({
  editable: true,
  id,
  meta: { caption: `Saved ${id}` },
  name,
  preview: `https://cdn.example.com/${name}`,
  relativePath: null,
  result: { name },
  size: 5000,
  status: "complete" as const,
  type: "image/jpeg",
});

describe("a saved file added to an uploader", () => {
  it.effect(
    "enters as complete without a restriction check, a hook, a transform or a preview, and upload() resolves it as completed",
    () =>
      Effect.gen(function* addSaved() {
        receiver();
        const hooks: string[] = [];

        const uploader = gallery().uploader({
          onBeforeAdd: (file) => {
            hooks.push(`onBeforeAdd ${file.name}`);

            return file;
          },
          onFileComplete: (file) => {
            hooks.push(`onFileComplete ${file.name}`);
          },
          preview: true,
          transform: (file) => {
            hooks.push(`transform ${file.name}`);

            return file;
          },
        });

        const saved = savedFile("photo-1");

        uploader.add([saved]);

        const added = uploader.getSnapshot();
        const result = yield* run(uploader.upload);

        uploader.add([pngFile("new.png")]);
        yield* until(uploader, ({ files }) => files[1]?.status === "idle");

        const both = yield* run(uploader.upload);

        expect([
          added.files,
          added.status,
          added.rejections,
          result.completed,
          both.completed.map(({ name }) => name),
          hooks,
        ]).toStrictEqual([
          [saved],
          "success",
          [],
          [saved],
          ["photo-1.jpg", "new.png"],
          [
            "onBeforeAdd new.png",
            "transform new.png",
            "onFileComplete new.png",
          ],
        ]);
      })
  );

  it.effect(
    "fills in empty meta, no folder and no preview for a saved file given only its id, name, size, type and result",
    () =>
      Effect.gen(function* addBareSaved() {
        const uploader = gallery().uploader({
          files: [
            {
              id: "photo-1",
              name: "photo-1.jpg",
              result: { name: "photo-1.jpg" },
              size: 5000,
              type: "image/jpeg",
            },
          ],
        });

        const { files, status } = yield* until(
          uploader,
          (snapshot) => snapshot.files.length === 1
        );

        expect([files, status]).toStrictEqual([
          [
            {
              editable: true,
              id: "photo-1",
              meta: {},
              name: "photo-1.jpg",
              preview: null,
              relativePath: null,
              result: { name: "photo-1.jpg" },
              size: 5000,
              status: "complete",
              type: "image/jpeg",
            },
          ],
          "success",
        ]);
      })
  );

  it.effect(
    "leaves the blob: preview URL the app passed unrevoked when the file leaves on remove(id) or reset()",
    () =>
      Effect.gen(function* keepAppPreview() {
        const revoke = vi
          .spyOn(URL, "revokeObjectURL")
          .mockImplementation(constVoid);

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            revoke.mockRestore();
          })
        );

        const uploader = gallery().uploader();

        uploader.add(
          ["photo-1", "photo-2"].map((id) => ({
            ...savedFile(id),
            preview: `blob:https://app.example.com/${id}`,
          }))
        );
        uploader.remove("photo-1");
        uploader.reset();
        yield* quiet;

        expect(revoke.mock.calls).toStrictEqual([]);
      }).pipe(Effect.scoped)
  );

  it.effect(
    "is in the first snapshot when passed as the files option, before anyone subscribes",
    () =>
      Effect.sync(() => {
        const saved = savedFile("photo-1");
        const uploader = gallery().uploader({ files: [saved] });

        expect([
          uploader.getSnapshot().files,
          uploader.getSnapshot().status,
        ]).toStrictEqual([[saved], "success"]);
      })
  );

  it.effect(
    "gives onFileComplete the upload that finished when a listener swaps in a saved file with its id",
    () =>
      Effect.gen(function* swapOnComplete() {
        receiver();

        const completed: string[] = [];
        let swapped = false;

        const uploader = gallery().uploader({
          onFileComplete: (file) => {
            completed.push(file.name);
          },
        });

        uploader.subscribe(({ files: [file] }) => {
          if (!swapped && file?.status === "complete") {
            swapped = true;
            uploader.remove(file.id);
            uploader.add([{ ...savedFile(file.id), meta: {} }]);
          }
        });
        uploader.add([pngFile("new.png")]);
        yield* run(uploader.upload);
        yield* quiet;

        expect([completed, named(uploader.getSnapshot().files)]).toStrictEqual([
          ["new.png"],
          [
            {
              name: `${uploader.getSnapshot().files[0]?.id}.jpg`,
              status: "complete",
            },
          ],
        ]);
      })
  );

  it.effect(
    "keeps a saved or dropped file's relativePath inside a folder, and drops an empty one or one that is not a path inside a folder",
    () =>
      Effect.sync(() => {
        const uploader = gallery().uploader({
          files: [
            { ...savedFile("photo-1"), relativePath: "trip/photo-1.jpg" },
            { ...savedFile("photo-2"), relativePath: "/home/photo-2.jpg" },
            { ...savedFile("photo-3"), relativePath: "trip/../photo-3.jpg" },
            // @ts-expect-error -- a JavaScript caller can restore a saved file whose relativePath is not a string, which the types reject.
            { ...savedFile("photo-4"), relativePath: 4 },
          ],
        });

        const dropped = gallery().uploader();

        dropped.add([
          { file: pngFile("a.png"), relativePath: "" },
          { file: pngFile("b.png"), relativePath: "/home/b.png" },
          { file: pngFile("c.png"), relativePath: "trip/c.png" },
        ]);

        expect(
          [uploader, dropped].map((each) =>
            each
              .getSnapshot()
              .files.map(({ name, relativePath }) => [name, relativePath])
          )
        ).toStrictEqual([
          [
            ["photo-1.jpg", "trip/photo-1.jpg"],
            ["photo-2.jpg", null],
            ["photo-3.jpg", null],
            ["photo-4.jpg", null],
          ],
          [
            ["a.png", null],
            ["b.png", null],
            ["c.png", "trip/c.png"],
          ],
        ]);
      })
  );

  it.effect(
    "sends nothing for a queued file when a cancel() made from another file's abort stops it before its turn",
    () =>
      Effect.gen(function* cancelFromAbort() {
        const backend = receiver();
        const signing = gate<null>();

        const uploader = httpUpload({
          headers: ({ file, signal }) => {
            if (file.name !== "first.png") {
              return {};
            }

            signal.addEventListener("abort", () => {
              uploader.cancel();
            });
            signing.open(null);

            return gate<Readonly<Record<string, string>>>().promise;
          },
          url: endpoint,
        }).uploader({ concurrency: 1 });

        uploader.add([pngFile("first.png"), pngFile("second.png")]);

        const done = uploader.upload();

        yield* run(() => signing.promise);
        uploader.cancel(uploader.getSnapshot().files[0]?.id);

        const { canceled } = yield* run(() => done);

        yield* quiet;

        expect([canceled.map(({ name }) => name), backend.log()]).toStrictEqual(
          [["first.png", "second.png"], []]
        );
      })
  );

  it.effect(
    "shows a transformed file as idle before a waiting upload() sends it, so a listener can still remove it",
    () =>
      Effect.gen(function* idleBeforeSend() {
        const backend = receiver();
        const transform = gate<File>();

        const uploader = httpUpload({ url: endpoint }).uploader({
          transform: () => transform.promise,
        });

        uploader.subscribe(({ files: [file] }) => {
          if (file?.status === "idle") {
            uploader.remove(file.id);
          }
        });
        uploader.add([pngFile("picked.png")]);

        const done = uploader.upload();

        transform.open(pngFile("transformed.png"));

        const { completed } = yield* run(() => done);

        expect([completed, backend.log()]).toStrictEqual([[], []]);
      })
  );

  it.effect(
    "settles upload() when meta throws for a file an awaited onBeforeAdd let in",
    () =>
      Effect.gen(function* metaThrowsLate() {
        const backend = receiver();
        const decision = gate<File>();

        const uploader = httpUpload<unknown, Caption>({
          url: endpoint,
        }).uploader({
          meta: () => {
            throw new Error("the caption store is down");
          },
          onBeforeAdd: () => decision.promise,
        });

        uploader.add([pngFile("picked.png")]);

        const done = uploader.upload();

        decision.open(pngFile("accepted.png"));

        expect([yield* run(() => done), backend.log()]).toStrictEqual([
          { canceled: [], completed: [], failed: [], rejections: [] },
          [],
        ]);
      })
  );

  it.effect(
    "sends a file a listener adds and uploads as another completes, also when onFileComplete throws",
    () =>
      Effect.gen(function* uploadFromCompletion() {
        const backend = receiver();
        const uploads: Promise<unknown>[] = [];

        const uploader = httpUpload({ url: endpoint }).uploader({
          onFileComplete: () => {
            throw new Error("the completion hook broke");
          },
        });

        uploader.subscribe(({ files: [file] }) => {
          if (uploads.length === 1 && file?.status === "complete") {
            uploader.add([pngFile("second.png")]);
            uploads.push(uploader.upload());
          }
        });
        uploader.add([pngFile("first.png")]);
        uploads.push(uploader.upload());

        yield* poll(() => uploads.length === 2);
        yield* run(() => Promise.all(uploads));

        expect(backend.log()).toStrictEqual([
          "POST first.png 200",
          "POST second.png 200",
        ]);
      })
  );

  it.effect(
    "settles an upload() when its file finishes, while a later upload() still waits for an onBeforeAdd answer",
    () =>
      Effect.gen(function* earlierUploadSettles() {
        const backend = receiver(() => "hold");
        const dialog = gate<File | false>();
        const order: string[] = [];

        const uploader = httpUpload({ url: endpoint }).uploader({
          onBeforeAdd: (file) =>
            file.name === "first.png" ? file : dialog.promise,
        });

        uploader.add([pngFile("first.png")]);

        const first = uploader.upload();

        yield* poll(() => backend.open().length === 1);
        uploader.add([pngFile("second.png")]);

        const second = uploader.upload();

        const settled = yield* Effect.forkChild(
          Effect.all(
            [first, second].map((upload, index) =>
              run(() => upload).pipe(
                Effect.flatMap(({ completed }) =>
                  Effect.sync(() => {
                    order.push(
                      `upload ${index + 1} completed ${completed.map(({ name }) => name).join(",")}`
                    );
                  })
                )
              )
            ),
            { concurrency: "unbounded" }
          )
        );

        yield* quiet;
        backend.open()[0]?.respond(200, { name: "first.png" });
        yield* quiet;
        yield* quiet;
        order.push("the dialog answers");
        dialog.open(false);
        yield* Fiber.join(settled);

        expect(order).toStrictEqual([
          "upload 1 completed first.png",
          "the dialog answers",
          "upload 2 completed first.png",
        ]);
      })
  );

  it.effect(
    "notifies listeners once per change they can see while a queued file waits for its turn",
    () =>
      Effect.gen(function* noRepeatedSnapshot() {
        const backend = receiver(() => "hold");
        const seen: string[] = [];

        const uploader = httpUpload({ url: endpoint }).uploader({
          concurrency: 1,
        });

        uploader.add([pngFile("first.png")]);
        void uploader.upload();
        yield* poll(() => backend.open().length === 1);
        uploader.subscribe((snapshot) => {
          seen.push(JSON.stringify(snapshot));
        });
        uploader.add([pngFile("second.png")]);
        void uploader.upload();
        yield* quiet;
        yield* quiet;

        expect([
          seen.map((snapshot) => snapshot.match(/"status":"\w+"/gu)?.join(" ")),
          seen.filter((snapshot, at) => snapshot === seen[at - 1]),
        ]).toStrictEqual([
          [
            '"status":"uploading" "status":"idle" "status":"uploading"',
            '"status":"uploading" "status":"queued" "status":"uploading"',
          ],
          [],
        ]);
      })
  );

  it.effect(
    "cancels a ready file that autoUpload holds until the rest of its add is transformed",
    () =>
      Effect.gen(function* cancelBeforeAutoUpload() {
        const backend = receiver();
        const slow = gate<File>();

        const uploader = httpUpload({ url: endpoint }).uploader({
          autoUpload: true,
          transform: (file) => (file.name === "slow.png" ? slow.promise : file),
        });

        uploader.add([pngFile("ready.png"), pngFile("slow.png")]);

        const held = yield* until(
          uploader,
          ({ files }) => files[0]?.status === "idle"
        );

        uploader.cancel(held.files[0]?.id);
        slow.open(pngFile("slow.png"));
        yield* until(uploader, ({ status }) => status === "success");

        expect([
          held.status,
          uploader
            .getSnapshot()
            .files.map(({ name, status }) => `${name} ${status}`),
          backend.log(),
        ]).toStrictEqual([
          "uploading",
          ["ready.png canceled", "slow.png complete"],
          ["POST slow.png 200"],
        ]);
      })
  );

  it.effect(
    "pauses a ready file that a waiting upload() is about to send, and sends it on resume",
    () =>
      Effect.gen(function* pauseBeforeWaitingUpload() {
        const backend = receiver();
        const slow = gate<File>();

        const uploader = httpUpload({ url: endpoint }).uploader({
          transform: (file) => (file.name === "slow.png" ? slow.promise : file),
        });

        uploader.add([pngFile("ready.png"), pngFile("slow.png")]);

        const done = uploader.upload();

        const held = yield* until(
          uploader,
          ({ files }) => files[0]?.status === "idle"
        );

        uploader.pause(held.files[0]?.id);
        slow.open(pngFile("slow.png"));

        const waiting = yield* until(
          uploader,
          ({ files }) => files[1]?.status === "complete"
        );

        const sent = backend.log();

        uploader.resume(held.files[0]?.id);

        const { completed } = yield* run(() => done);

        expect([
          waiting.files.map(({ name, status }) => `${name} ${status}`),
          sent,
          completed.map(({ name }) => name),
          backend.log(),
        ]).toStrictEqual([
          ["ready.png paused", "slow.png complete"],
          ["POST slow.png 200"],
          ["ready.png", "slow.png"],
          ["POST slow.png 200", "POST ready.png 200"],
        ]);
      })
  );

  it.effect("uploads a File that carries a status property of its own", () =>
    Effect.gen(function* taggedFile() {
      const backend = receiver();

      const tagged = Object.assign(pngFile("tagged.png"), {
        status: "pending",
      });

      const result = yield* run(() => gallery().upload([tagged]));

      expect([
        result.completed.map(({ name }) => name),
        backend.log(),
      ]).toStrictEqual([["tagged.png"], ["POST tagged.png 200"]]);
    })
  );
});

describe("httpUpload(...).uploader options", () => {
  it.each([
    [
      { concurrency: 0 },
      "sendwich uploader option concurrency is not a whole number of 1 or more. Pass how many files upload at once, such as 3.",
    ],
    [
      { preview: { size: 0 } },
      "sendwich uploader option preview.size is not a whole number of 1 or more. Pass the longest side of each preview in pixels, such as 200.",
    ],
    [
      { retry: { attempts: 0 } },
      "sendwich uploader option retry.attempts is not a whole number of 1 or more. Pass how many times to try each file, such as 3.",
    ],
    [
      { source: { accept: [] } },
      "sendwich uploader option source.accept is not valid: accept lists no types. Leave accept out to take files of any type.",
    ],
    [
      { source: { maxSize: "40 MB" } },
      'sendwich uploader option source.maxSize is not valid: "40 MB" is not a size. Write digits and then one of B, KB, MB, GB, KiB, MiB and GiB with no space between, such as "4MB" or "1.5GiB", or a byte count such as 4000000.',
    ],
  ])("throws a TypeError naming the option for %j", (options, message) => {
    expect(() =>
      // @ts-expect-error -- the test passes options a JavaScript caller could, which the types reject.
      httpUpload({ url: "https://api.example.com/photos" }).uploader(options)
    ).toThrow(new TypeError(message));
  });
});
