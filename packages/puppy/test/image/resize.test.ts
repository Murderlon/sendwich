import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { resizeImage } from "puppy/image";
import type { ResizeOptions } from "puppy/image";
import { afterEach, vi } from "vitest";

import {
  limits,
  imageOf,
  rotatedJpeg,
  settled,
  sizeOf,
  uploaderOf,
} from "./fixtures.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const run = (
  options: ResizeOptions,
  file: File,
  signal = new AbortController().signal
) =>
  Effect.promise(() => Promise.resolve(resizeImage(options)(file, { signal })));

const failureOf = (options: ResizeOptions, file: File) =>
  Effect.exit(
    Effect.tryPromise(() =>
      Promise.resolve(
        resizeImage(options)(file, { signal: new AbortController().signal })
      )
    )
  ).pipe(Effect.map((exit) => Exit.isFailure(exit) && String(exit.cause)));

const encodeWithoutWebp = () => {
  vi.stubGlobal(
    "OffscreenCanvas",
    class WithoutWebp extends OffscreenCanvas {
      override convertToBlob(options?: ImageEncodeOptions) {
        return super.convertToBlob(
          options?.type === "image/webp"
            ? { ...options, type: "image/png" }
            : options
        );
      }
    }
  );
};

describe("resizeImage", () => {
  it.live("scales an image down to fit and encodes the requested WebP", () =>
    Effect.gen(function* resizesToWebp() {
      const photo = yield* imageOf("photo.png", 400, 200, "image/png");

      const resized = yield* run(
        { format: "webp", maxHeight: 100, maxWidth: 100 },
        photo
      );

      expect(resized.type).toBe("image/webp");
      expect(yield* sizeOf(resized)).toEqual({ height: 50, width: 100 });
    })
  );

  it.live("uploads the produced type under a matching name", () =>
    Effect.gen(function* namesTheOutput() {
      const uploader = uploaderOf({
        ...limits(1, ["image/webp"]),
        sourceAccept: ["image/png"],
        transform: resizeImage({ format: "webp", maxWidth: 100 }),
      });

      uploader.add([yield* imageOf("photo.png", 400, 200, "image/png")]);

      const listed = yield* settled(uploader, ({ files }) =>
        files[0]?.status === "idle" ? files[0] : undefined
      );

      expect([listed.name, listed.type]).toEqual(["photo.webp", "image/webp"]);
      uploader.destroy();
    })
  );

  it.live("draws on a canvas element where OffscreenCanvas is missing", () =>
    Effect.gen(function* fallsBackToElement() {
      const photo = yield* imageOf("photo.png", 400, 200, "image/png");

      vi.stubGlobal("OffscreenCanvas", null);

      const resized = yield* run({ format: "jpeg", maxWidth: 40 }, photo);

      vi.unstubAllGlobals();

      expect(resized.type).toBe("image/jpeg");
      expect(yield* sizeOf(resized)).toEqual({ height: 20, width: 40 });
    })
  );

  it.live("keeps the original when the browser cannot encode WebP", () =>
    Effect.gen(function* keepsOnFallback() {
      const photo = yield* imageOf("photo.jpg", 400, 200, "image/jpeg");

      encodeWithoutWebp();

      expect(yield* run({ format: "webp", maxWidth: 100 }, photo)).toBe(photo);
    })
  );

  it.live("fails when the browser cannot encode WebP and asked to", () =>
    Effect.gen(function* errorsOnFallback() {
      const photo = yield* imageOf("photo.jpg", 400, 200, "image/jpeg");

      encodeWithoutWebp();

      expect(
        yield* failureOf({ format: "webp", unsupportedFormat: "error" }, photo)
      ).toContain("This browser cannot encode image/webp");
    })
  );

  it.live("applies unsupportedFormat when the input is already WebP", () =>
    Effect.gen(function* sameFormatFallback() {
      const photo = yield* imageOf("photo.webp", 400, 200, "image/webp");

      encodeWithoutWebp();

      expect(yield* run({ format: "webp", maxWidth: 100 }, photo)).toBe(photo);
      expect(
        yield* failureOf(
          { format: "webp", maxWidth: 100, unsupportedFormat: "error" },
          photo
        )
      ).toContain("This browser cannot encode image/webp");
    })
  );

  it.live(
    "keeps the original when re-encoding without a resize made it larger",
    () =>
      Effect.gen(function* keepsSmallerOriginal() {
        const photo = yield* imageOf("photo.jpg", 200, 200, "image/jpeg", 0.3);

        expect(yield* run({ quality: 0.95 }, photo)).toBe(photo);
      })
  );

  it.live("uses the re-encoded image when it is smaller", () =>
    Effect.gen(function* takesSmallerOutput() {
      const photo = yield* imageOf("photo.jpg", 200, 200, "image/jpeg", 0.95);

      const resized = yield* run({ quality: 0.3 }, photo);

      expect([resized.type, resized.size < photo.size]).toEqual([
        "image/jpeg",
        true,
      ]);
    })
  );

  it.live("applies a required resize even when the output is larger", () =>
    Effect.gen(function* resizesAnyway() {
      const photo = yield* imageOf("photo.jpg", 200, 200, "image/jpeg", 0.1);

      const resized = yield* run({ maxWidth: 199, quality: 1 }, photo);

      expect(resized.size > photo.size).toBe(true);
      expect(yield* sizeOf(resized)).toEqual({ height: 199, width: 199 });
    })
  );

  it.live("applies the EXIF orientation before scaling", () =>
    Effect.gen(function* uprightsPhoto() {
      const photo = yield* rotatedJpeg("portrait.jpg", 40, 20);

      const resized = yield* run({ maxWidth: 10 }, photo);

      expect(yield* sizeOf(resized)).toEqual({ height: 20, width: 10 });
    })
  );

  it.live("passes non-images, SVG and skipped files through untouched", () =>
    Effect.gen(function* passesThrough() {
      const pdf = new File(["%PDF-1.7"], "doc.pdf", {
        type: "application/pdf",
      });

      const svg = new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" });
      const gif = new File(["GIF89a"], "loop.gif", { type: "image/gif" });

      const skipGifs = {
        maxWidth: 10,
        skipIf: (file: File) => file.type === "image/gif",
      };

      expect([
        yield* run(skipGifs, pdf),
        yield* run(skipGifs, svg),
        yield* run(skipGifs, gif),
      ]).toEqual([pdf, svg, gif]);
    })
  );

  it.live("fails a corrupt JPEG with code transform", () =>
    Effect.gen(function* failsCorrupt() {
      const uploader = uploaderOf({
        ...limits(1, ["image/jpeg"]),
        transform: resizeImage({ maxWidth: 100 }),
      });

      uploader.add([
        new File(
          [new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x01])],
          "broken.jpg",
          {
            type: "image/jpeg",
          }
        ),
      ]);

      const failed = yield* settled(uploader, ({ files }) =>
        files[0]?.status === "failed" ? files[0].error : undefined
      );

      expect(failed).toEqual({
        code: "transform",
        detail:
          "The transform option of the uploader threw for broken.jpg: broken.jpg is not a readable image/jpeg image. Fix the transform, or catch the error and return the file unchanged.",
        message: "This file could not be prepared for upload.",
        retryable: false,
      });
      uploader.destroy();
    })
  );

  it.live("stops when its signal is aborted", () =>
    Effect.gen(function* honorsSignal() {
      const photo = yield* imageOf("photo.png", 400, 200, "image/png");
      const controller = new AbortController();

      controller.abort();

      const exit = yield* Effect.exit(
        Effect.tryPromise(() =>
          Promise.resolve(
            resizeImage({ maxWidth: 10 })(photo, {
              signal: controller.signal,
            })
          )
        )
      );

      expect(Exit.isFailure(exit)).toBe(true);
    })
  );

  it.live(
    "stops at once when aborted during decode and closes the late bitmap",
    () =>
      Effect.gen(function* abortsDecode() {
        const photo = yield* imageOf("photo.png", 40, 20, "image/png");

        const bitmap = yield* Effect.promise(() => createImageBitmap(photo));

        const close = vi.spyOn(bitmap, "close");
        const decoders: ((decoded: ImageBitmap) => void)[] = [];

        const decode = vi.fn(
          () =>
            // @effect-diagnostics-next-line newPromise:off -- a decoder the test releases by hand needs a Promise it resolves later
            new Promise<ImageBitmap>((resolve) => {
              decoders.push(resolve);
            })
        );

        vi.stubGlobal("createImageBitmap", decode);

        const controller = new AbortController();

        const resized = Promise.resolve(
          resizeImage({ maxWidth: 10 })(photo, { signal: controller.signal })
        );

        yield* Effect.promise(() =>
          vi.waitFor(() => {
            expect(decode).toHaveBeenCalledOnce();
          })
        );

        controller.abort();

        const settledAs = yield* Effect.promise(() =>
          resized.then(
            () => "resolved",
            () => "rejected"
          )
        ).pipe(Effect.timeoutOption("1 second"));

        for (const resolve of decoders) {
          resolve(bitmap);
        }

        yield* Effect.sleep("10 millis");

        expect([settledAs, close.mock.calls.length]).toEqual([
          Option.some("rejected"),
          1,
        ]);
      })
  );
});
