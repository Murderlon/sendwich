import * as Array from "effect/Array";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";

import type { FileClaim } from "./types.js";

export type FileRejection =
  | { readonly reason: "type" }
  | { readonly reason: "size"; readonly maxSize: number };

export interface Restrictions {
  readonly accept: readonly string[];
  readonly maxFiles: number | null;
  readonly check: (file: FileClaim) => Result.Result<void, FileRejection>;
  readonly acceptsType: (type: string) => boolean;
}

const mediaType = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u;

export const mediaTypeOf = (type: string): Option.Option<string> => {
  const essence = (type.split(";", 1)[0] ?? "").trim().toLowerCase();

  return mediaType.test(essence) ? Option.some(essence) : Option.none();
};

const sizeText = /^\d+(?:\.\d+)?(?:B|KB|MB|GB|KiB|MiB|GiB)$/u;

const byteSizeOf = (
  size: number | string
): Option.Option<ByteSize.ByteSize> => {
  if (Predicate.isNumber(size)) {
    return ByteSize.fromInput(size);
  }

  return sizeText.test(size)
    ? ByteSize.fromString(size.replace("KB", "kB"))
    : Option.none();
};

const sizeHelp = (size: number | string): string =>
  Predicate.isString(size) && !sizeText.test(size)
    ? `"${size}" is not a size. Write digits and then one of B, KB, MB, GB, KiB, MiB and GiB with no space between, such as "4MB" or "1.5GiB", or a byte count such as 4000000.`
    : `${Predicate.isNumber(size) ? size : `"${size}"`} is not a whole number of bytes. Write a byte count such as 4000000, or a size such as "4MB" (4,000,000 bytes) or "4MiB" (4,194,304 bytes).`;

export const sizeBytes = Schema.Union([Schema.Finite, Schema.String]).pipe(
  Schema.decodeTo(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    SchemaTransformation.transformEffect({
      decode: (size, options) =>
        Effect.fromOption(
          Option.flatMap(byteSizeOf(size), ByteSize.toNumber)
        ).pipe(
          Effect.mapError(
            () =>
              new SchemaIssue.InvalidValue(
                { message: sizeHelp(size) },
                size,
                options
              )
          )
        ),
      encode: Effect.succeed,
    })
  )
);

const byteCount = new Intl.NumberFormat("en");

const exactText = (bytes: number) =>
  `${byteCount.format(bytes)} ${bytes === 1 ? "byte" : "bytes"}`;

const scaledText = (bytes: number) =>
  bytes < 1000
    ? exactText(bytes)
    : ByteSize.format(ByteSize.bytes(bytes), {
        precision: 1,
        system: "decimal",
      });

export const sizeTexts = (
  size: number,
  limit: number
): readonly [size: string, limit: string] => {
  const scaled = [scaledText(size), scaledText(limit)] as const;

  return scaled[0] === scaled[1] ? [exactText(size), exactText(limit)] : scaled;
};

const acceptPattern =
  /^(?:\*\/\*|[a-z0-9!#$&^_.+-]+\/(?:\*|[a-z0-9!#$&^_.+-]+)|\.[^\s/\\]+)$/u;

const normalized = (pattern: string) =>
  (pattern.startsWith(".") ? pattern : (pattern.split(";", 1)[0] ?? ""))
    .trim()
    .toLowerCase();

export const acceptList = Schema.Array(Schema.String).check(
  Schema.makeFilter((list: readonly string[]) =>
    list.length === 0
      ? "accept lists no types. Leave accept out to take files of any type."
      : Array.findFirst(list, (pattern, index) =>
          acceptPattern.test(normalized(pattern))
            ? Option.none()
            : Option.some({
                issue: `"${pattern}" is not a MIME type, a type/* wildcard, "*/*" or a file extension such as ".heic".`,
                path: [index],
              })
        ).pipe(Option.getOrUndefined)
  )
);

const runsScript = (type: string) =>
  type === "text/html" ||
  type === "text/xsl" ||
  type.endsWith("/xml") ||
  type.endsWith("+xml");

const inertTypes: ReadonlySet<string> = new Set([
  "application/json",
  "application/pdf",
  "audio/aac",
  "audio/flac",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
  "image/avif",
  "image/bmp",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/jpeg",
  "image/png",
  "image/tiff",
  "image/vnd.microsoft.icon",
  "image/webp",
  "image/x-icon",
  "text/csv",
  "text/plain",
  "video/mp4",
  "video/ogg",
  "video/quicktime",
  "video/webm",
]);

const matches = (pattern: string, file: FileClaim) => {
  if (pattern === "*/*") {
    return true;
  }

  if (pattern.startsWith(".")) {
    return file.name.toLowerCase().endsWith(pattern);
  }

  const type = normalized(file.type);

  return pattern.endsWith("/*")
    ? type.startsWith(pattern.slice(0, -1)) && !runsScript(type)
    : type === pattern;
};

export const restrictionsOf = ({
  accept,
  maxFiles,
  maxSize,
}: {
  readonly accept?: readonly string[];
  readonly maxFiles?: number;
  readonly maxSize?: number;
}): Restrictions => {
  const patterns = accept?.map(normalized) ?? [];
  const limit = maxSize ?? Number.POSITIVE_INFINITY;

  const types = patterns.filter((pattern) => !pattern.startsWith("."));

  return {
    accept: patterns,
    acceptsType: (type) => {
      const essence = normalized(type);

      return (
        types.includes(essence) ||
        (inertTypes.has(essence) &&
          (patterns.length === 0 ||
            types.some((pattern) =>
              matches(pattern, { name: "", size: 0, type: essence })
            )))
      );
    },
    check: (file) => {
      if (
        patterns.length > 0 &&
        !patterns.some((pattern) => matches(pattern, file))
      ) {
        return Result.fail({ reason: "type" });
      }

      return file.size > limit
        ? Result.fail({ maxSize: limit, reason: "size" })
        : Result.void;
    },
    maxFiles: maxFiles ?? null,
  };
};
