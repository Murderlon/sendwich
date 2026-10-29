import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { httpUpload } from "puppy/client";
import type { Size } from "puppy/client";

import { endpoint, textFile, until } from "./fixtures.js";

const sizeHelp =
  'is not a whole number of bytes. Write a byte count such as 4000000, or a size such as "4MB" (4,000,000 bytes) or "4MiB" (4,194,304 bytes).';

describe("httpUpload's maxSize", () => {
  it.effect.each<[Size, number]>([
    ["4MB", 4_000_000],
    ["4MiB", 4_194_304],
    ["4KB", 4000],
    ["1.5KiB", 1536],
    ["2GiB", 2_147_483_648],
    ["0B", 0],
    [1234, 1234],
  ])(
    "reads %j as %i bytes: a file that size is taken and one byte more is refused",
    ([maxSize, bytes]) =>
      Effect.gen(function* limitSize() {
        const uploader = httpUpload({ maxSize, url: endpoint }).uploader();
        const exact = textFile("exact.bin", "", 0);
        const over = textFile("over.bin", "", 0);

        Object.defineProperty(exact, "size", { value: bytes });
        Object.defineProperty(over, "size", { value: bytes + 1 });
        uploader.add([exact, over]);

        const snapshot = yield* until(
          uploader,
          ({ files, rejections }) => files.length + rejections.length === 2
        );

        expect([
          snapshot.files.map(({ name }) => name),
          snapshot.rejections.map((rejection) =>
            rejection.reason === "size"
              ? [rejection.file.name, rejection.maxSize]
              : []
          ),
        ]).toStrictEqual([["exact.bin"], [["over.bin", bytes]]]);
      })
  );

  it.each<[Size, string]>([
    ["1.5B", '"1.5B"'],
    ["1.1MiB", '"1.1MiB"'],
    ["-1MB", '"-1MB"'],
    ["1e3MB", '"1e3MB"'],
    ["4 MB", '"4 MB"'],
    ["9007199254740993B", '"9007199254740993B"'],
    [-1, "-1"],
    [1.5, "1.5"],
  ])("refuses %j at construction with the fix", (maxSize, shown) => {
    expect(() => httpUpload({ maxSize, url: endpoint })).toThrow(
      new TypeError(
        `puppy httpUpload options are not valid: ${shown} ${sizeHelp}\n  at ["maxSize"]`
      )
    );
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses the non-finite size %d at construction",
    (maxSize) => {
      expect(() => httpUpload({ maxSize, url: endpoint })).toThrow(
        new TypeError(
          'puppy httpUpload options are not valid: Expected a finite number\n  at ["maxSize"]'
        )
      );
    }
  );
});

describe("httpUpload's accept and maxFiles", () => {
  it.effect(
    "takes any file without declared restrictions and declares no limits in the snapshot",
    () =>
      Effect.gen(function* addAnything() {
        const photos = httpUpload({ url: endpoint });
        const uploader = photos.uploader();

        uploader.add(
          Array.from({ length: 30 }, (_, index) =>
            textFile(`f${index}`, index % 2 === 0 ? "" : "application/zip", 9)
          )
        );

        const snapshot = yield* until(
          uploader,
          ({ files }) => files.length === 30
        );

        expect([
          snapshot.maxFiles,
          snapshot.accept,
          snapshot.rejections,
        ]).toStrictEqual([null, [], []]);
      })
  );

  it.effect(
    "matches accept by exact type without parameters, type/*, and case-insensitive extension, and a file without a type only by extension",
    () =>
      Effect.gen(function* addMixed() {
        const uploader = httpUpload({
          accept: ["image/*", ".HEIC", "Application/X-Custom"],
          maxFiles: 10,
          maxSize: "1KB",
          url: endpoint,
        }).uploader();

        const files = [
          textFile("IMG_1.HEIC", ""),
          textFile("data.bin", "application/x-custom; version=2"),
          textFile("photo.png", "image/png"),
          textFile("notes.txt", "text/plain"),
          textFile("image", ""),
          textFile("huge.png", "image/png", 1001),
        ];

        uploader.add(files);

        const snapshot = yield* until(
          uploader,
          ({ files: added, rejections }) =>
            added.length + rejections.length === files.length
        );

        expect(snapshot.files.map(({ name }) => name)).toStrictEqual([
          "IMG_1.HEIC",
          "data.bin",
          "photo.png",
        ]);
        expect(
          snapshot.rejections.map(({ message, reason }) => [reason, message])
        ).toStrictEqual([
          [
            "type",
            "notes.txt is not an accepted type. Accepted types: image/*, .heic, application/x-custom.",
          ],
          [
            "type",
            "image is not an accepted type. Accepted types: image/*, .heic, application/x-custom.",
          ],
          ["size", "huge.png is 1001 bytes, over the limit of 1000 bytes."],
        ]);
        expect([snapshot.accept, snapshot.maxFiles]).toStrictEqual([
          ["image/*", ".heic", "application/x-custom"],
          10,
        ]);
      })
  );

  it.effect("words rejections with the messages option", () =>
    Effect.gen(function* addRefused() {
      const uploader = httpUpload({
        accept: ["image/*"],
        messages: { type: ({ file }) => `${file.name} is not a photo` },
        url: endpoint,
      }).uploader();

      uploader.add([textFile("notes.txt", "text/plain")]);

      const snapshot = yield* until(
        uploader,
        ({ rejections }) => rejections.length === 1
      );

      expect(snapshot.rejections.map(({ message }) => message)).toStrictEqual([
        "notes.txt is not a photo",
      ]);
    })
  );

  it.effect("takes a file without a type under */*", () =>
    Effect.gen(function* addUntyped() {
      const uploader = httpUpload({
        accept: ["*/*"],
        url: endpoint,
      }).uploader();

      uploader.add([textFile("README", "")]);

      const snapshot = yield* until(
        uploader,
        ({ files }) => files.length === 1
      );

      expect(snapshot.files.map(({ name }) => name)).toStrictEqual(["README"]);
    })
  );
});
