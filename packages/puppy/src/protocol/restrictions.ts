import * as Array from "effect/Array";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";

import type { DecodeError } from "./decode.js";
import { decodeWith, nonNegativeInt } from "./decode.js";
import type { KnownType } from "./mime.js";
import { classPolicy, knownTypes, lookupType, normalizeType } from "./mime.js";

export type SizeUnit = "B" | "KB" | "MB" | "GB" | "KiB" | "MiB" | "GiB";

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

export interface AcceptedFile {
  readonly known: KnownType;
  readonly rule: AcceptRule;
}

export type FileRejection =
  | { readonly reason: "type" }
  | { readonly reason: "size"; readonly maxSize: number };

const defaultMaxSize = 4_000_000;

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
  `${Predicate.isNumber(size) ? size : `"${size}"`} is not a whole number of bytes. Write a byte count such as 4000000, or a size such as "4MB" (4,000,000 bytes) or "4MiB" (4,194,304 bytes).`;

const sizeBytes = Schema.Union([Schema.Finite, Schema.String]).pipe(
  Schema.decodeTo(
    nonNegativeInt,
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

export const parseSize: (size: Size) => Result.Result<number, DecodeError> =
  decodeWith(sizeBytes);

const matchesPattern = (pattern: string, known: KnownType): boolean =>
  pattern.endsWith("/*")
    ? classPolicy[known.class].wildcard &&
      known.type.startsWith(pattern.slice(0, -1))
    : pattern === known.type;

const listedTypes = knownTypes.map((known) => known.type).join(", ");

const patternProblem = (
  pattern: string,
  earlier: readonly string[]
): Option.Option<string> => {
  if (earlier.includes(pattern)) {
    return Option.some(`"${pattern}" is listed twice. List each type once.`);
  }

  if (knownTypes.some((known) => matchesPattern(pattern, known))) {
    return Option.none();
  }

  return Option.some(
    pattern.endsWith("/*")
      ? `"${pattern}" matches no type puppy can verify. Accept a listed type: ${listedTypes}.`
      : `puppy cannot verify or name files of type "${pattern}". Accept a listed type, or add "${pattern}" to the registry: ${listedTypes}.`
  );
};

const acceptIssue = (
  entries: readonly (readonly [path: PropertyKey, raw: string])[]
): Schema.FilterOutput => {
  const listed = entries.map(([path, raw]) => ({
    path,
    pattern: normalizeType(raw),
  }));

  if (!Array.isReadonlyArrayNonEmpty(listed)) {
    return `No types listed. List at least one of: ${listedTypes}.`;
  }

  return Array.findFirst(listed, ({ path, pattern }, index) =>
    Option.map(
      patternProblem(
        pattern,
        listed.slice(0, index).map((earlier) => earlier.pattern)
      ),
      (issue) => ({ issue, path: [path] })
    )
  ).pipe(Option.getOrUndefined);
};

const acceptList = Schema.Array(Schema.String).check(
  Schema.makeFilter((list: readonly string[]) =>
    acceptIssue(list.map((pattern, index) => [index, pattern] as const))
  )
);

const acceptRecord = Schema.Record(
  Schema.String,
  Schema.Struct({ maxSize: sizeBytes })
).check(
  Schema.makeFilter(
    (record: Readonly<Record<string, { readonly maxSize: number }>>) =>
      acceptIssue(
        Object.keys(record).map((pattern) => [pattern, pattern] as const)
      )
  )
);

const fileCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

const acceptRule = Schema.Struct({
  maxSize: nonNegativeInt,
  pattern: Schema.String,
}) satisfies Schema.Codec<AcceptRule>;

export const restrictionConfig = Schema.Struct({
  accept: Schema.Array(acceptRule).check(Schema.isMinLength(1)),
  inputRequired: Schema.Boolean,
  maxFiles: fileCount,
}) satisfies Schema.Codec<RestrictionConfig>;

const routeOptions = Schema.Struct({
  accept: Schema.Union([acceptList, acceptRecord]),
  inputRequired: Schema.Boolean,
  maxFiles: Schema.optionalKey(fileCount),
  maxSize: Schema.optionalKey(sizeBytes),
}).check(
  Schema.makeFilter(
    (route) =>
      !Predicate.isObject(route.accept) ||
      route.maxSize === undefined || {
        issue:
          "The route sets maxSize and accept sets one per type. Remove the route maxSize and keep the per-type sizes.",
        path: ["maxSize"],
      }
  )
);

const restrictionsFromRoute = routeOptions.pipe(
  Schema.decodeTo(restrictionConfig, {
    decode: SchemaGetter.transform((route) => ({
      accept: Predicate.isObject(route.accept)
        ? Object.entries(route.accept).map(([pattern, rule]) => ({
            maxSize: rule.maxSize,
            pattern: normalizeType(pattern),
          }))
        : route.accept.map((pattern) => ({
            maxSize: route.maxSize ?? defaultMaxSize,
            pattern: normalizeType(pattern),
          })),
      inputRequired: route.inputRequired,
      maxFiles: route.maxFiles ?? 1,
    })),
    encode: SchemaGetter.forbidden(
      () => "Route restrictions decode from route options only"
    ),
  })
);

const decodeRestrictions = decodeWith(restrictionsFromRoute);

export const normalizeRestrictions = (
  route: RouteRestrictions
): Result.Result<RestrictionConfig, DecodeError> =>
  Result.map(decodeRestrictions(route), (config) =>
    Object.freeze({
      ...config,
      accept: Object.freeze(config.accept.map((rule) => Object.freeze(rule))),
    })
  );

const ruleFor = (
  config: RestrictionConfig,
  known: KnownType
): Option.Option<AcceptRule> =>
  Array.findFirst(config.accept, (rule) => rule.pattern === known.type).pipe(
    Option.orElse(() =>
      Array.findFirst(config.accept, (rule) =>
        matchesPattern(rule.pattern, known)
      )
    )
  );

export const checkFile = (
  config: RestrictionConfig,
  file: { readonly type: string; readonly size: number }
): Result.Result<AcceptedFile, FileRejection> =>
  Option.flatMap(lookupType(file.type), (known) =>
    Option.map(ruleFor(config, known), (rule) => ({ known, rule }))
  ).pipe(
    Result.fromOption((): FileRejection => ({ reason: "type" })),
    Result.filterOrFail(
      (accepted) => file.size <= accepted.rule.maxSize,
      (accepted): FileRejection => ({
        maxSize: accepted.rule.maxSize,
        reason: "size",
      })
    )
  );
