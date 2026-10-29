import type { BoundUploader, UploadHandle } from "puppy/client";
import { describe, expectTypeOf, it } from "vitest";

import { useUploader } from "../src/index.js";

interface Photo {
  readonly id: string;
}

interface Caption {
  readonly caption: string;
}

declare const photos: UploadHandle<Photo, Caption, undefined>;

const usePhotos = () => useUploader(photos, { autoUpload: true });

describe("useUploader", () => {
  it("returns the handle's result and meta types", () => {
    expectTypeOf(usePhotos).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption>
    >();
  });
});
