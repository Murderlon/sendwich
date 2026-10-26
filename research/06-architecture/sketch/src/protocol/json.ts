export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };
export type JsonSafe<T> = T extends string | number | boolean | null
  ? T
  : T extends (...args: never[]) => unknown
    ? never
    : T extends Date | Map<unknown, unknown> | Set<unknown> | PromiseLike<unknown>
      ? never
      : T extends readonly unknown[]
        ? { [K in keyof T]: JsonSafe<T[K]> }
        : T extends object
          ? { [K in keyof T]: JsonSafe<T[K]> }
          : never;
export type ParseResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string; readonly field?: string };

export function parseJson(value: unknown): ParseResult<Json> {
  // TODO Reject undefined, nonfinite numbers, cycles, nonplain instances, accessors, symbols, and prototype pollution keys.
  // TODO Require bounded depth and encoded length before signing. Preserve null and interfaces' ordinary object values.
  throw new Error("not implemented");
}
