export const classPolicy = {
  audio: { inline: true, wildcard: true },
  document: { inline: false, wildcard: true },
  raster: { inline: true, wildcard: true },
  text: { inline: false, wildcard: true },
  vector: { inline: false, wildcard: false },
  video: { inline: true, wildcard: true },
} as const satisfies Readonly<
  Record<string, { readonly inline: boolean; readonly wildcard: boolean }>
>;

export type MediaClass = keyof typeof classPolicy;

export interface Magic {
  readonly offset: number;
  readonly bytes: readonly number[];
}

export type Signature =
  | { readonly kind: "magic"; readonly anyOf: readonly (readonly Magic[])[] }
  | { readonly kind: "text"; readonly xmlRoot: string | null };

export interface KnownType {
  readonly type: string;
  readonly ext: `.${string}`;
  readonly class: MediaClass;
  readonly signature: Signature;
}

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const ascii = (value: string): number[] => [...encoder.encode(value)];

const at = (offset: number, bytes: readonly number[]): Magic => ({
  bytes,
  offset,
});

const mp4Brands = [
  "avc1",
  "dash",
  "iso2",
  "iso4",
  "iso5",
  "iso6",
  "isom",
  "mmp4",
  "mp41",
  "mp42",
];

export const knownTypes = [
  {
    class: "raster",
    ext: ".jpg",
    signature: { anyOf: [[at(0, [0xff, 0xd8, 0xff])]], kind: "magic" },
    type: "image/jpeg",
  },
  {
    class: "raster",
    ext: ".png",
    signature: {
      anyOf: [[at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]],
      kind: "magic",
    },
    type: "image/png",
  },
  {
    class: "raster",
    ext: ".gif",
    signature: {
      anyOf: [[at(0, ascii("GIF87a"))], [at(0, ascii("GIF89a"))]],
      kind: "magic",
    },
    type: "image/gif",
  },
  {
    class: "raster",
    ext: ".webp",
    signature: {
      anyOf: [[at(0, ascii("RIFF")), at(8, ascii("WEBP"))]],
      kind: "magic",
    },
    type: "image/webp",
  },
  {
    class: "raster",
    ext: ".avif",
    signature: {
      anyOf: [[at(4, ascii("ftypavif"))], [at(4, ascii("ftypavis"))]],
      kind: "magic",
    },
    type: "image/avif",
  },
  {
    class: "video",
    ext: ".mp4",
    signature: {
      anyOf: mp4Brands.map((brand) => [
        at(4, ascii("ftyp")),
        at(8, ascii(brand)),
      ]),
      kind: "magic",
    },
    type: "video/mp4",
  },
  {
    class: "document",
    ext: ".pdf",
    signature: { anyOf: [[at(0, ascii("%PDF-"))]], kind: "magic" },
    type: "application/pdf",
  },
  {
    class: "vector",
    ext: ".svg",
    signature: { kind: "text", xmlRoot: "svg" },
    type: "image/svg+xml",
  },
  {
    class: "text",
    ext: ".txt",
    signature: { kind: "text", xmlRoot: null },
    type: "text/plain",
  },
] as const satisfies readonly KnownType[];

export type KnownTypeName = (typeof knownTypes)[number]["type"];

const magicTypes = knownTypes.flatMap((known) =>
  known.signature.kind === "magic"
    ? [{ anyOf: known.signature.anyOf, known }]
    : []
);

export const sniffWindow: number = Math.max(
  ...magicTypes.flatMap(({ anyOf }) =>
    anyOf.flat().map((magic) => magic.offset + magic.bytes.length)
  )
);

export const textSniffWindow = 4096;

const space = String.raw`[\t\n\r ]`;

const comment = "<!--(?:[^-]|-(?!-))*-->";

const quoted = `"[^"]*"|'[^']*'`;

const subset = String.raw`\[(?:[^\]"'<]|${quoted}|${comment}|<(?!!--))*\]`;

const doctype = String.raw`<!DOCTYPE(?:[^>\["']|${quoted}|${subset})*>`;

const declaration = String.raw`<\?xml${space}(?:[^?]|\?(?!>))*\?>`;

const xmlRootPattern = (root: string): RegExp =>
  new RegExp(
    `^(?:${declaration})?(?:${space}|${comment}|${doctype})*<${root}[\\t\\n\\r />]`,
    "u"
  );

const textTypes = knownTypes
  .flatMap((known) =>
    known.signature.kind === "text"
      ? [
          {
            known,
            root:
              known.signature.xmlRoot === null
                ? null
                : xmlRootPattern(known.signature.xmlRoot),
          },
        ]
      : []
  )
  .toSorted(
    (left, right) => Number(left.root === null) - Number(right.root === null)
  );

const utf8Leads = [
  { from: 0xc2, high: 0xbf, low: 0x80, pending: 1, to: 0xdf },
  { from: 0xe0, high: 0xbf, low: 0xa0, pending: 2, to: 0xe0 },
  { from: 0xe1, high: 0xbf, low: 0x80, pending: 2, to: 0xec },
  { from: 0xed, high: 0x9f, low: 0x80, pending: 2, to: 0xed },
  { from: 0xee, high: 0xbf, low: 0x80, pending: 2, to: 0xef },
  { from: 0xf0, high: 0xbf, low: 0x90, pending: 3, to: 0xf0 },
  { from: 0xf1, high: 0xbf, low: 0x80, pending: 3, to: 0xf3 },
  { from: 0xf4, high: 0x8f, low: 0x80, pending: 3, to: 0xf4 },
];

const textControls = new Set([0x09, 0x0a, 0x0c, 0x0d]);

const isUtf8Text = (head: Uint8Array, truncated: boolean): boolean => {
  let pending = 0;
  let low = 0x80;
  let high = 0xbf;

  for (const byte of head) {
    if (pending > 0) {
      if (byte < low || byte > high) {
        return false;
      }

      pending -= 1;
      low = 0x80;
      high = 0xbf;
    } else if (byte < 0x80) {
      if (byte < 0x20 ? !textControls.has(byte) : byte === 0x7f) {
        return false;
      }
    } else {
      const lead = utf8Leads.find(
        (candidate) => byte >= candidate.from && byte <= candidate.to
      );

      if (lead === undefined) {
        return false;
      }

      ({ high, low, pending } = lead);
    }
  }

  return pending === 0 || truncated;
};

const matches = (pattern: readonly Magic[], head: Uint8Array): boolean =>
  pattern.every(
    ({ bytes, offset }) =>
      head.length >= offset + bytes.length &&
      bytes.every((byte, index) => head[offset + index] === byte)
  );

export const sniff = (head: Uint8Array, size: number): KnownType | null => {
  const magic = magicTypes.find(({ anyOf }) =>
    anyOf.some((pattern) => matches(pattern, head))
  );

  if (magic !== undefined) {
    return magic.known;
  }

  const textHead = head.subarray(0, textSniffWindow);

  if (!isUtf8Text(textHead, textHead.length < size)) {
    return null;
  }

  const source = decoder.decode(textHead);

  return (
    textTypes.find(({ root }) => root === null || root.test(source))?.known ??
    null
  );
};

export const sniffLength = (known: KnownType): number =>
  known.signature.kind === "magic" ? sniffWindow : textSniffWindow;

export const servesInline = (known: KnownType): boolean =>
  classPolicy[known.class].inline;

export const normalizeType = (type: string): string =>
  (type.split(";", 1)[0] ?? "").trim().toLowerCase();

export const lookupType = (type: string): KnownType | null => {
  const normalized = normalizeType(type);

  return knownTypes.find((known) => known.type === normalized) ?? null;
};
