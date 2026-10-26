type Byte = number | null;

export type Magic = { readonly offset: number; readonly bytes: readonly Byte[] };

export type Signature =
  | { readonly kind: "magic"; readonly anyOf: readonly (readonly Magic[])[] }
  | { readonly kind: "text"; readonly mustInclude: readonly string[] };

export type MediaClass = "raster" | "vector" | "audio" | "video" | "document" | "archive" | "text";

export type KnownType = {
  readonly type: string;
  readonly ext: `.${string}`;
  readonly class: MediaClass;
  readonly signature: Signature;
};

const ascii = (text: string): Byte[] => [...text].map((char) => char.charCodeAt(0));
const at = (offset: number, bytes: readonly Byte[]): Magic => ({ offset, bytes });

export const knownTypes = [
  {
    type: "image/jpeg",
    ext: ".jpg",
    class: "raster",
    signature: { kind: "magic", anyOf: [[at(0, [0xff, 0xd8, 0xff])]] },
  },
  {
    type: "image/png",
    ext: ".png",
    class: "raster",
    signature: {
      kind: "magic",
      anyOf: [[at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]],
    },
  },
  {
    type: "image/gif",
    ext: ".gif",
    class: "raster",
    signature: { kind: "magic", anyOf: [[at(0, ascii("GIF87a"))], [at(0, ascii("GIF89a"))]] },
  },
  {
    type: "image/webp",
    ext: ".webp",
    class: "raster",
    signature: { kind: "magic", anyOf: [[at(0, ascii("RIFF")), at(8, ascii("WEBP"))]] },
  },
  {
    type: "image/avif",
    ext: ".avif",
    class: "raster",
    signature: { kind: "magic", anyOf: [[at(4, ascii("ftypavif"))], [at(4, ascii("ftypavis"))]] },
  },
  {
    type: "application/pdf",
    ext: ".pdf",
    class: "document",
    signature: { kind: "magic", anyOf: [[at(0, ascii("%PDF-"))]] },
  },
  {
    type: "image/svg+xml",
    ext: ".svg",
    class: "vector",
    signature: { kind: "text", mustInclude: ["<svg"] },
  },
  {
    type: "text/plain",
    ext: ".txt",
    class: "text",
    signature: { kind: "text", mustInclude: [] },
  },
] as const satisfies readonly KnownType[];
// TODO Coverage is a starting set, not finished policy. Add rows (mp4 with brand list, mp3, zip, heic, webm) with
// TODO conformance fixtures per row. The "text" signature kind is an OPEN QUESTION (README): until the owner
// TODO settles SVG and text policy, sniff() fails closed on it, so routes accepting those types reject every upload.

export type KnownTypeName = (typeof knownTypes)[number]["type"];

export const sniffWindow: number = Math.max(
  512,
  ...knownTypes.flatMap((known) =>
    known.signature.kind === "magic"
      ? known.signature.anyOf.flatMap((pattern) =>
          pattern.map((magic) => magic.offset + magic.bytes.length),
        )
      : [],
  ),
);

export function normalizeType(type: string): string {
  // TODO Lowercase, strip parameters and surrounding whitespace: "Image/PNG; q=1" becomes "image/png".
  throw new Error("not implemented");
}

export function lookupType(type: string): KnownType | null {
  // TODO Exact lookup of normalizeType(type) in knownTypes. No alias guessing, no filename extensions.
  throw new Error("not implemented");
}

export function sniff(known: KnownType, head: Uint8Array): boolean {
  // TODO magic: some pattern in anyOf where EVERY Magic matches head at its offset; null bytes are wildcards.
  // TODO        A head shorter than offset + length fails. WebP therefore needs RIFF and WEBP; GIF takes either header.
  // TODO text:  return false until the open SVG/text question is settled. Fail closed, never pass by default.
  throw new Error("not implemented");
}

export function servesInline(known: KnownType): boolean {
  // TODO Derived from class, not a second list: raster, audio and video are inline. Everything else is attachment.
  throw new Error("not implemented");
}
