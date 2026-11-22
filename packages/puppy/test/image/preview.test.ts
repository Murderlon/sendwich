import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { afterEach, vi } from "vitest";

import type { PhotoUploader } from "./fixtures.js";
import {
  bytesOf,
  limits,
  imageOf,
  rotatedJpeg,
  settled,
  sizeOf,
  uploaderOf,
} from "./fixtures.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const pdf = () =>
  new File(["%PDF-1.7"], "doc.pdf", { type: "application/pdf" });

const fetched = (url: string) =>
  Effect.tryPromise(() =>
    // @effect-diagnostics-next-line globalFetchInEffect:off -- the test reads the object URL the way an img element would
    fetch(url)
  ).pipe(
    Effect.flatMap((response) => Effect.tryPromise(() => response.blob())),
    Effect.option
  );

const previewOf = (uploader: PhotoUploader, name: string) =>
  settled(
    uploader,
    ({ files }) =>
      files.find((file) => file.name === name)?.preview ?? undefined
  );

const revoked = (url: string) => fetched(url).pipe(Effect.map(Option.isNone));

const gallery = (maxFiles = 10) =>
  uploaderOf({
    ...limits(maxFiles, ["image/png", "application/pdf"]),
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

  it.live(
    "makes an upright downscaled thumbnail in a worker it then ends, null until it is ready",
    () =>
      Effect.gen(function* thumbnails() {
        const uploader = uploaderOf({
          ...limits(10, ["image/jpeg"]),
          preview: { size: 10 },
        });

        const terminate = vi.spyOn(Worker.prototype, "terminate");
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
        expect(terminate).toHaveBeenCalledOnce();
        uploader.destroy();

        expect(yield* revoked(url)).toBe(true);
      })
  );

  it.live("revokes a preview once when a subscriber removes its file", () =>
    Effect.gen(function* revokesOnce() {
      const uploader = gallery();
      const revoke = vi.spyOn(URL, "revokeObjectURL");

      uploader.subscribe(({ files }) => {
        for (const file of files.filter(({ preview }) => preview !== null)) {
          uploader.remove(file.id);
        }
      });

      uploader.add([yield* imageOf("photo.png", 20, 10, "image/png")]);

      const url = yield* settled(uploader, () => revoke.mock.calls[0]?.[0]);

      uploader.destroy();

      expect(revoke.mock.calls).toEqual([[url]]);
    })
  );

  it.live("revokes the worker script URL when Worker refuses it", () =>
    Effect.gen(function* revokesRefusedScript() {
      const create = vi.spyOn(URL, "createObjectURL");
      const revoke = vi.spyOn(URL, "revokeObjectURL");

      const refused = vi.fn((script: string) => {
        throw new TypeError(
          `This document requires a TrustedScriptURL: ${script}`
        );
      });

      vi.stubGlobal("Worker", refused);

      const uploader = uploaderOf({
        ...limits(10, ["image/jpeg"]),
        preview: { size: 10 },
      });

      uploader.add([yield* imageOf("photo.jpg", 20, 10, "image/jpeg")]);

      const script = yield* settled(uploader, () => refused.mock.calls[0]?.[0]);

      uploader.destroy();

      expect([
        create.mock.calls.length,
        revoke.mock.calls,
        uploader.getSnapshot().files.map(({ preview }) => preview),
      ]).toEqual([1, [[script]], [null]]);
    })
  );

  it.live(
    "keeps the preview of a saved file that takes the id of a file whose thumbnail is still running",
    () =>
      Effect.gen(function* savedKeepsItsPreview() {
        const replies: (() => void)[] = [];
        const created = vi.spyOn(URL, "createObjectURL");
        const revoke = vi.spyOn(URL, "revokeObjectURL");

        class HeldWorker {
          readonly #listeners: ((event: {
            readonly data?: unknown;
          }) => void)[] = [];

          addEventListener(
            _type: string,
            listener: (event: { readonly data?: unknown }) => void
          ) {
            this.#listeners.push(listener);
          }

          postMessage() {
            replies.push(() => {
              for (const listener of this.#listeners) {
                listener({
                  data: { blob: new Blob(["thumb"], { type: "image/webp" }) },
                });
              }
            });
          }

          terminate() {
            this.#listeners.length = 0;
          }
        }

        vi.stubGlobal("Worker", HeldWorker);

        const uploader = uploaderOf({
          ...limits(10, ["image/png"]),
          preview: { size: 10 },
        });

        uploader.add([yield* imageOf("photo.png", 20, 10, "image/png")]);

        yield* settled(uploader, () => replies[0]);

        const id = uploader.getSnapshot().files[0]?.id ?? "";

        uploader.reset();
        uploader.add([
          {
            id,
            meta: {},
            name: "saved.png",
            preview: null,
            relativePath: null,
            result: null,
            size: 5000,
            status: "complete",
            type: "image/png",
          },
        ]);

        for (const reply of replies) {
          reply();
        }

        const thumbnail = yield* settled(uploader, () => {
          const url: unknown = created.mock.results[1]?.value;

          return Predicate.isString(url) ? url : undefined;
        });

        yield* settled(uploader, () =>
          revoke.mock.calls.some(([url]) => url === thumbnail)
            ? true
            : undefined
        );

        expect(
          uploader
            .getSnapshot()
            .files.map(({ name, preview }) => [name, preview])
        ).toEqual([["saved.png", null]]);
        uploader.destroy();
      })
  );
});
