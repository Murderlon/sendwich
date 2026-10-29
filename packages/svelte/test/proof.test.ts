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

declare const verified: UploadHandle<Photo, Caption, undefined, "verified">;

declare const unverified: UploadHandle<Photo, Caption, undefined, "unverified">;

const useStandalone = () => createUploader(unverified, { autoUpload: true });

const useControlled = () => createUploader(verified);

describe("createUploader", () => {
  it("infers the handle's proof and passes it through", () => {
    expectTypeOf(useStandalone).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption, "unverified">
    >();
    expectTypeOf(useControlled).returns.toEqualTypeOf<
      BoundUploader<Photo, Caption>
    >();
    expectTypeOf<BoundUploader<Photo, Caption, "unverified">>().toExtend<
      Parameters<typeof dropzone>[0]
    >();
  });
});
