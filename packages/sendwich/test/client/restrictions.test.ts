import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { httpUpload } from "sendwich/client";
import type { Size } from "sendwich/client";
import { expectTypeOf } from "vitest";

import { endpoint, fileId, textFile, until } from "./fixtures.js";

const sizeHelp =
  'is not a whole number of bytes. Write a byte count such as 4000000, or a size such as "4MB" (4,000,000 bytes) or "4MiB" (4,194,304 bytes).';

const syntaxHelp =
  'is not a size. Write digits and then one of B, KB, MB, GB, KiB, MiB and GiB with no space between, such as "4MB" or "1.5GiB", or a byte count such as 4000000.';

describe("httpUpload's maxSize", () => {
  it.effect.each<[Size, number]>([
    ["4MB", 4_000_000],
    ["4MiB", 4_194_304],
    ["4KB", 4000],
    ["1.5KiB", 1536],
    ["1.05MB", 1_050_000],
    ["2.0MB", 2_000_000],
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

  it.each<[unknown, string]>([
    ["1.5B", `"1.5B" ${sizeHelp}`],
    ["1.1MiB", `"1.1MiB" ${sizeHelp}`],
    ["-1MB", `"-1MB" ${syntaxHelp}`],
    ["0x10MB", `"0x10MB" ${syntaxHelp}`],
    ["9007199254740993B", `"9007199254740993B" ${sizeHelp}`],
    [-1, `-1 ${sizeHelp}`],
    [1.5, `1.5 ${sizeHelp}`],
    [Number.NaN, `NaN ${sizeHelp}`],
    [Number.POSITIVE_INFINITY, `Infinity ${sizeHelp}`],
    [
      true,
      'maxSize is not a number or a string. Pass a byte count such as 4000000, or a size such as "4MB".',
    ],
    ["4 MB", `"4 MB" ${syntaxHelp}`],
    ["1e3MB", `"1e3MB" ${syntaxHelp}`],
    ["4mb", `"4mb" ${syntaxHelp}`],
  ])("refuses %j at construction with the fix", (maxSize, problem) => {
    expect(() =>
      // SAFETY: a JavaScript caller can pass a string the Size type refuses, and the parser decides what it reads at runtime.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the Size type refuses some rows, so only a cast reaches the parser
      httpUpload({ maxSize: maxSize as Size, url: endpoint })
    ).toThrow(
      new TypeError(
        `sendwich httpUpload options are not valid: ${problem}\n  at ["maxSize"]`
      )
    );
  });

  it("refuses a space, an exponent, a leading zero, a fraction with three leading zeros and a lowercase unit in the Size type", () => {
    expectTypeOf<"4 MB">().not.toExtend<Size>();
    expectTypeOf<"1e3MB">().not.toExtend<Size>();
    expectTypeOf<"08MB">().not.toExtend<Size>();
    expectTypeOf<"1.0005GB">().not.toExtend<Size>();
    expectTypeOf<"4mb">().not.toExtend<Size>();
  });
});

describe("httpUpload's accept and maxFiles", () => {
  it.effect.each([
    {
      maxSize: "10MB",
      message: "huge.png is 11.5 MB. The limit is 10 MB.",
      size: 11_534_543,
    },
    {
      maxSize: 500,
      message: "huge.png is 1.5 kB. The limit is 500 bytes.",
      size: 1500,
    },
    {
      maxSize: "1MB",
      message: "huge.png is 1,000,001 bytes. The limit is 1,000,000 bytes.",
      size: 1_000_001,
    },
  ] as const)(
    "words a size rejection as $message",
    ({ maxSize, message, size }) =>
      Effect.gen(function* tooLarge() {
        const uploader = httpUpload({ maxSize, url: endpoint }).uploader();

        uploader.add([textFile("huge.png", "image/png", size)]);

        const snapshot = yield* until(
          uploader,
          ({ rejections }) => rejections.length === 1
        );

        expect(
          snapshot.rejections.map((rejection) => rejection.message)
        ).toStrictEqual([message]);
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
          ["size", "huge.png is 1,001 bytes. The limit is 1,000 bytes."],
        ]);
        expect([snapshot.accept, snapshot.maxFiles]).toStrictEqual([
          ["image/*", ".heic", "application/x-custom"],
          10,
        ]);
      })
  );

  it.effect(
    "takes a type browsers run script in only when accept names it, not through a wildcard",
    () =>
      Effect.gen(function* addActive() {
        const uploader = httpUpload({
          accept: ["image/*", "text/*", "application/xhtml+xml"],
          maxFiles: 10,
          url: endpoint,
        }).uploader();

        const files = [
          textFile("photo.png", "image/png"),
          textFile("notes.txt", "text/plain"),
          textFile("page.xhtml", "application/xhtml+xml"),
          textFile("logo.svg", "image/svg+xml"),
          textFile("page.html", "text/html"),
        ];

        uploader.add(files);

        const snapshot = yield* until(
          uploader,
          ({ files: added, rejections }) =>
            added.length + rejections.length === files.length
        );

        expect([
          snapshot.files.map(({ name }) => name),
          snapshot.rejections.map(({ file, reason }) => [file.name, reason]),
        ]).toStrictEqual([
          ["photo.png", "notes.txt", "page.xhtml"],
          [
            ["logo.svg", "type"],
            ["page.html", "type"],
          ],
        ]);
      })
  );

  it.effect(
    "lists each refused file with its reason, the limit it broke and the default message",
    () =>
      Effect.gen(function* addRefused() {
        const uploader = httpUpload({
          accept: ["image/png"],
          maxFiles: 3,
          maxSize: "1KB",
          url: endpoint,
        }).uploader();

        const big = textFile("big.png", "image/png", 1001);
        const pdf = textFile("notes.pdf", "application/pdf");
        const four = [1, 2, 3, 4].map((n) => textFile(`${n}.png`, "image/png"));

        uploader.add([big, pdf, ...four]);

        const snapshot = yield* until(
          uploader,
          ({ files, rejections }) => files.length + rejections.length === 6
        );

        expect(snapshot.files.map(({ name }) => name)).toStrictEqual([
          "1.png",
          "2.png",
          "3.png",
        ]);
        expect(snapshot.rejections).toStrictEqual([
          {
            file: big,
            id: fileId,
            maxSize: 1000,
            message: "big.png is 1,001 bytes. The limit is 1,000 bytes.",
            reason: "size",
            size: 1001,
          },
          {
            accept: ["image/png"],
            file: pdf,
            id: fileId,
            message:
              "notes.pdf is not an accepted type. Accepted types: image/png.",
            reason: "type",
          },
          {
            file: four[3],
            id: fileId,
            maxFiles: 3,
            message: "4.png was left out. This upload takes at most 3 files.",
            reason: "count",
          },
        ]);
      })
  );

  it.effect(
    "words type, size and duplicate rejections with the messages option",
    () =>
      Effect.gen(function* addRefused() {
        const uploader = httpUpload({
          accept: ["image/*"],
          maxSize: "1KB",
          messages: {
            duplicate: ({ file }) => `${file.name} came twice.`,
            size: ({ file, maxSize }) =>
              `${file.name} is too big. Pick a photo under ${maxSize / 1000} KB.`,
            type: ({ file }) => `${file.name} is not a photo`,
          },
          url: endpoint,
        }).uploader();

        const twice = textFile("a.png", "image/png");

        uploader.add([
          textFile("notes.txt", "text/plain"),
          textFile("big.png", "image/png", 1001),
          twice,
          twice,
        ]);

        const snapshot = yield* until(
          uploader,
          ({ rejections }) => rejections.length === 3
        );

        expect(snapshot.rejections.map(({ message }) => message)).toStrictEqual(
          [
            "a.png came twice.",
            "notes.txt is not a photo",
            "big.png is too big. Pick a photo under 1 KB.",
          ]
        );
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
