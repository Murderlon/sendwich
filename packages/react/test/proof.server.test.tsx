import type { BoundUploader, UploadHandle, Uploader } from "puppy/client";
import { describe, expectTypeOf, it } from "vitest";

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
    const useWrapped = () =>
      useUploader({
        uploader: (...options: Parameters<typeof unverified.uploader>) => {
          const built: Uploader<Photo, Caption, "unverified"> =
            unverified.uploader(...options);

          return { ...built };
        },
      });

    expectTypeOf(useStandalone).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption, "unverified">
    >();
    expectTypeOf(useControlled).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption>
    >();
    expectTypeOf(useWrapped).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption, "unverified">
    >();
  });
});
