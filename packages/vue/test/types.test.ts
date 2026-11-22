import type { BoundUploader, UploadHandle } from "puppy/client";
import { describe, expectTypeOf, it } from "vitest";

import type { useDropzone, VueDropzone } from "../src/index.js";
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
  it("returns the handle's result and meta types, which the dropzone takes", () => {
    expectTypeOf(usePhotos).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption>
    >();
    expectTypeOf<BoundUploader<Photo, Caption>>().toExtend<
      Parameters<typeof useDropzone>[0]
    >();
  });
});

describe("useDropzone", () => {
  it("types the handlers rootProps returns, so an app can call them", () => {
    type RootProps = VueDropzone["rootProps"]["value"];

    expectTypeOf<DragEvent>().toExtend<Parameters<RootProps["onDrop"]>[0]>();
    expectTypeOf<ClipboardEvent>().toExtend<
      Parameters<RootProps["onPaste"]>[0]
    >();
  });
});
