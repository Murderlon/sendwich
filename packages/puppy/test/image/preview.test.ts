import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { PhotoUploader } from "./fixtures.js";
import {
  bytesOf,
  config,
  imageOf,
  rotatedJpeg,
  settled,
  sizeOf,
  uploaderOf,
} from "./fixtures.js";

const pdf = () =>
  new File(["%PDF-1.7"], "doc.pdf", { type: "application/pdf" });

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and these thunks only hand the browser's Promises to Effect
const fetched = (url: string) =>
  Effect.tryPromise(() =>
    // @effect-diagnostics-next-line globalFetchInEffect:off -- the test reads the object URL the way an img element would
    fetch(url)
  ).pipe(
    Effect.flatMap((response) => Effect.tryPromise(() => response.blob())),
    Effect.option
  );
// oxlint-enable typescript/promise-function-async

const previewOf = (uploader: PhotoUploader, name: string) =>
  settled(
    uploader,
    ({ files }) =>
      files.find((file) => file.name === name)?.preview ?? undefined
  );

const revoked = (url: string) => fetched(url).pipe(Effect.map(Option.isNone));

const gallery = (maxFiles = 10) =>
  uploaderOf({
    config: config(maxFiles, ["image/png", "application/pdf"]),
    preview: true,
  });

describe("previews", () => {
  it.live("gives an image an object URL of its bytes and a PDF none", () =>
    Effect.gen(function* objectUrls() {
      const uploader = gallery();
      const photo = yield* imageOf("photo.png", 20, 10, "image/png");

      uploader.add([pdf(), photo]);

      const url = yield* previewOf(uploader, "photo.png");
      const served = yield* fetched(url);

      expect(url.startsWith("blob:")).toBe(true);
      expect(uploader.getSnapshot().files.map((file) => file.preview)).toEqual([
        null,
        url,
      ]);
      expect(
        yield* bytesOf(Option.getOrElse(served, () => new Blob()))
      ).toEqual(yield* bytesOf(photo));
      uploader.destroy();
    })
  );

  it.live("revokes the URL when its file is removed", () =>
    Effect.gen(function* revokesOnRemove() {
      const uploader = gallery();

      uploader.add([yield* imageOf("photo.png", 20, 10, "image/png")]);

      const url = yield* previewOf(uploader, "photo.png");

      uploader.remove(uploader.getSnapshot().files[0]?.id ?? "");

      expect(yield* revoked(url)).toBe(true);
      uploader.destroy();
    })
  );

  it.live("revokes the URL of a file a one-file uploader replaces", () =>
    Effect.gen(function* revokesOnReplace() {
      const uploader = gallery(1);

      uploader.add([yield* imageOf("first.png", 20, 10, "image/png")]);

      const first = yield* previewOf(uploader, "first.png");

      uploader.add([yield* imageOf("second.png", 20, 10, "image/png")]);

      const second = yield* previewOf(uploader, "second.png");

      expect([yield* revoked(first), yield* revoked(second)]).toEqual([
        true,
        false,
      ]);
      uploader.destroy();
    })
  );

  it.live("revokes every URL on reset and on destroy", () =>
    Effect.gen(function* revokesOnResetAndDestroy() {
      const uploader = gallery();

      uploader.add([yield* imageOf("reset.png", 20, 10, "image/png")]);

      const reset = yield* previewOf(uploader, "reset.png");

      uploader.reset();
      uploader.add([yield* imageOf("kept.png", 20, 10, "image/png")]);

      const kept = yield* previewOf(uploader, "kept.png");

      expect(yield* revoked(reset)).toBe(true);
      expect(yield* revoked(kept)).toBe(false);

      uploader.destroy();

      expect(yield* revoked(kept)).toBe(true);
    })
  );

  it.live("makes an upright downscaled thumbnail, null until it is ready", () =>
    Effect.gen(function* thumbnails() {
      const uploader = uploaderOf({
        config: config(10, ["image/jpeg"]),
        preview: { size: 10 },
      });

      const seen: (string | null)[] = [];

      uploader.subscribe(({ files }) => {
        seen.push(...files.map((file) => file.preview));
      });

      uploader.add([yield* rotatedJpeg("portrait.jpg", 40, 20)]);

      const url = yield* previewOf(uploader, "portrait.jpg");
      const served = yield* fetched(url);
      const thumbnail = Option.getOrElse(served, () => new Blob());

      expect(seen[0]).toBeNull();
      expect(thumbnail.type).toBe("image/webp");
      expect(yield* sizeOf(thumbnail)).toEqual({ height: 10, width: 5 });
      uploader.destroy();

      expect(yield* revoked(url)).toBe(true);
    })
  );
});
