import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { constVoid } from "effect/Function";
import { httpUpload } from "puppy/client";
import type { CanceledFile } from "puppy/client";
import { expectTypeOf, vi } from "vitest";

import type { Answer, Sent } from "./fixtures.js";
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

const avatar = () => httpUpload({ ...limits, maxFiles: 1 });

type Avatar = ReturnType<typeof avatar>;

const heicToPng = (file: File) =>
  file.type === "image/heic" ? new Blob([png], { type: "image/png" }) : file;

const refusing =
  (name: string) =>
  (sent: Sent): Answer =>
    sent.name === name ? { body: null, status: 415 } : echo(sent);

const named = (
  files: readonly { readonly name: string; readonly status: string }[]
) => files.map(({ name, status }) => ({ name, status }));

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
    "walks three files through idle, queued, uploading and complete while status reads uploading then done",
    () =>
      Effect.gen(function* uploadThree() {
        const backend = receiver();
        const uploader = gallery().uploader();
        const transitions = new Map<string, string[]>();
        const statuses: string[] = [];

        uploader.subscribe(({ files, status }) => {
          if (statuses.at(-1) !== status) {
            statuses.push(status);
          }

          for (const file of files) {
            const seen = transitions.get(file.name) ?? [];

            if (seen.at(-1) !== file.status) {
              transitions.set(file.name, [...seen, file.status]);
            }
          }
        });

        uploader.add([pngFile("a.png"), pngFile("b.png"), pngFile("c.png")]);

        const added = yield* until(uploader, ({ files }) => files.length === 3);

        expect(uploader.getSnapshot()).toBe(added);

        const result = yield* run(uploader.upload);
        const lifecycle = ["idle", "queued", "uploading", "complete"];

        expect(Object.fromEntries(transitions)).toStrictEqual({
          "a.png": lifecycle,
          "b.png": lifecycle,
          "c.png": lifecycle,
        });
        expect(statuses).toStrictEqual(["idle", "uploading", "done"]);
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
    "replaces the previous rejections on each add and carries the custom size message",
    () =>
      Effect.gen(function* rejectFiles() {
        receiver();
        const uploader = gallery().uploader();
        const big = pngFile("big.png", new Uint8Array(1001).fill(1));
        const pdf = new File([png], "notes.pdf", { type: "application/pdf" });

        uploader.add([big, pdf]);

        const first = yield* until(
          uploader,
          ({ rejections }) => rejections.length === 2
        );

        expect(first.rejections).toStrictEqual([
          {
            file: big,
            id: fileId,
            maxSize: 1000,
            message: "big.png is too big. Pick a photo under 1 KB.",
            reason: "size",
            size: 1001,
          },
          {
            accept: ["image/png"],
            file: pdf,
            id: fileId,
            message:
              "notes.pdf is not an accepted type. Accepted types: image/png.",
            reason: "type",
          },
        ]);

        const four = [1, 2, 3, 4].map((n) => pngFile(`${n}.png`));

        uploader.add(four);

        const second = yield* until(
          uploader,
          ({ files }) => files.length === 3
        );

        expect(second.files.map((file) => file.name)).toStrictEqual([
          "1.png",
          "2.png",
          "3.png",
        ]);
        expect(second.rejections).toStrictEqual([
          {
            file: four[3],
            id: fileId,
            maxFiles: 3,
            message: "4.png was left out. This upload takes at most 3 files.",
            reason: "count",
          },
        ]);
      })
  );

  it.effect(
    "dismisses one rejection by id, and every rejection without one",
    () =>
      Effect.gen(function* dismissRejections() {
        receiver();
        const uploader = gallery().uploader();

        const names = () =>
          uploader.getSnapshot().rejections.map(({ file }) => file.name);

        uploader.add([
          pngFile("big.png", new Uint8Array(1001).fill(1)),
          new File([png], "notes.pdf", { type: "application/pdf" }),
          new File([png], "slides.pdf", { type: "application/pdf" }),
        ]);

        const added = yield* until(
          uploader,
          ({ rejections }) => rejections.length === 3
        );

        uploader.dismissRejection(added.rejections[1]?.id ?? "");
        const afterOne = names();

        uploader.dismissRejection("no-such-file");
        const afterUnknown = names();

        uploader.dismissRejection();

        expect([afterOne, afterUnknown, names()]).toStrictEqual([
          ["big.png", "slides.pdf"],
          ["big.png", "slides.pdf"],
          [],
        ]);
      })
  );

  it.effect(
    "replaces the current file when maxFiles is 1, with no count rejection",
    () =>
      Effect.gen(function* replaceAvatar() {
        receiver();
        const uploader = avatar().uploader({ autoUpload: true });

        uploader.add([pngFile("first.png")]);

        yield* until(uploader, ({ status }) => status === "done");

        uploader.add([pngFile("second.png")]);

        const replaced = yield* until(
          uploader,
          ({ files, status }) =>
            files[0]?.name === "second.png" && status === "done"
        );

        expect(named(replaced.files)).toStrictEqual([
          { name: "second.png", status: "complete" },
        ]);
        expect(replaced.rejections).toStrictEqual([]);
      })
  );

  it.effect(
    "keeps the current file when maxFiles is 1 and a transform is set but the new file is not a sourceAccept type, else not an accept type",
    () =>
      Effect.gen(function* keepAvatar() {
        receiver();
        const pdf = new File([png], "notes.pdf", { type: "application/pdf" });
        const heic = new File([jpeg], "photo.heic", { type: "image/heic" });

        const refusedOn = (uploader: ReturnType<Avatar["uploader"]>) =>
          Effect.gen(function* addRefused() {
            uploader.add([pngFile("first.png")]);
            yield* until(uploader, ({ status }) => status === "done");
            uploader.add([pdf, heic]);
            yield* quiet;

            const { files, rejections } = uploader.getSnapshot();

            return { files: named(files), rejections };
          });

        const outcomes = [
          yield* refusedOn(
            avatar().uploader({
              autoUpload: true,
              sourceAccept: ["image/png", "image/heic"],
              transform: heicToPng,
            })
          ),
          yield* refusedOn(
            avatar().uploader({ autoUpload: true, transform: heicToPng })
          ),
        ];

        expect(outcomes).toStrictEqual([
          {
            files: [{ name: "photo.png", status: "complete" }],
            rejections: [
              {
                accept: ["image/png", "image/heic"],
                file: pdf,
                id: fileId,
                message:
                  "notes.pdf is not an accepted type. Accepted types: image/png, image/heic.",
                reason: "type",
              },
            ],
          },
          {
            files: [{ name: "first.png", status: "complete" }],
            rejections: [
              {
                accept: ["image/png"],
                file: pdf,
                id: fileId,
                message:
                  "notes.pdf is not an accepted type. Accepted types: image/png.",
                reason: "type",
              },
              {
                accept: ["image/png"],
                file: heic,
                id: fileId,
                message:
                  "photo.heic is not an accepted type. Accepted types: image/png.",
                reason: "type",
              },
            ],
          },
        ]);
      })
  );

  it.effect(
    "fails a file the endpoint refuses as invalid_type once, without retrying",
    () =>
      Effect.gen(function* refuseFake() {
        const backend = receiver(refusing("fake.png"));
        const uploader = gallery().uploader({ retry: { attempts: 3 } });

        uploader.add([pngFile("fake.png", jpeg)]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const result = yield* run(uploader.upload);

        expect(
          result.failed.map(({ attempts, error, name }) => ({
            attempts,
            code: error.code,
            name,
            retryable: error.retryable,
          }))
        ).toStrictEqual([
          {
            attempts: 1,
            code: "invalid_type",
            name: "fake.png",
            retryable: false,
          },
        ]);
        expect(backend.log()).toStrictEqual(["POST fake.png 415"]);
      })
  );

  it.live(
    "retries a request that lost the network after the backoff and completes",
    () =>
      Effect.gen(function* retryDropped() {
        yield* fakeTime;

        const backend = receiver((sent) =>
          backend.sent.indexOf(sent) === 0 ? "drop" : echo(sent)
        );

        const uploader = gallery().uploader({ retry: { attempts: 3 } });

        uploader.add([pngFile("a.png")]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const done = yield* Effect.forkChild(run(uploader.upload));

        yield* poll(() => backend.sent[0]?.state() === "dropped");
        yield* quiet;

        expect(uploader.getSnapshot().files[0]?.status).toBe("uploading");

        yield* advance(999);
        const backingOff = backend.log();

        yield* advance(1);

        const result = yield* Fiber.join(done);

        expect([
          backingOff,
          result.completed.map((file) => file.name),
          backend.log(),
        ]).toStrictEqual([
          ["POST a.png dropped"],
          ["a.png"],
          ["POST a.png dropped", "POST a.png 200"],
        ]);
      })
  );

  it.effect("cancels one file mid-upload and aborts its request", () =>
    Effect.gen(function* cancelOne() {
      const backend = receiver((sent) =>
        sent.name === "held.png" ? "hold" : echo(sent)
      );

      const uploader = gallery().uploader({ concurrency: 1 });

      uploader.add([pngFile("held.png"), pngFile("next.png")]);
      yield* until(uploader, ({ files }) => files.length === 2);

      const done = yield* Effect.forkChild(run(uploader.upload));

      yield* poll(() => backend.sent.length === 1);
      uploader.cancel(uploader.getSnapshot().files[0]?.id);

      const result = yield* Fiber.join(done);

      expect(named(uploader.getSnapshot().files)).toStrictEqual([
        { name: "held.png", status: "canceled" },
        { name: "next.png", status: "complete" },
      ]);
      expect(result.completed.map((file) => file.name)).toStrictEqual([
        "next.png",
      ]);
      expect(backend.log()).toStrictEqual([
        "POST held.png aborted",
        "POST next.png 200",
      ]);
    })
  );

  it.effect(
    "uploads a file canceled mid-upload again on retry(id), and leaves it canceled on retry()",
    () =>
      Effect.gen(function* retryCanceled() {
        let held = true;

        const backend = receiver((sent) => (held ? "hold" : echo(sent)));
        const uploader = gallery().uploader();

        uploader.add([pngFile("a.png")]);

        const added = yield* until(uploader, ({ files }) => files.length === 1);

        const id = added.files[0]?.id ?? "";
        const first = yield* Effect.forkChild(run(uploader.upload));

        yield* poll(() => backend.sent.length === 1);
        uploader.cancel(id);
        yield* Fiber.join(first);
        uploader.retry();
        yield* quiet;

        const afterRetryAll = named(uploader.getSnapshot().files);

        held = false;
        uploader.retry(id);
        yield* quiet;

        const done = uploader.getSnapshot();

        expect([afterRetryAll, named(done.files), backend.log()]).toStrictEqual(
          [
            [{ name: "a.png", status: "canceled" }],
            [{ name: "a.png", status: "complete" }],
            ["POST a.png aborted", "POST a.png 200"],
          ]
        );
      })
  );

  it.effect(
    "runs the transform again on retry(id) for a file canceled while it was preparing, and uploads its output",
    () =>
      Effect.gen(function* retryPreparing() {
        const backend = receiver();
        const started: string[] = [];
        const statuses: string[] = [];

        const uploader = gallery().uploader({
          transform: (file) => {
            started.push(file.name);

            return started.length === 1
              ? gate<File>().promise
              : pngFile("resized.png");
          },
        });

        uploader.subscribe(({ files: [file] }) => {
          if (file !== undefined && statuses.at(-1) !== file.status) {
            statuses.push(file.status);
          }
        });

        uploader.add([pngFile("photo.png")]);
        yield* poll(() => started.length === 1);

        const id = uploader.getSnapshot().files[0]?.id ?? "";

        uploader.cancel(id);
        uploader.retry(id);
        yield* quiet;

        const done = uploader.getSnapshot();

        expect([
          started,
          statuses,
          done.files.map((file) =>
            file.status === "complete" ? [file.name, file.result] : file.status
          ),
          backend.log(),
        ]).toStrictEqual([
          ["photo.png", "photo.png"],
          [
            "preparing",
            "canceled",
            "preparing",
            "idle",
            "queued",
            "uploading",
            "complete",
          ],
          [["resized.png", { name: "resized.png" }]],
          ["POST resized.png 200"],
        ]);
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
    "runs the transform again on retry(id) after it threw, and uploads its output",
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
              ? [
                  file.name,
                  file.error.code,
                  file.error.message,
                  file.error.detail,
                ]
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
            [
              "photo.png",
              "transform",
              "This file could not be prepared for upload.",
              "The transform option of the uploader threw for photo.png: the decoder crashed. Fix the transform, or catch the error and return the file unchanged.",
            ],
          ],
          [["resized.png", { name: "resized.png" }]],
          ["POST resized.png 200"],
        ]);
      })
  );

  it.effect(
    "reports done once every file finished, canceled and failed ones included, lists only the failed file in failed, and idle again on the next add",
    () =>
      Effect.gen(function* settleMixed() {
        const backend = receiver((sent) =>
          sent.name === "held.png" ? "hold" : refusing("fake.png")(sent)
        );

        const uploader = gallery().uploader({ concurrency: 1 });

        uploader.add([
          pngFile("held.png"),
          pngFile("fake.png", jpeg),
          pngFile("next.png"),
        ]);
        yield* until(uploader, ({ files }) => files.length === 3);

        const done = yield* Effect.forkChild(run(uploader.upload));

        yield* poll(() => backend.sent.length === 1);
        const uploading = uploader.getSnapshot().status;

        uploader.cancel(uploader.getSnapshot().files[0]?.id);
        yield* Fiber.join(done);

        const settled = uploader.getSnapshot();

        const canceled = settled.files.flatMap((file) =>
          file.status === "canceled" ? [file] : []
        );

        expectTypeOf(canceled).toEqualTypeOf<CanceledFile<Caption>[]>();

        uploader.remove(canceled[0]?.id ?? "");
        uploader.add([pngFile("late.png")]);

        const again = yield* until(
          uploader,
          ({ files }) => files.at(-1)?.name === "late.png"
        );

        expect([
          uploading,
          settled.status,
          named(settled.files),
          named(settled.failed),
          canceled.map(({ name }) => name),
          again.status,
        ]).toStrictEqual([
          "uploading",
          "done",
          [
            { name: "held.png", status: "canceled" },
            { name: "fake.png", status: "failed" },
            { name: "next.png", status: "complete" },
          ],
          [{ name: "fake.png", status: "failed" }],
          ["held.png"],
          "idle",
        ]);
      })
  );

  it.effect(
    "reports done with every file in failed when every upload fails, the same list upload() resolves with",
    () =>
      Effect.gen(function* everyFileFails() {
        receiver(() => ({ body: null, status: 415 }));
        const uploader = gallery().uploader();

        uploader.add([pngFile("a.png"), pngFile("b.png")]);
        yield* until(uploader, ({ files }) => files.length === 2);

        const result = yield* run(uploader.upload);
        const settled = uploader.getSnapshot();

        uploader.add([pngFile("big.png", new Uint8Array(1001).fill(1))]);

        const rejected = uploader.getSnapshot();

        expect([
          settled.status,
          named(settled.failed),
          settled.failed.map(({ error }) => error.code),
          result.failed,
          rejected.rejections.length,
          rejected.failed,
        ]).toStrictEqual([
          "done",
          [
            { name: "a.png", status: "failed" },
            { name: "b.png", status: "failed" },
          ],
          ["invalid_type", "invalid_type"],
          settled.failed,
          1,
          settled.failed,
        ]);
        expect(rejected.failed).toBe(settled.failed);
      })
  );

  it.effect(
    "destroy aborts in-flight requests, leaves upload() pending and stops emitting",
    () =>
      Effect.gen(function* destroyMidUpload() {
        const backend = receiver(() => "hold");
        const uploader = gallery().uploader();
        let emissions = 0;

        uploader.add([pngFile("a.png"), pngFile("b.png")]);
        yield* until(uploader, ({ files }) => files.length === 2);

        const done = yield* Effect.forkChild(Effect.exit(run(uploader.upload)));

        yield* poll(() => backend.sent.length === 2);
        uploader.subscribe(() => {
          emissions += 1;
        });

        uploader.destroy();
        uploader.add([pngFile("late.png")]);
        uploader.cancel();

        yield* quiet;
        const later = yield* Effect.forkChild(run(uploader.upload));

        yield* quiet;

        expect([done.pollUnsafe(), later.pollUnsafe()]).toStrictEqual([
          undefined,
          undefined,
        ]);
        expect(backend.log()).toStrictEqual([
          "POST a.png aborted",
          "POST b.png aborted",
        ]);
        expect(emissions).toBe(0);
        expect(uploader.getSnapshot().files).toHaveLength(2);
      })
  );

  it.live(
    "emits progress at most once per 100 ms tick, and never backwards while an automatic retry resends the file",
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
        yield* advance(1000);
        yield* poll(() => backend.sent.length === 2);
        yield* quiet;
        report(1, 0);
        yield* advance(100);
        backend.sent[1]?.progress(2000);
        yield* advance(100);

        expect([unticked, ticked, loaded]).toStrictEqual([
          [0],
          [0, 1000],
          [0, 1000, 2000],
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
    "checks type and size on the transformed file and fails a throwing transform with code transform",
    () =>
      Effect.gen(function* transformFiles() {
        receiver();
        const photo = new File([jpeg], "photo.jpg", { type: "image/jpeg" });
        const statuses: string[] = [];

        const converted = avatar().uploader({
          sourceAccept: ["image/jpeg"],
          transform: () => new Blob([png], { type: "image/png" }),
        });

        converted.subscribe(({ files }) => {
          const status = files[0]?.status;

          if (status !== undefined && statuses.at(-1) !== status) {
            statuses.push(status);
          }
        });

        converted.add([photo]);
        yield* until(converted, ({ files }) => files[0]?.status === "idle");
        yield* quiet;

        const result = yield* run(converted.upload);

        const broken = avatar().uploader({
          sourceAccept: ["image/jpeg"],
          transform: () => {
            throw new Error("canvas is not available");
          },
        });

        broken.add([photo]);

        const failed = yield* until(
          broken,
          ({ files }) => files[0]?.status === "failed"
        );

        expect(statuses).toStrictEqual([
          "preparing",
          "idle",
          "queued",
          "uploading",
          "complete",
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
        expect(
          failed.files.map((file) =>
            file.status === "failed"
              ? { attempts: file.attempts, error: file.error, name: file.name }
              : file.status
          )
        ).toStrictEqual([
          {
            attempts: 0,
            error: {
              code: "transform",
              detail:
                "The transform option of the uploader threw for photo.jpg: canvas is not available. Fix the transform, or catch the error and return the file unchanged.",
              message: "This file could not be prepared for upload.",
              retryable: false,
            },
            name: "photo.jpg",
          },
        ]);
      })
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
          { completed: [], error: null, failed: [], rejections: [] },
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
    "returns the batch to idle with the batch error when its requests cannot be built, until reset clears it",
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

        uploader.add([pngFile("a.png")]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const result = yield* run(uploader.upload);

        const error = {
          code: "server",
          detail:
            "puppy/client could not build the form fields from the fields option of httpUpload: the album is gone. Return an object of field names to string values.",
          message: "The upload did not go through. Try again later.",
          retryable: false,
        };

        const refused = uploader.getSnapshot();

        uploader.reset();

        const cleared = uploader.getSnapshot();

        expect(result).toStrictEqual({
          completed: [],
          error,
          failed: [],
          rejections: [],
        });
        expect([
          refused.error,
          named(refused.files),
          refused.status,
          cleared.error,
          cleared.files,
          cleared.status,
        ]).toStrictEqual([
          error,
          [{ name: "a.png", status: "idle" }],
          "idle",
          null,
          [],
          "idle",
        ]);
        expect(backend.sent).toStrictEqual([]);
      })
  );

  it.effect(
    "lists the dropped folder path and the plain file's own, synchronously after add",
    () =>
      Effect.sync(() => {
        receiver();
        const uploader = gallery().uploader();

        uploader.add([
          { file: pngFile("a.png"), relativePath: "trip/day-1/a.png" },
          pngFile("b.png"),
        ]);

        expect(
          uploader
            .getSnapshot()
            .files.map(({ name, relativePath, status }) => [
              name,
              relativePath,
              status,
            ])
        ).toStrictEqual([
          ["a.png", "trip/day-1/a.png", "idle"],
          ["b.png", null, "idle"],
        ]);
      })
  );

  it.effect(
    "starts from a snapshot with the handle's restrictions, and sends nothing until upload",
    () =>
      Effect.gen(function* firstSnapshot() {
        const backend = receiver();
        const uploader = gallery().uploader();
        const first = uploader.getSnapshot();

        const views: number[] = [];

        uploader.subscribe(({ files }) => {
          views.push(files.length);
        });
        yield* quiet;

        expect([
          first,
          uploader.getSnapshot(),
          views,
          backend.sent,
        ]).toStrictEqual([
          {
            accept: ["image/png"],
            error: null,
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
        const portrait = avatar().uploader();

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

  it.effect(
    "lists sourceAccept as the picker's accept, else the handle's accept, from the first snapshot",
    () =>
      Effect.sync(() => {
        receiver();

        expect([
          gallery().uploader().getSnapshot().accept,
          gallery()
            .uploader({ sourceAccept: ["image/png", "image/heic"] })
            .getSnapshot().accept,
        ]).toStrictEqual([["image/png"], ["image/png", "image/heic"]]);
      })
  );

  it.effect(
    "settles upload() and aborts onBeforeUpload's signal when cancel, remove or reset empties the batch it holds",
    () =>
      Effect.gen(function* emptyBatch() {
        const commands = ["cancel", "remove", "reset"] as const;
        const outcomes: unknown[] = [];

        for (const command of commands) {
          const backend = receiver();
          const signals: AbortSignal[] = [];

          const uploader = gallery().uploader({
            onBeforeUpload: ({ signal }) => {
              signals.push(signal);

              return gate<undefined>().promise;
            },
          });

          uploader.add([pngFile("a.png")]);

          const added = yield* until(
            uploader,
            ({ files }) => files.length === 1
          );

          const done = yield* Effect.forkChild(run(uploader.upload));
          const id = added.files[0]?.id ?? "";

          yield* poll(() => signals.length === 1);

          if (command === "reset") {
            uploader.reset();
          } else {
            uploader[command](id);
          }

          const result = yield* Fiber.join(done);

          outcomes.push({
            aborted: signals.map((signal) => signal.aborted),
            command,
            files: uploader.getSnapshot().files.map((file) => file.status),
            result,
            sent: backend.sent.length,
          });
        }

        const settled = {
          completed: [],
          error: null,
          failed: [],
          rejections: [],
        };

        expect(outcomes).toStrictEqual([
          {
            aborted: [true],
            command: "cancel",
            files: ["canceled"],
            result: settled,
            sent: 0,
          },
          {
            aborted: [true],
            command: "remove",
            files: [],
            result: settled,
            sent: 0,
          },
          {
            aborted: [true],
            command: "reset",
            files: [],
            result: settled,
            sent: 0,
          },
        ]);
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

        expect(result).toStrictEqual({
          completed: [],
          error: null,
          failed: [],
          rejections: [],
        });
        expect(uploader.getSnapshot().files[0]?.status).toBe("canceled");
        expect(hooked).toStrictEqual([]);
        expect(backend.sent).toStrictEqual([]);
      })
  );

  it.effect(
    "stops a notification pass for listeners a listener unsubscribes or destroys",
    () =>
      Effect.gen(function* stopPass() {
        const delivered: Record<string, number[]> = {};

        for (const action of ["destroy", "unsubscribe"] as const) {
          receiver();
          const uploader = gallery().uploader();
          const later: number[] = [];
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
              later.push(files.length);
            })
          );

          uploader.add([pngFile("a.png")]);
          yield* quiet;
          delivered[action] = later;
        }

        expect(delivered).toStrictEqual({ destroy: [], unsubscribe: [] });
      })
  );

  it.effect(
    "delivers the latest snapshot last to every listener when a listener cancels during a notification",
    () =>
      Effect.gen(function* cancelInListener() {
        const backend = receiver();
        const uploader = gallery().uploader();
        const statuses: string[] = [];
        let last = uploader.getSnapshot();

        uploader.subscribe(({ files: [file] }) => {
          if (file?.status === "uploading") {
            uploader.cancel(file.id);
          }
        });

        uploader.subscribe((snapshot) => {
          last = snapshot;

          const status = snapshot.files[0]?.status;

          if (status !== undefined && statuses.at(-1) !== status) {
            statuses.push(status);
          }
        });

        uploader.add([pngFile("a.png")]);
        yield* until(uploader, ({ files }) => files.length === 1);
        yield* run(uploader.upload);

        expect(statuses).toStrictEqual(["idle", "queued", "canceled"]);
        expect(last).toBe(uploader.getSnapshot());
        expect(backend.sent).toStrictEqual([]);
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

        const done = yield* until(uploader, ({ status }) => status === "done");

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
          if (status === "done") {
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
        ]).toStrictEqual([["a.png"], "done", [broke]]);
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
          { completed: [], error: null, failed: [], rejections: [] },
          ["idle"],
          [broke],
        ]);
      })
  );
});

const savedFile = (id: string, name = `${id}.jpg`) => ({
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
    "enters as complete without a request, a restriction check, a hook, a transform or a preview, and takes no share of progress",
    () =>
      Effect.gen(function* addSaved() {
        const backend = receiver();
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
          added.progress.total,
          added.rejections,
          result.completed,
          both.completed.map(({ name }) => name),
          uploader.getSnapshot().progress.total,
          hooks,
          backend.log(),
        ]).toStrictEqual([
          [saved],
          "done",
          0,
          [],
          [saved],
          ["photo-1.jpg", "new.png"],
          12,
          [
            "onBeforeAdd new.png",
            "transform new.png",
            "onFileComplete new.png",
          ],
          ["POST new.png 200"],
        ]);
      })
  );

  it.effect(
    "changes nothing and notifies no listener when the store already holds its id",
    () =>
      Effect.gen(function* addSavedTwice() {
        const uploader = gallery().uploader();
        const saved = savedFile("photo-1");
        let notified = 0;

        uploader.add([saved]);

        const before = uploader.getSnapshot();

        uploader.subscribe(() => {
          notified += 1;
        });
        uploader.add([{ ...saved, name: "renamed.jpg" }]);
        uploader.add([saved, saved]);
        yield* quiet;

        expect([uploader.getSnapshot() === before, notified]).toStrictEqual([
          true,
          0,
        ]);
      })
  );

  it.effect(
    "takes a maxFiles slot, so a later add is refused once the saved and new files fill them",
    () =>
      Effect.gen(function* countSaved() {
        const uploader = gallery().uploader();

        uploader.add([savedFile("photo-1"), savedFile("photo-2")]);
        uploader.add([pngFile("a.png"), pngFile("b.png")]);
        yield* quiet;

        const { files, rejections } = uploader.getSnapshot();

        expect([
          named(files),
          rejections.map(({ file, reason }) => [file.name, reason]),
        ]).toStrictEqual([
          [
            { name: "photo-1.jpg", status: "complete" },
            { name: "photo-2.jpg", status: "complete" },
            { name: "a.png", status: "idle" },
          ],
          [["b.png", "count"]],
        ]);
      })
  );

  it.effect(
    "replaces the file under maxFiles 1, keeps the last of several saved files, and gives way to a new pick",
    () =>
      Effect.gen(function* replaceSaved() {
        const uploader = avatar().uploader();
        const names = () => named(uploader.getSnapshot().files);

        uploader.add([pngFile("a.png")]);
        uploader.add(
          ["photo-1", "photo-2"].map((id) => ({ ...savedFile(id), meta: {} }))
        );

        const restored = names();

        uploader.add([pngFile("b.png")]);
        yield* quiet;

        expect([restored, names()]).toStrictEqual([
          [{ name: "photo-2.jpg", status: "complete" }],
          [{ name: "b.png", status: "idle" }],
        ]);
      })
  );

  it.effect(
    "leaves the store on remove(id) and reset(), and keeps the preview URL the app passed",
    () =>
      Effect.gen(function* dropSaved() {
        const revoke = vi
          .spyOn(URL, "revokeObjectURL")
          .mockImplementation(constVoid);

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            revoke.mockRestore();
          })
        );

        const uploader = gallery().uploader();

        uploader.add([savedFile("photo-1"), savedFile("photo-2")]);
        uploader.remove("photo-1");
        yield* quiet;

        const removed = named(uploader.getSnapshot().files);

        uploader.reset();
        yield* quiet;

        expect([
          removed,
          uploader.getSnapshot().files,
          revoke.mock.calls,
        ]).toStrictEqual([
          [{ name: "photo-2.jpg", status: "complete" }],
          [],
          [],
        ]);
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
        ]).toStrictEqual([[saved], "done"]);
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
    "keeps a saved file's relativePath inside a folder, and drops one that is not a path inside a folder, as it does for a dropped file",
    () =>
      Effect.sync(() => {
        const uploader = gallery().uploader({
          files: [
            { ...savedFile("photo-1"), relativePath: "trip/photo-1.jpg" },
            { ...savedFile("photo-2"), relativePath: "/home/photo-2.jpg" },
            { ...savedFile("photo-3"), relativePath: "trip/../photo-3.jpg" },
          ],
        });

        expect(
          uploader
            .getSnapshot()
            .files.map(({ id, relativePath }) => [id, relativePath])
        ).toStrictEqual([
          ["photo-1", "trip/photo-1.jpg"],
          ["photo-2", null],
          ["photo-3", null],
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
