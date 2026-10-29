import type { BoundUploader, UploadHandle } from "puppy/client";
import { describe, expectTypeOf, it } from "vitest";

import type { useDropzone } from "../src/index.js";
import { useUploader } from "../src/index.js";

interface Photo {
  readonly id: string;
}

interface Caption {
  readonly caption: string;
}

declare const verified: UploadHandle<Photo, Caption, undefined, "verified">;

declare const unverified: UploadHandle<Photo, Caption, undefined, "unverified">;

const useStandalone = () => useUploader(unverified, { autoUpload: true });

const useControlled = () => useUploader(verified);

describe("useUploader", () => {
  it("infers the handle's proof and passes it through", () => {
    expectTypeOf(useStandalone).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption, "unverified">
    >();
    expectTypeOf(useControlled).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption>
    >();
    expectTypeOf<BoundUploader<Photo, Caption, "unverified">>().toExtend<
      Parameters<typeof useDropzone>[0]
    >();
  });
});
