import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Predicate from "effect/Predicate";
import type { Transform } from "puppy/client";

export interface ResizeOptions {
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  readonly quality?: number;
  readonly format?: "keep" | "jpeg" | "webp";
  readonly unsupportedFormat?: "keep" | "error";
  readonly skipIf?: (file: File) => boolean;
}

class ImageFailure extends Data.TaggedError("ImageFailure")<{
  readonly message: string;
}> {}

const decodable = new Set([
  "image/avif",
  "image/bmp",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const formats = { jpeg: "image/jpeg", webp: "image/webp" } as const;

interface Target {
  readonly width: number;
  readonly height: number;
  readonly type: string;
  readonly quality: number | undefined;
}

const close = (bitmap: ImageBitmap) =>
  Effect.sync(() => {
    bitmap.close();
  });

const decode = (file: File) =>
  Effect.forkDetach(
    Effect.tryPromise({
      catch: () =>
        new ImageFailure({
          message: `${file.name} is not a readable ${file.type} image`,
        }),
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the decoder's Promise to Effect
      try: () => createImageBitmap(file, { imageOrientation: "from-image" }),
    })
  ).pipe(
    Effect.flatMap((decoding) =>
      Effect.interruptible(Fiber.join(decoding)).pipe(
        Effect.onInterrupt(() =>
          Effect.forkDetach(
            Fiber.join(decoding).pipe(Effect.flatMap(close), Effect.ignore)
          )
        )
      )
    )
  );

const draw = (
  context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null,
  bitmap: ImageBitmap,
  { height, width }: Target
) => {
  if (context === null) {
    return Effect.fail(
      new ImageFailure({ message: "This browser has no 2D canvas" })
    );
  }

  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);

  return Effect.void;
};

const encodeFailure = () =>
  new ImageFailure({ message: "The browser could not encode the image" });

const encodeOffscreen = (bitmap: ImageBitmap, target: Target) => {
  const canvas = new OffscreenCanvas(target.width, target.height);

  return draw(canvas.getContext("2d"), bitmap, target).pipe(
    Effect.andThen(
      Effect.tryPromise({
        catch: encodeFailure,
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the encoder's Promise to Effect
        try: () =>
          canvas.convertToBlob(
            target.quality === undefined
              ? { type: target.type }
              : { quality: target.quality, type: target.type }
          ),
      })
    )
  );
};

const encodeElement = (bitmap: ImageBitmap, target: Target) => {
  const canvas = document.createElement("canvas");

  canvas.width = target.width;
  canvas.height = target.height;

  return draw(canvas.getContext("2d"), bitmap, target).pipe(
    Effect.andThen(
      Effect.callback<Blob, ImageFailure>((resume) => {
        canvas.toBlob(
          (blob) => {
            resume(
              blob === null
                ? Effect.fail(encodeFailure())
                : Effect.succeed(blob)
            );
          },
          target.type,
          target.quality
        );
      })
    )
  );
};

const encode = (bitmap: ImageBitmap, target: Target) =>
  Predicate.isFunction(globalThis.OffscreenCanvas)
    ? encodeOffscreen(bitmap, target)
    : encodeElement(bitmap, target);

const resize = (options: ResizeOptions, file: File) =>
  Effect.acquireUseRelease(
    decode(file),
    (bitmap) =>
      Effect.gen(function* resizeBitmap() {
        const scale = Math.min(
          1,
          (options.maxWidth ?? Infinity) / bitmap.width,
          (options.maxHeight ?? Infinity) / bitmap.height
        );

        const format = options.format ?? "keep";
        const type = format === "keep" ? file.type : formats[format];
        const changesFormat = type !== file.type;

        const blob = yield* encode(bitmap, {
          height: Math.max(1, Math.round(bitmap.height * scale)),
          quality: options.quality,
          type,
          width: Math.max(1, Math.round(bitmap.width * scale)),
        });

        if (format !== "keep" && blob.type !== type) {
          return options.unsupportedFormat === "error"
            ? yield* new ImageFailure({
                message: `This browser cannot encode ${type}`,
              })
            : file;
        }

        const optional = scale === 1 && !changesFormat;

        return optional && (blob.type !== file.type || blob.size >= file.size)
          ? file
          : blob;
      }),
    close
  );

export const resizeImage =
  (options: ResizeOptions = {}): Transform =>
  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and a transform hands Effect.runPromise's Promise to the uploader
  (file, { signal }) =>
    decodable.has(file.type) && options.skipIf?.(file) !== true
      ? Effect.runPromise(resize(options, file), { signal })
      : file;
