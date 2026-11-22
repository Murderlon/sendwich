import type { BoundUploader, UploadHandle } from "puppy/client";
import { describe, expectTypeOf, it } from "vitest";
import { ref } from "vue";

import { useUploader } from "../src/index.js";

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

const usePhotos = () => useUploader(photos, { autoUpload: true });

describe("useUploader", () => {
  it("returns the handle's result and meta types", () => {
    expectTypeOf(usePhotos).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption>
    >();
  });

  it("takes input as a value, a ref or a getter, and the other options as plain values", () => {
    expectTypeOf(() =>
      useUploader(albums, { input: ref({ albumId: "A-1" }) })
    ).returns.toEqualTypeOf<BoundUploader<Photo, Caption>>();
    expectTypeOf(
      // @ts-expect-error -- a handle that requires input requires it in the options.
      () => useUploader(albums, { autoUpload: true })
    ).toBeFunction();
    expectTypeOf(
      // @ts-expect-error -- the input must match the handle's input type.
      () => useUploader(albums, { input: ref({ albumId: 1 }) })
    ).toBeFunction();
    expectTypeOf(
      // @ts-expect-error -- an option the handle does not declare is refused.
      () => useUploader(photos, { bogus: 1 })
    ).toBeFunction();
    expectTypeOf(
      // @ts-expect-error -- options read once take a plain value, not a ref.
      () => useUploader(photos, { autoUpload: ref(false) })
    ).toBeFunction();
    expectTypeOf(
      // @ts-expect-error -- Vue takes an options object, not a getter.
      () => useUploader(photos, () => ({ autoUpload: true }))
    ).toBeFunction();
  });
});
