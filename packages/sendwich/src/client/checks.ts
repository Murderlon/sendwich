import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

import { acceptList, sizeBytes } from "#protocol";
import type { Issue, Json, Size } from "#protocol/types";

type Checked<A> = Result.Result<A, string>;

export const validOptions = <A>(call: string, checked: Checked<A>): A =>
  Result.getOrThrowWith(
    checked,
    (problem) => new TypeError(`sendwich ${call} ${problem}`)
  );

export const invalidOption = (option: string, problem: string, fix: string) =>
  Result.fail(`option ${option} ${problem}. ${fix}`);

export const invalidOptions = (message: string) =>
  Result.fail(`options are not valid: ${message}`);

const sharedRule =
  (option: string) =>
  ({ message }: Issue) =>
    `option ${option} is not valid: ${message}`;

export const optional = <A, B>(
  value: A | undefined,
  check: (given: A) => Checked<B>
): Checked<B | undefined> =>
  Predicate.isUndefined(value) ? Result.succeed(value) : check(value);

export const isNonEmptyString = (value: unknown): value is string =>
  Predicate.isString(value) && value !== "";

export const isStringRecord = (
  value: unknown
): value is Readonly<Record<string, string>> =>
  Predicate.isObject(value) && Object.values(value).every(Predicate.isString);

const isJsonLeaf = (
  value: unknown
): value is boolean | number | string | null =>
  value === null ||
  Predicate.isString(value) ||
  Predicate.isBoolean(value) ||
  (Predicate.isNumber(value) && Number.isFinite(value));

export const isJson = (value: unknown): value is Json => {
  const pending = [value];

  while (pending.length > 0) {
    const next = pending.pop();

    if (Arr.isArray(next) || Predicate.isObject(next)) {
      for (const child of Object.values(next)) {
        pending.push(child);
      }
    } else if (!isJsonLeaf(next)) {
      return false;
    }
  }

  return true;
};

export const jsonOf = (text: string): Option.Option<Json> =>
  Option.filter(
    Result.getSuccess(
      Result.try(() => {
        const parsed: unknown = JSON.parse(text);

        return parsed;
      })
    ),
    isJson
  );

export const count =
  (option: string, fix: string) =>
  (value: number): Checked<number> =>
    Predicate.isNumber(value) && Number.isSafeInteger(value) && value >= 1
      ? Result.succeed(value)
      : invalidOption(option, "is not a whole number of 1 or more", fix);

export const hook =
  (option: string, fix: string) =>
  <F>(value: F): Checked<F> =>
    Predicate.isFunction(value)
      ? Result.succeed(value)
      : invalidOption(option, "is not a function", fix);

export const nonEmptyText =
  (option: string, fix: string) =>
  (value: string): Checked<string> =>
    Predicate.isString(value) && value !== ""
      ? Result.succeed(value)
      : invalidOption(option, "is not a non-empty string", fix);

export const oneOf =
  <const A extends string>(
    option: string,
    choices: readonly A[],
    fix: string
  ) =>
  (value: string): Checked<A> => {
    const chosen = choices.find((choice) => choice === value);

    return chosen === undefined
      ? invalidOption(
          option,
          `is not ${choices
            .map((choice) => `"${choice}"`)
            .join(", ")
            .replace(/, (?<last>[^,]+)$/u, " or $<last>")}`,
          fix
        )
      : Result.succeed(chosen);
  };

export const accept = (option: string) => (value: readonly string[]) =>
  Result.mapError(acceptList(value), sharedRule(option));

export const size = (option: string) => (value: Size) =>
  Result.mapError(sizeBytes(value), sharedRule(option));

interface RestrictionOptions {
  readonly accept?: readonly string[] | undefined;
  readonly maxFiles?: number | undefined;
  readonly maxSize?: Size | undefined;
}

export const restrictionChecks = (options: RestrictionOptions) => ({
  accept: optional(options.accept, accept("accept")),
  maxFiles: optional(
    options.maxFiles,
    count("maxFiles", "Pass the most files one upload takes, such as 10.")
  ),
  maxSize: optional(options.maxSize, size("maxSize")),
});

export const timeoutCheck = (timeout: number | undefined) =>
  optional(
    timeout,
    count(
      "timeout",
      "Pass the milliseconds a request may go without progress before it fails, such as 30000."
    )
  );

export const credentialsCheck = (credentials: string | undefined) =>
  optional(
    credentials,
    oneOf(
      "credentials",
      ["include", "omit", "same-origin"],
      'Pass "include" to send cookies to an endpoint on another origin, or leave credentials out to send them only to the same origin.'
    )
  );
