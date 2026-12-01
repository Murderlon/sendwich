import { describe, expect, it } from "@effect/vitest";
import { fileCheck } from "sendwich/server";

const file = (name: string, type: string, size = 10) =>
  new File([new Uint8Array(size)], name, { type });

describe("fileCheck", () => {
  it("refuses a file the browser's uploader would refuse, and only those", () => {
    const check = fileCheck({
      accept: ["application/pdf", "image/*", ".heic"],
      maxSize: "1KB",
    });

    expect(
      [
        file("notes.pdf", "application/pdf; charset=binary"),
        file("photo.png", "IMAGE/PNG"),
        file("photo.HEIC", ""),
        file("logo.svg", "image/svg+xml"),
        file("page.html", "text/html"),
        file("huge.pdf", "application/pdf", 1001),
      ].map((each) => [each.name, check(each)])
    ).toStrictEqual([
      ["notes.pdf", null],
      ["photo.png", null],
      ["photo.HEIC", null],
      [
        "logo.svg",
        { accept: ["application/pdf", "image/*", ".heic"], reason: "type" },
      ],
      [
        "page.html",
        { accept: ["application/pdf", "image/*", ".heic"], reason: "type" },
      ],
      ["huge.pdf", { maxSize: 1000, reason: "size" }],
    ]);
  });

  it("takes any file without rules", () => {
    expect(fileCheck({})(file("anything.bin", "", 10_000_000))).toBeNull();
  });

  it("throws when the rules are not valid", () => {
    expect(() => fileCheck({ maxSize: 1.5 })).toThrow(
      new TypeError(
        'sendwich fileCheck rules are not valid: 1.5 is not a whole number of bytes. Write a byte count such as 4000000, or a size such as "4MB" (4,000,000 bytes) or "4MiB" (4,194,304 bytes).\n  at ["maxSize"]'
      )
    );
  });
});
