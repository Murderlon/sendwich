import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { createClient } from "puppy/client";
import type { UploaderOptions } from "puppy/client";
import type { RouteContract } from "puppy/server";

interface PhotoRoute extends RouteContract {
  readonly inputIn: undefined;
  readonly metaIn: undefined;
}

interface PhotoRouter {
  readonly $types?: {
    readonly routes: { readonly photos: PhotoRoute };
    readonly errorData: unknown;
  };
}

export const config = (maxFiles: number, patterns: readonly string[]) => ({
  accept: patterns.map((pattern) => ({ maxSize: 50_000_000, pattern })),
  inputRequired: false,
  maxFiles,
});

export const uploaderOf = (options: UploaderOptions<PhotoRoute, unknown>) =>
  createClient<PhotoRouter>().photos.uploader(options);

export type PhotoUploader = ReturnType<typeof uploaderOf>;

export const settled = <A>(
  uploader: PhotoUploader,
  read: (snapshot: ReturnType<PhotoUploader["getSnapshot"]>) => A | undefined
) =>
  Effect.suspend(() => {
    const value = read(uploader.getSnapshot());

    return value === undefined ? Effect.fail("pending") : Effect.succeed(value);
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("10 millis"), times: 500 }),
    Effect.orDie
  );

const noise = (width: number, height: number) => {
  const pixels = new ImageData(width, height);

  for (let index = 0; index < width * height; index += 1) {
    const x = index % width;
    const y = Math.floor(index / width);

    pixels.data.set(
      [(x * 7919) % 256, (y * 104_729) % 256, (x * y) % 256, 255],
      index * 4
    );
  }

  return pixels;
};

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and these thunks only hand the browser's Promises to Effect
export const imageOf = (
  name: string,
  width: number,
  height: number,
  type: "image/png" | "image/jpeg" | "image/webp",
  quality = 0.92
) =>
  Effect.promise(() => {
    const canvas = new OffscreenCanvas(width, height);

    canvas.getContext("2d")?.putImageData(noise(width, height), 0, 0);

    return canvas.convertToBlob({ quality, type });
  }).pipe(Effect.map((blob) => new File([blob], name, { type })));

export const sizeOf = (blob: Blob) =>
  Effect.promise(() => createImageBitmap(blob)).pipe(
    Effect.map(({ height, width }) => ({ height, width }))
  );

export const bytesOf = (blob: Blob) =>
  Effect.promise(() => blob.arrayBuffer()).pipe(
    Effect.map((buffer) => new Uint8Array(buffer))
  );
// oxlint-enable typescript/promise-function-async

const exifOrientation = (orientation: number) =>
  new Uint8Array([
    0xff,
    0xe1,
    0x00,
    0x22,
    ...new TextEncoder().encode("Exif"),
    0x00,
    0x00,
    0x49,
    0x49,
    0x2a,
    0x00,
    0x08,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    0x12,
    0x01,
    0x03,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00,
    orientation,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);

export const rotatedJpeg = (name: string, width: number, height: number) =>
  imageOf(name, width, height, "image/jpeg").pipe(
    Effect.flatMap(bytesOf),
    Effect.map(
      (jpeg) =>
        new File(
          [jpeg.subarray(0, 2), exifOrientation(6), jpeg.subarray(2)],
          name,
          { type: "image/jpeg" }
        )
    )
  );
