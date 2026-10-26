import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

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

const ascii = (value: string): number[] => [...encoder.encode(value)];

const at = (offset: number, bytes: readonly number[]): Magic => ({
  bytes,
  offset,
});

const mp4Brands = [
  "M4V ",
  "XAVC",
  "avc1",
  "dash",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "isom",
  "mmp4",
  "mp41",
  "mp42",
  "qt  ",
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
    class: "audio",
    ext: ".wav",
    signature: {
      anyOf: [[at(0, ascii("RIFF")), at(8, ascii("WAVE"))]],
      kind: "magic",
    },
    type: "audio/wav",
  },
  {
    class: "audio",
    ext: ".mp3",
    signature: {
      anyOf: [2, 3, 4].map((major) => [at(0, [...ascii("ID3"), major])]),
      kind: "magic",
    },
    type: "audio/mpeg",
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

export const knownTypeName = Schema.Literals(
  knownTypes.map((known) => known.type)
);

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

const textControls = new Set([0x09, 0x0a, 0x0c, 0x0d, 0x1b]);

const hasBinaryByte = (window: Uint8Array): boolean => {
  for (const byte of window) {
    if (byte < 0x20 && !textControls.has(byte)) {
      return true;
    }
  }

  return false;
};

const wholeText = new TextDecoder("utf-8", { fatal: true });

const decodeWhole = Option.liftThrowable((window: Uint8Array) =>
  wholeText.decode(window)
);

const decodeCut = Option.liftThrowable((window: Uint8Array) =>
  new TextDecoder("utf-8", { fatal: true }).decode(window, { stream: true })
);

const textOf = (head: Uint8Array, size: number): Option.Option<string> => {
  const window = head.subarray(0, textSniffWindow);

  if (hasBinaryByte(window)) {
    return Option.none();
  }

  return window.length < size ? decodeCut(window) : decodeWhole(window);
};

const matches = (pattern: readonly Magic[], head: Uint8Array): boolean =>
  pattern.every(
    ({ bytes, offset }) =>
      head.length >= offset + bytes.length &&
      bytes.every((byte, index) => head[offset + index] === byte)
  );

export const sniff = (
  head: Uint8Array,
  size: number
): Option.Option<KnownType> =>
  Array.findFirst(magicTypes, ({ anyOf }) =>
    anyOf.some((pattern) => matches(pattern, head))
  ).pipe(
    Option.orElse(() =>
      Option.flatMap(textOf(head, size), (source) =>
        Array.findFirst(
          textTypes,
          ({ root }) => root === null || root.test(source)
        )
      )
    ),
    Option.map(({ known }): KnownType => known)
  );

export const sniffLength = (known: KnownType): number =>
  known.signature.kind === "magic" ? sniffWindow : textSniffWindow;

export const servesInline = (known: KnownType): boolean =>
  classPolicy[known.class].inline;

export const normalizeType = (type: string): string =>
  (type.split(";", 1)[0] ?? "").trim().toLowerCase();

export const lookupType = (type: string): Option.Option<KnownType> => {
  const normalized = normalizeType(type);

  return Array.findFirst(
    knownTypes,
    (known: KnownType) => known.type === normalized
  );
};
