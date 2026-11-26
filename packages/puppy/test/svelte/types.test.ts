import type { BoundUploader, UploadHandle } from "sendwich/client";
import type { useDropzone } from "sendwich/svelte";
import { useUploader } from "sendwich/svelte";
import { describe, expectTypeOf, it } from "vitest";

interface Photo {
  readonly id: string;
}

interface Caption {
  readonly caption: string;
}

interface Album {
  readonly albumId: string;
}

declare const photos: UploadHandle<Photo, Caption, undefined>;

declare const albums: UploadHandle<Photo, Caption, Album>;

const usePhotos = () => useUploader(photos, () => ({ autoUpload: true }));

describe("useUploader", () => {
  it("returns the handle's result and meta types, which the dropzone takes", () => {
    expectTypeOf(usePhotos).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption>
    >();
    expectTypeOf<BoundUploader<Photo, Caption>>().toExtend<
      Parameters<typeof useDropzone>[0]
    >();
  });

  it("takes the options as a getter, optional when the handle's input is", () => {
    expectTypeOf(() => useUploader(photos)).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption>
    >();
    expectTypeOf(() =>
      useUploader(albums, () => ({ input: { albumId: "A-1" } }))
    ).returns.toEqualTypeOf<BoundUploader<Photo, Caption>>();
  });

  it("refuses plain options and a getter without the handle's input", () => {
    expectTypeOf(
      // @ts-expect-error -- options are a getter, so the reads stay live.
      () => useUploader(photos, { autoUpload: true })
    ).toBeFunction();
    expectTypeOf(
      // @ts-expect-error -- a handle that requires input requires the getter.
      () => useUploader(albums)
    ).toBeFunction();
    expectTypeOf(
      // @ts-expect-error -- the getter's options require the handle's input.
      () => useUploader(albums, () => ({ autoUpload: true }))
    ).toBeFunction();
    expectTypeOf(
      // @ts-expect-error -- the getter already reads at each batch, so input is a plain value.
      () => useUploader(albums, () => ({ input: () => ({ albumId: "A-1" }) }))
    ).toBeFunction();
  });

  it("types the hooks in the getter from the handle", () => {
    expectTypeOf(() =>
      useUploader(albums, () => ({
        input: { albumId: "A-1" },
        onBeforeUpload: ({ files, input }) => {
          expectTypeOf(input).toEqualTypeOf<Album>();
          expectTypeOf(files[0]?.meta).toEqualTypeOf<
            Partial<Caption> | undefined
          >();
        },
        onFileComplete: (file) => {
          expectTypeOf(file.result).toEqualTypeOf<Photo>();
        },
      }))
    ).toBeFunction();
  });
});
