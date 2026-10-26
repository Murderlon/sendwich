import * as Predicate from "effect/Predicate";

import type { ParseResult } from "./json.js";
import type { KnownType } from "./mime.js";
import { classPolicy, knownTypes, lookupType, normalizeType } from "./mime.js";

const unitBytes = {
  B: 1,
  GB: 1_000_000_000,
  GiB: 1_073_741_824,
  KB: 1000,
  KiB: 1024,
  MB: 1_000_000,
  MiB: 1_048_576,
} as const;

export type SizeUnit = keyof typeof unitBytes;

export type Size = number | `${number}${SizeUnit}`;

export type Accept =
  | readonly string[]
  | Readonly<Record<string, { readonly maxSize: Size }>>;

export interface AcceptRule {
  readonly pattern: string;
  readonly maxSize: number;
}

export interface RestrictionConfig {
  readonly accept: readonly AcceptRule[];
  readonly maxFiles: number;
  readonly inputRequired: boolean;
}

export interface RouteRestrictions {
  readonly accept: Accept;
  readonly maxSize?: Size;
  readonly maxFiles?: number;
  readonly inputRequired: boolean;
}

export type FileCheck =
  | { readonly ok: true; readonly known: KnownType; readonly rule: AcceptRule }
  | { readonly ok: false; readonly reason: "type" }
  | { readonly ok: false; readonly reason: "size"; readonly maxSize: number };

const defaultMaxSize: Size = "4MB";

const sizePattern =
  /^(?<whole>\d+)(?:\.(?<fraction>\d+))?(?<unit>B|KB|MB|GB|KiB|MiB|GiB)$/u;

const isSizeUnit = (unit: string): unit is SizeUnit =>
  Object.hasOwn(unitBytes, unit);

const bytesOf = (size: string): number | null => {
  const {
    fraction = "",
    unit = "",
    whole = "",
  } = sizePattern.exec(size)?.groups ?? {};

  if (!isSizeUnit(unit)) {
    return null;
  }

  const scale = 10n ** BigInt(fraction.length);

  const scaled =
    (BigInt(whole) * scale + BigInt(fraction || "0")) * BigInt(unitBytes[unit]);

  return scaled % scale === 0n ? Number(scaled / scale) : null;
};

const failure = (field: string | null, message: string) =>
  ({ field, message, ok: false }) as const;

export const parseSize = (size: Size): ParseResult<number> => {
  const bytes = Predicate.isNumber(size) ? size : bytesOf(size);

  return bytes !== null && Number.isSafeInteger(bytes) && bytes >= 0
    ? { ok: true, value: bytes }
    : failure(
        null,
        `${Predicate.isNumber(size) ? size : `"${size}"`} is not a whole number of bytes. Write a byte count such as 4000000, or a size such as "4MB" (4,000,000 bytes) or "4MiB" (4,194,304 bytes).`
      );
};

export const matchesPattern = (pattern: string, known: KnownType): boolean =>
  pattern.endsWith("/*")
    ? classPolicy[known.class].wildcard &&
      known.type.startsWith(pattern.slice(0, -1))
    : pattern === known.type;

const listedTypes = knownTypes.map((known) => known.type).join(", ");

const isPatternList = (accept: Accept): accept is readonly string[] =>
  Array.isArray(accept);

const sizedPatterns = (
  route: RouteRestrictions
): readonly (readonly [field: string, pattern: string, size: Size])[] =>
  isPatternList(route.accept)
    ? route.accept.map(
        (pattern, index) =>
          [
            `accept[${index}]`,
            pattern,
            route.maxSize ?? defaultMaxSize,
          ] as const
      )
    : Object.entries(route.accept).map(
        ([pattern, rule]) =>
          [`accept["${pattern}"]`, pattern, rule.maxSize] as const
      );

export const normalizeRestrictions = (
  route: RouteRestrictions
): ParseResult<RestrictionConfig> => {
  const maxFiles = route.maxFiles ?? 1;

  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1) {
    return failure(
      "maxFiles",
      `maxFiles is ${maxFiles}. Use a whole number of files per batch, at least 1.`
    );
  }

  if (!isPatternList(route.accept) && route.maxSize !== undefined) {
    return failure(
      "maxSize",
      "maxSize is set both on the route and per type in accept. Remove the route maxSize and keep the per-type sizes."
    );
  }

  const sized = sizedPatterns(route);

  if (sized.length === 0) {
    return failure(
      "accept",
      `accept lists no types. List at least one of: ${listedTypes}.`
    );
  }

  const rules: AcceptRule[] = [];

  for (const [field, raw, size] of sized) {
    const pattern = normalizeType(raw);

    if (rules.some((rule) => rule.pattern === pattern)) {
      return failure(
        field,
        `${field} repeats "${pattern}". List each type once.`
      );
    }

    if (!knownTypes.some((known) => matchesPattern(pattern, known))) {
      return failure(
        field,
        pattern.endsWith("/*")
          ? `"${pattern}" matches no type puppy can verify. Accept a listed type: ${listedTypes}.`
          : `puppy cannot verify or name files of type "${pattern}". Accept a listed type, or add "${pattern}" to the registry: ${listedTypes}.`
      );
    }

    const maxSize = parseSize(size);

    if (!maxSize.ok) {
      return failure(field, `${field} maxSize ${maxSize.message}`);
    }

    rules.push({ maxSize: maxSize.value, pattern });
  }

  return {
    ok: true,
    value: { accept: rules, inputRequired: route.inputRequired, maxFiles },
  };
};

export const checkFile = (
  config: RestrictionConfig,
  file: { readonly type: string; readonly size: number }
): FileCheck => {
  const known = lookupType(file.type);

  if (known === null) {
    return { ok: false, reason: "type" };
  }

  const matching = config.accept.filter((rule) =>
    matchesPattern(rule.pattern, known)
  );

  const rule =
    matching.find((candidate) => candidate.pattern === known.type) ??
    matching[0];

  if (rule === undefined) {
    return { ok: false, reason: "type" };
  }

  return file.size > rule.maxSize
    ? { maxSize: rule.maxSize, ok: false, reason: "size" }
    : { known, ok: true, rule };
};
