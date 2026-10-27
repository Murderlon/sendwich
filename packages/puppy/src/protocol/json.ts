import { flow } from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

type JsonList = readonly Json[];

interface JsonRecord {
  readonly [key: string]: Json;
}

export type Json = null | boolean | number | string | JsonList | JsonRecord;

type UndefinedWhenOptional<T, K extends keyof T> =
  Partial<Pick<T, K>> extends Pick<T, K> ? Extract<T[K], undefined> : never;

export interface NotJsonSafe {
  readonly "puppy: claims, input, meta and results must be JSON: strings, finite numbers, booleans, null, arrays and plain objects": never;
}

export type JsonSafe<T> = T extends string | number | boolean | null
  ? T
  : T extends (...args: never[]) => void
    ? NotJsonSafe
    : T extends
          | Date
          | Map<unknown, unknown>
          | Set<unknown>
          | PromiseLike<unknown>
      ? NotJsonSafe
      : T extends readonly unknown[]
        ? { [K in keyof T]: JsonSafe<T[K]> }
        : T extends object
          ? {
              [K in keyof T]:
                | JsonSafe<Exclude<T[K], undefined>>
                | UndefinedWhenOptional<T, K>;
            }
          : NotJsonSafe;

export const json: Schema.Codec<Json> = Schema.Json;

export const toJson = flow(
  Schema.encodeUnknownOption(Schema.fromJsonString(Schema.Unknown)),
  Option.flatMap(Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json)))
);
