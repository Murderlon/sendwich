import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { describe, expect, it } from "vitest";

import {
  knownTypes,
  lookupType,
  servesInline,
  sniff,
  sniffLength,
  sniffWindow,
  textSniffWindow,
} from "#protocol";

const encoder = new TextEncoder();

const ascii = (value: string): Uint8Array => encoder.encode(value);

const bytes = (...parts: readonly (string | readonly number[])[]): Uint8Array =>
  new Uint8Array(
    parts.flatMap((part) =>
      Predicate.isString(part) ? [...ascii(part)] : part
    )
  );

const sniffed = (head: Uint8Array, size = head.length): string | null =>
  Option.getOrNull(Option.map(sniff(head, size), (known) => known.type));

const riffSize = [0x24, 0x08, 0x00, 0x00];

describe("sniff", () => {
  it.each([
    [
      "PNG",
      bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
      "image/png",
    ],
    ["JPEG", bytes([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), "image/jpeg"],
    ["GIF87a", bytes("GIF87a", [0x01, 0x00]), "image/gif"],
    ["GIF89a", bytes("GIF89a", [0x01, 0x00]), "image/gif"],
    ["WebP", bytes("RIFF", riffSize, "WEBPVP8 "), "image/webp"],
    ["AVIF", bytes([0, 0, 0, 0x1c], "ftypavif"), "image/avif"],
    ["AVIF sequence", bytes([0, 0, 0, 0x1c], "ftypavis"), "image/avif"],
    ["MP4 isom", bytes([0, 0, 0, 0x18], "ftypisom", [0, 0, 2, 0]), "video/mp4"],
    ["MP4 mp42", bytes([0, 0, 0, 0x18], "ftypmp42", [0, 0, 0, 0]), "video/mp4"],
    [
      "QuickTime qt",
      bytes([0, 0, 0, 0x14], "ftypqt  ", [0, 0, 2, 0]),
      "video/mp4",
    ],
    ["M4V", bytes([0, 0, 0, 0x1c], "ftypM4V ", [0, 0, 0, 1]), "video/mp4"],
    ["MP4 iso3", bytes([0, 0, 0, 0x18], "ftypiso3", [0, 0, 0, 0]), "video/mp4"],
    [
      "Sony XAVC",
      bytes([0, 0, 0, 0x18], "ftypXAVC", [0, 0, 0, 0]),
      "video/mp4",
    ],
    ["WAV", bytes("RIFF", riffSize, "WAVEfmt "), "audio/wav"],
    [
      "MP3 with ID3v2.3",
      bytes("ID3", [0x03, 0x00, 0x00, 0, 0, 0x10, 0]),
      "audio/mpeg",
    ],
    [
      "MP3 with ID3v2.4",
      bytes("ID3", [0x04, 0x00, 0x00, 0, 0, 0x10, 0]),
      "audio/mpeg",
    ],
    ["PDF", bytes("%PDF-1.7\n%", [0xe2, 0xe3, 0xcf, 0xd3]), "application/pdf"],
  ])("identifies a %s header", (_, head, type) => {
    expect(sniffed(head)).toBe(type);
  });

  it.each([
    ["WAVE without RIFF", bytes("RIFX", riffSize, "WAVEfmt "), null],
    ["an AVI header", bytes("RIFF", riffSize, "AVI LIST"), null],
    ["WEBP without RIFF", bytes("RIFX", riffSize, "WEBPVP8 "), null],
    ["RIFF cut before WEBP", bytes("RIFF", riffSize), null],
    ["an unknown GIF version", bytes("GIF88a"), "text/plain"],
    ["an unlisted ftyp brand", bytes([0, 0, 0, 0x14], "ftypcrx "), null],
    ["an MP4 brand without ftyp", bytes([0, 0, 0, 0x18], "moovisom"), null],
    ["an AVIF brand without ftyp", bytes([0, 0, 0, 0x18], "moovavif"), null],
    ["an MP3 frame without ID3", bytes([0xff, 0xfb, 0x90, 0x64, 0, 0]), null],
    ["ID3 as plain words", bytes("ID3 tags"), "text/plain"],
    [
      "HTML renamed to .png",
      bytes("<!DOCTYPE html><html><body>hi</body></html>"),
      "text/plain",
    ],
  ])("does not take %s for its neighbor", (_, head, type) => {
    expect(sniffed(head)).toBe(type);
  });

  it.each([
    ["GIF89a", "GIF89a", "image/gif"],
    ["PDF", "%PDF-1.4 hi", "application/pdf"],
    ["WebP", "RIFFabcdWEBPVP8 ", "image/webp"],
    ["WAV", "RIFFabcdWAVEfmt ", "audio/wav"],
    ["AVIF", "    ftypavif", "image/avif"],
    ["MP4", "    ftypisom", "video/mp4"],
  ])(
    "prefers the %s signature over text when every byte is printable",
    (_, source, type) => {
      expect(sniffed(ascii(source))).toBe(type);
    }
  );

  it.each([
    ["a bare root", '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
    ["a self-closing root", "<svg/>"],
    ["leading whitespace", "\n  \t<svg>"],
    ["an XML declaration", '<?xml version="1.0" encoding="UTF-8"?>\n<svg>'],
    [
      "a declaration, comment and public doctype",
      '<?xml version="1.0"?>\n<!-- Generator: Inkscape -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg version="1.1">',
    ],
    [
      "a doctype whose internal subset holds ]> in quotes and a comment",
      '<!DOCTYPE svg [\n  <!ENTITY ns "]>">\n  <!-- a ] comment > -->\n]>\n<svg>',
    ],
  ])("recognizes SVG with %s", (_, source) => {
    expect(sniffed(ascii(source))).toBe("image/svg+xml");
  });

  it("recognizes SVG after a UTF-8 byte order mark", () => {
    expect(sniffed(bytes([0xef, 0xbb, 0xbf], "<svg>"))).toBe("image/svg+xml");
  });

  it.each([
    ["an HTML root around svg", "<html><svg></svg></html>"],
    ["an upper-case root", "<SVG></SVG>"],
    ["a longer element name", "<svgfoo>"],
    ["a stylesheet instruction", '<?xml-stylesheet href="a.css"?><svg>'],
    ["a comment holding --", "<!-- a -- b --><svg>"],
    ["a root cut off by the end of the head", '<?xml version="1.0"?><svg'],
    ["a declaration that never closes", '<?xml version="1.0" <svg>'],
  ])("treats %s as plain text", (_, source) => {
    expect(sniffed(ascii(source))).toBe("text/plain");
  });

  it("does not look for an SVG root beyond the text window", () => {
    const comment = `<!--${"x".repeat(textSniffWindow)}-->`;

    expect(sniffed(ascii(`${comment}<svg>`))).toBe("text/plain");
  });

  it("rejects UTF-16 SVG", () => {
    expect(
      sniffed(
        bytes([0xff, 0xfe, 0x3c, 0x00, 0x73, 0x00, 0x76, 0x00, 0x67, 0x00])
      )
    ).toBeNull();
  });

  it.each([
    ["tabs, CR, LF and form feed", bytes("a\tb\r\nc\fd")],
    ["two, three and four byte characters", bytes("naïve café 日本 😀")],
    ["a byte order mark", bytes([0xef, 0xbb, 0xbf], "text")],
    ["an ANSI escape", bytes("a", [0x1b], "[0m")],
    ["DEL", bytes("ab", [0x7f], "cd")],
    ["a C1 control", bytes("ab", [0xc2, 0x85], "cd")],
  ])("identifies UTF-8 text with %s", (_, head) => {
    expect(sniffed(head)).toBe("text/plain");
  });

  it.each([
    ["NUL", bytes("ab", [0x00], "cd")],
    ["a C0 control", bytes("ab", [0x01], "cd")],
    ["a vertical tab", bytes("ab", [0x0b], "cd")],
    ["SUB", bytes("ab", [0x1a], "cd")],
    ["a file separator", bytes("ab", [0x1c], "cd")],
    ["an overlong slash", bytes([0xc0, 0xaf])],
    ["an overlong three-byte form", bytes([0xe0, 0x80, 0xaf])],
    ["a UTF-16 surrogate", bytes([0xed, 0xa0, 0x80])],
    ["a code point past U+10FFFF", bytes([0xf4, 0x90, 0x80, 0x80])],
    ["a lone continuation byte", bytes("a", [0x80])],
    ["an invalid lead byte", bytes([0xf5, 0x80, 0x80, 0x80])],
  ])("rejects text containing %s", (_, head) => {
    expect(sniffed(head)).toBeNull();
  });

  it("accepts a character cut by the end of the head when the file goes on", () => {
    const head = ascii("日本").subarray(0, 4);

    expect([sniffed(head, 6), sniffed(head, 4)]).toEqual(["text/plain", null]);
  });

  it("sniffs each head on its own, so a character cut in one head does not leak into the next", () => {
    const cut = ascii("日本").subarray(0, 4);

    expect([
      sniffed(cut, 6),
      sniffed(bytes([0xef, 0xbb, 0xbf], "<svg>")),
      sniffed(cut, 6),
      sniffed(ascii("plain")),
    ]).toEqual(["text/plain", "image/svg+xml", "text/plain", "text/plain"]);
  });

  it("checks text over the window only, so a character straddling it still passes", () => {
    const file = ascii(
      `${"a".repeat(textSniffWindow - 1)}日${"b".repeat(100)}`
    );

    expect(sniffed(file)).toBe("text/plain");
  });

  it("sniffs whole multi-megabyte buffers without spreading them", () => {
    const png = new Uint8Array(2_000_000);

    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    expect([sniffed(png), sniffed(ascii("x".repeat(2_000_000)))]).toEqual([
      "image/png",
      "text/plain",
    ]);
  });
});

describe("registry", () => {
  it("derives the binary sniff window from the largest signature end", () => {
    expect(sniffWindow).toBe(12);
  });

  it("asks for the text window only for text types", () => {
    expect(knownTypes.map((known) => [known.type, sniffLength(known)])).toEqual(
      [
        ["image/jpeg", 12],
        ["image/png", 12],
        ["image/gif", 12],
        ["image/webp", 12],
        ["image/avif", 12],
        ["video/mp4", 12],
        ["audio/wav", 12],
        ["audio/mpeg", 12],
        ["application/pdf", 12],
        ["image/svg+xml", 4096],
        ["text/plain", 4096],
      ]
    );
  });

  it("serves raster, video and audio inline and everything else as an attachment", () => {
    expect(
      knownTypes.map((known) => [known.type, servesInline(known)])
    ).toEqual([
      ["image/jpeg", true],
      ["image/png", true],
      ["image/gif", true],
      ["image/webp", true],
      ["image/avif", true],
      ["video/mp4", true],
      ["audio/wav", true],
      ["audio/mpeg", true],
      ["application/pdf", false],
      ["image/svg+xml", false],
      ["text/plain", false],
    ]);
  });

  it("looks up declared types after normalizing case and parameters, without aliases", () => {
    expect(
      ["Image/PNG; q=1", " text/plain;charset=utf-8 ", "image/jpg", ""].map(
        (type) =>
          Option.getOrNull(Option.map(lookupType(type), (known) => known.ext))
      )
    ).toEqual([".png", ".txt", null, null]);
  });
});
