import type { ParseResult } from "./json.js";
import type { KnownType } from "./mime.js";

export type Size = number | `${number}${"B" | "KB" | "MB" | "GB" | "KiB" | "MiB" | "GiB"}`;
export type Accept = readonly string[] | Readonly<Record<string, { readonly maxSize: Size }>>;
export type AcceptRule = { readonly pattern: string; readonly maxSize: number };
export type RestrictionConfig = {
  readonly accept: readonly AcceptRule[];
  readonly maxFiles: number;
  readonly inputRequired: boolean;
};
export type FileCheck =
  | { readonly ok: true; readonly known: KnownType; readonly rule: AcceptRule }
  | { readonly ok: false; readonly reason: "type" }
  | { readonly ok: false; readonly reason: "size"; readonly maxSize: number };

export function parseSize(size: Size): ParseResult<number> {
  // TODO Decimal MB and binary MiB, finite nonnegative safe integer byte counts only.
  throw new Error("not implemented");
}

export function normalizeRestrictions(config: {
  accept: Accept;
  maxSize?: Size;
  maxFiles?: number;
  inputRequired: boolean;
}): ParseResult<RestrictionConfig> {
  // TODO Normalize once at route construction. Every accept rule has a byte limit, maxFiles defaults to 1.
  // TODO Missing array maxSize defaults to 4MB. Freeze normalized config used by both POST and routeConfig.
  // TODO D4: every pattern must resolve against knownTypes. An exact type missing from the table fails with
  // TODO "puppy cannot verify or name files of type X. Accept a listed type, or add X to the registry".
  // TODO A wildcard must match at least one known type; "image/*" resolves to class raster only, never SVG.
  throw new Error("not implemented");
}

export function matchesPattern(pattern: string, known: KnownType): boolean {
  // TODO exact: pattern === known.type. "image/*": known.class === "raster". "<top>/*": known.type starts with "<top>/".
  throw new Error("not implemented");
}

export function checkFile(
  config: RestrictionConfig,
  file: { readonly type: string; readonly size: number },
): FileCheck {
  // TODO The one restriction rule both ends run. The client builds a Rejection from it, the server fails authorize.
  // TODO known = lookupType(file.type), null is "type". Exact pattern beats wildcard, so a PNG cap under image/* wins.
  // TODO size > rule.maxSize is "size" with that rule's maxSize. known.ext is the only extension source.
  throw new Error("not implemented");
}
