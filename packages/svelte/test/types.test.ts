import type { BoundUploader, UploadHandle } from "puppy/client";
import { describe, expectTypeOf, it } from "vitest";

import type { dropzone } from "../src/index.js";
import { createUploader } from "../src/index.js";

interface Photo {
  readonly id: string;
}

interface Caption {
  readonly caption: string;
}

declare const photos: UploadHandle<Photo, Caption, undefined>;

const usePhotos = () => createUploader(photos, { autoUpload: true });

describe("createUploader", () => {
  it("returns the handle's result and meta types, which the dropzone takes", () => {
    expectTypeOf(usePhotos).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption>
    >();
    expectTypeOf<BoundUploader<Photo, Caption>>().toExtend<
      Parameters<typeof dropzone>[0]
    >();
  });
});
