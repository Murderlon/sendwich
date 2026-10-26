import { describe, expect, it } from "vitest";

import type { FileCheck, RestrictionConfig, Size } from "#protocol";
import { checkFile, normalizeRestrictions, parseSize } from "#protocol";

const sizeHelp =
  'is not a whole number of bytes. Write a byte count such as 4000000, or a size such as "4MB" (4,000,000 bytes) or "4MiB" (4,194,304 bytes).';

const listed =
  "image/jpeg, image/png, image/gif, image/webp, image/avif, video/mp4, application/pdf, image/svg+xml, text/plain";

const verdict = (check: FileCheck) =>
  check.ok ? { ext: check.known.ext, rule: check.rule } : check;

const config = (accept: RestrictionConfig["accept"]): RestrictionConfig => ({
  accept,
  inputRequired: false,
  maxFiles: 1,
});

describe("parseSize", () => {
  it.each<[Size, number]>([
    ["4MB", 4_000_000],
    ["4MiB", 4_194_304],
    ["4KB", 4000],
    ["4KiB", 4096],
    ["1GB", 1_000_000_000],
    ["2GiB", 2_147_483_648],
    ["1.5MB", 1_500_000],
    ["1.5KiB", 1536],
    ["0B", 0],
    [0, 0],
    [1234, 1234],
  ])("reads %j as %i bytes", (size, bytes) => {
    expect(parseSize(size)).toEqual({ ok: true, value: bytes });
  });

  it.each<[Size, string]>([
    ["1.5B", '"1.5B"'],
    ["1.1MiB", '"1.1MiB"'],
    ["-1MB", '"-1MB"'],
    ["1e3MB", '"1e3MB"'],
    ["9007199254740993B", '"9007199254740993B"'],
    [-1, "-1"],
    [1.5, "1.5"],
    [Number.NaN, "NaN"],
    [Number.POSITIVE_INFINITY, "Infinity"],
  ])("rejects %j with the fix", (size, shown) => {
    expect(parseSize(size)).toEqual({
      field: null,
      message: `${shown} ${sizeHelp}`,
      ok: false,
    });
  });
});

describe("normalizeRestrictions", () => {
  it("gives an accept list the route size, or 4MB, and one file by default", () => {
    expect([
      normalizeRestrictions({ accept: ["image/*"], inputRequired: false }),
      normalizeRestrictions({
        accept: ["Image/PNG", "image/svg+xml"],
        inputRequired: true,
        maxFiles: 3,
        maxSize: "1MB",
      }),
    ]).toEqual([
      {
        ok: true,
        value: {
          accept: [{ maxSize: 4_000_000, pattern: "image/*" }],
          inputRequired: false,
          maxFiles: 1,
        },
      },
      {
        ok: true,
        value: {
          accept: [
            { maxSize: 1_000_000, pattern: "image/png" },
            { maxSize: 1_000_000, pattern: "image/svg+xml" },
          ],
          inputRequired: true,
          maxFiles: 3,
        },
      },
    ]);
  });

  it("keeps per-type sizes from an accept record", () => {
    expect(
      normalizeRestrictions({
        accept: {
          "application/pdf": { maxSize: "32MB" },
          "image/*": { maxSize: "8MB" },
        },
        inputRequired: true,
        maxFiles: 10,
      })
    ).toEqual({
      ok: true,
      value: {
        accept: [
          { maxSize: 32_000_000, pattern: "application/pdf" },
          { maxSize: 8_000_000, pattern: "image/*" },
        ],
        inputRequired: true,
        maxFiles: 10,
      },
    });
  });

  it.each([
    [
      "a type missing from the registry",
      { accept: ["application/x-unknown"] },
      "accept[0]",
      `puppy cannot verify or name files of type "application/x-unknown". Accept a listed type, or add "application/x-unknown" to the registry: ${listed}.`,
    ],
    [
      "a wildcard that matches no known type",
      { accept: { "font/*": { maxSize: "1MB" } } },
      'accept["font/*"]',
      `"font/*" matches no type puppy can verify. Accept a listed type: ${listed}.`,
    ],
    [
      "the same type twice",
      { accept: ["image/png", "IMAGE/png"] },
      "accept[1]",
      'accept[1] repeats "image/png". List each type once.',
    ],
    [
      "an empty accept",
      { accept: [] },
      "accept",
      `accept lists no types. List at least one of: ${listed}.`,
    ],
    [
      "a route size beside per-type sizes",
      { accept: { "image/*": { maxSize: "8MB" } }, maxSize: "1MB" },
      "maxSize",
      "maxSize is set both on the route and per type in accept. Remove the route maxSize and keep the per-type sizes.",
    ],
    [
      "zero files",
      { accept: ["image/*"], maxFiles: 0 },
      "maxFiles",
      "maxFiles is 0. Use a whole number of files per batch, at least 1.",
    ],
    [
      "a per-type size that is not whole bytes",
      { accept: { "image/*": { maxSize: "1.5B" } } },
      'accept["image/*"]',
      `accept["image/*"] maxSize "1.5B" ${sizeHelp}`,
    ],
  ] as const)("fails at startup on %s", (_, route, field, message) => {
    expect(normalizeRestrictions({ ...route, inputRequired: false })).toEqual({
      field,
      message,
      ok: false,
    });
  });
});

describe("checkFile", () => {
  const images = config([{ maxSize: 8_000_000, pattern: "image/*" }]);

  it("rejects SVG against image/*", () => {
    expect(checkFile(images, { size: 10, type: "image/svg+xml" })).toEqual({
      ok: false,
      reason: "type",
    });
  });

  it("accepts SVG when the route lists it exactly", () => {
    expect(
      verdict(
        checkFile(config([{ maxSize: 1000, pattern: "image/svg+xml" }]), {
          size: 10,
          type: "image/svg+xml",
        })
      )
    ).toEqual({
      ext: ".svg",
      rule: { maxSize: 1000, pattern: "image/svg+xml" },
    });
  });

  it.each([
    [
      "exact first",
      [
        { maxSize: 1_000_000, pattern: "image/png" },
        { maxSize: 8_000_000, pattern: "image/*" },
      ],
    ],
    [
      "wildcard first",
      [
        { maxSize: 8_000_000, pattern: "image/*" },
        { maxSize: 1_000_000, pattern: "image/png" },
      ],
    ],
  ] as const)(
    "prefers an exact pattern over a wildcard with the %s",
    (_, accept) => {
      expect([
        checkFile(config(accept), { size: 2_000_000, type: "image/png" }),
        verdict(
          checkFile(config(accept), { size: 2_000_000, type: "image/jpeg" })
        ),
      ]).toEqual([
        { maxSize: 1_000_000, ok: false, reason: "size" },
        { ext: ".jpg", rule: { maxSize: 8_000_000, pattern: "image/*" } },
      ]);
    }
  );

  it("rejects one byte over a 4MB limit and accepts the limit itself", () => {
    const pngs = config([{ maxSize: 4_000_000, pattern: "image/png" }]);

    expect([
      checkFile(pngs, { size: 4_000_001, type: "image/png" }),
      checkFile(pngs, { size: 4_000_000, type: "image/png" }).ok,
    ]).toEqual([{ maxSize: 4_000_000, ok: false, reason: "size" }, true]);
  });

  it("applies the declared type's own size, so a 9 MB JPEG cannot borrow the PDF limit", () => {
    const attachments = config([
      { maxSize: 8_000_000, pattern: "image/*" },
      { maxSize: 32_000_000, pattern: "application/pdf" },
    ]);

    expect([
      checkFile(attachments, { size: 9_000_000, type: "image/jpeg" }),
      verdict(
        checkFile(attachments, { size: 9_000_000, type: "application/pdf" })
      ),
    ]).toEqual([
      { maxSize: 8_000_000, ok: false, reason: "size" },
      {
        ext: ".pdf",
        rule: { maxSize: 32_000_000, pattern: "application/pdf" },
      },
    ]);
  });

  it.each(["application/zip", "", "image/jpg"])(
    "rejects the unknown declared type %j",
    (type) => {
      expect(checkFile(images, { size: 1, type })).toEqual({
        ok: false,
        reason: "type",
      });
    }
  );

  it("normalizes the declared type before matching", () => {
    expect(
      verdict(checkFile(images, { size: 1, type: "IMAGE/JPEG; q=1" }))
    ).toEqual({
      ext: ".jpg",
      rule: { maxSize: 8_000_000, pattern: "image/*" },
    });
  });
});
