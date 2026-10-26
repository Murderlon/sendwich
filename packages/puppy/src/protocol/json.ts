import * as Predicate from "effect/Predicate";

export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

type JsonObject = Exclude<
  Json,
  null | boolean | number | string | readonly Json[]
>;

export type JsonSafe<T> = T extends string | number | boolean | null
  ? T
  : T extends (...args: never[]) => void
    ? never
    : T extends
          | Date
          | Map<unknown, unknown>
          | Set<unknown>
          | PromiseLike<unknown>
      ? never
      : T extends readonly unknown[]
        ? { [K in keyof T]: JsonSafe<T[K]> }
        : T extends object
          ? { [K in keyof T]: JsonSafe<T[K]> }
          : never;

export type ParseResult<A> =
  | { readonly ok: true; readonly value: A }
  | {
      readonly ok: false;
      readonly message: string;
      readonly field: string | null;
    };

export type Decoder<A> = (value: Json | undefined, field: string | null) => A;

export type Read = <A>(key: string, decoder: Decoder<A>) => A;

class DecodeError extends Error {
  override readonly name = "DecodeError";

  readonly field: string | null;

  constructor(field: string | null, expected: string) {
    super(
      field === null ? `Expected ${expected}` : `${field} must be ${expected}`
    );
    this.field = field;
  }
}

const maxJsonDepth = 64;

export const fail = (field: string | null, expected: string): never => {
  throw new DecodeError(field, expected);
};

export const text: Decoder<string> = (value, field) =>
  Predicate.isString(value) ? value : fail(field, "a string");

export const flag: Decoder<boolean> = (value, field) =>
  Predicate.isBoolean(value) ? value : fail(field, "true or false");

export const count: Decoder<number> = (value, field) =>
  Predicate.isNumber(value) && Number.isSafeInteger(value) && value >= 0
    ? value
    : fail(field, "a non-negative whole number");

export const anyJson: Decoder<Json> = (value, field) =>
  value === undefined ? fail(field, "present") : value;

export const optional =
  <A>(decoder: Decoder<A>): Decoder<A | undefined> =>
  (value, field) =>
    value === undefined ? undefined : decoder(value, field);

export const literal =
  <const V extends readonly (string | number)[]>(
    ...values: V
  ): Decoder<V[number]> =>
  (value, field) =>
    values.find((candidate) => candidate === value) ??
    fail(
      field,
      values.map((candidate) => JSON.stringify(candidate)).join(" or ")
    );

export const nullable =
  <A>(decoder: Decoder<A>): Decoder<A | null> =>
  (value, field) =>
    value === null ? null : decoder(value, field);

const isJsonArray = (value: Json | undefined): value is readonly Json[] =>
  Array.isArray(value);

export const list =
  <A>(decoder: Decoder<A>, minLength = 0): Decoder<readonly A[]> =>
  (value, field) =>
    isJsonArray(value) && value.length >= minLength
      ? value.map((item, index) => decoder(item, `${field ?? ""}[${index}]`))
      : fail(
          field,
          minLength > 0 ? `an array of at least ${minLength}` : "an array"
        );

const jsonObject = (
  value: Json | undefined,
  field: string | null
): JsonObject =>
  Predicate.isObject(value) && !isJsonArray(value)
    ? value
    : fail(field, "an object");

const child = (field: string | null, key: string): string =>
  field === null ? key : `${field}.${key}`;

export const fields =
  <A>(build: (read: Read) => A): Decoder<A> =>
  (value, field) => {
    const object = jsonObject(value, field);

    const read: Read = (key, decoder) =>
      decoder(
        Object.hasOwn(object, key) ? object[key] : undefined,
        child(field, key)
      );

    return build(read);
  };

export const dictionary =
  <A>(decoder: Decoder<A>): Decoder<Readonly<Record<string, A>>> =>
  (value, field) =>
    Object.fromEntries(
      Object.entries(jsonObject(value, field)).map(([key, item]) => [
        key,
        decoder(item, child(field, key)),
      ])
    );

export const hasKey = <K extends string, V>(
  record: Readonly<Record<K, V>>,
  key: string
): key is K => Object.hasOwn(record, key);

const isPlainJson = (
  value: unknown,
  ancestors: readonly object[]
): value is Json => {
  if (
    value === null ||
    Predicate.isBoolean(value) ||
    Predicate.isString(value)
  ) {
    return true;
  }

  if (Predicate.isNumber(value)) {
    return Number.isFinite(value);
  }

  if (
    !Predicate.isObjectOrArray(value) ||
    ancestors.length >= maxJsonDepth ||
    ancestors.includes(value)
  ) {
    return false;
  }

  const path = [...ancestors, value];

  if (Array.isArray(value)) {
    return [...value].every((item) => isPlainJson(item, path));
  }

  const prototype: unknown = Object.getPrototypeOf(value);

  if (
    (prototype !== Object.prototype && prototype !== null) ||
    Object.getOwnPropertySymbols(value).length > 0
  ) {
    return false;
  }

  return Object.keys(value).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    return (
      key !== "__proto__" &&
      descriptor !== undefined &&
      Object.hasOwn(descriptor, "value") &&
      isPlainJson(descriptor.value, path)
    );
  });
};

export const isJson = (value: unknown): value is Json => isPlainJson(value, []);

export const decodeJson = <A>(
  decoder: Decoder<A>,
  body: string
): ParseResult<A> => {
  let value: unknown;

  try {
    value = JSON.parse(body);
  } catch {
    return { field: null, message: "The body is not valid JSON", ok: false };
  }

  if (!isJson(value)) {
    return {
      field: null,
      message: `The body nests deeper than ${maxJsonDepth} levels or uses the reserved key "__proto__"`,
      ok: false,
    };
  }

  try {
    return { ok: true, value: decoder(value, null) };
  } catch (error) {
    if (error instanceof DecodeError) {
      return { field: error.field, message: error.message, ok: false };
    }

    throw error;
  }
};
