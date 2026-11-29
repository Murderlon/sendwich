import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

import { acceptList, sizeBytes } from "#protocol";
import type { Issue, Json, Size } from "#protocol/types";

type Path = readonly (string | number)[];

type Checked<A> = Result.Result<A, Issue>;

const pathText = (path: Path) =>
  path.map((segment) => `[${JSON.stringify(segment)}]`).join("");

export const validOptions = <A>(call: string, checked: Checked<A>): A =>
  Result.getOrThrowWith(
    checked,
    ({ message, path }) =>
      new TypeError(
        `sendwich ${call} options are not valid: ${message}${path.length === 0 ? "" : `\n  at ${pathText(path)}`}`
      )
  );

export const invalidOption = (path: Path, problem: string, fix: string) =>
  Result.fail<Issue>({ message: `${path.join(".")} ${problem}. ${fix}`, path });

const within =
  (path: Path) =>
  ({ message, path: inner }: Issue): Issue => ({
    message,
    path: [...path, ...inner],
  });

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
  (path: Path, fix: string) =>
  (value: number): Checked<number> =>
    Predicate.isNumber(value) && Number.isSafeInteger(value) && value >= 1
      ? Result.succeed(value)
      : invalidOption(path, "is not a whole number of 1 or more", fix);

export const hook =
  (path: Path, fix: string) =>
  <F>(value: F): Checked<F> =>
    Predicate.isFunction(value)
      ? Result.succeed(value)
      : invalidOption(path, "is not a function", fix);

export const nonEmptyText =
  (path: Path, fix: string) =>
  (value: string): Checked<string> =>
    Predicate.isString(value) && value !== ""
      ? Result.succeed(value)
      : invalidOption(path, "is not a non-empty string", fix);

const listed = (choices: readonly string[]) => {
  const quoted = choices.map((choice) => JSON.stringify(choice));

  return `${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1) ?? ""}`;
};

export const oneOf =
  <const A extends string>(path: Path, choices: readonly A[], fix: string) =>
  (value: string): Checked<A> => {
    const chosen = choices.find((choice) => Object.is(choice, value));

    return chosen === undefined
      ? invalidOption(path, `is not ${listed(choices)}`, fix)
      : Result.succeed(chosen);
  };

export const accept =
  (path: Path) =>
  (value: readonly string[]): Checked<readonly string[]> =>
    Arr.isArray(value) && [...value].every(Predicate.isString)
      ? Result.mapError(acceptList(value), within(path))
      : invalidOption(
          path,
          "is not a list of strings",
          'Pass MIME types, type/* wildcards and file extensions, such as ["image/*", ".pdf"].'
        );

export const size =
  (path: Path) =>
  (value: Size): Checked<number> =>
    Predicate.isNumber(value) || Predicate.isString(value)
      ? Result.mapError(sizeBytes(value), within(path))
      : invalidOption(
          path,
          "is not a number or a string",
          'Pass a byte count such as 4000000, or a size such as "4MB".'
        );

interface RestrictionOptions {
  readonly accept?: readonly string[] | undefined;
  readonly maxFiles?: number | undefined;
  readonly maxSize?: Size | undefined;
}

export const restrictionChecks = (options: RestrictionOptions) => ({
  accept: optional(options.accept, accept(["accept"])),
  maxFiles: optional(
    options.maxFiles,
    count(["maxFiles"], "Pass the most files one upload takes, such as 10.")
  ),
  maxSize: optional(options.maxSize, size(["maxSize"])),
});

export const timeoutCheck = (timeout: number | undefined) =>
  optional(
    timeout,
    count(
      ["timeout"],
      "Pass the milliseconds a request may go without progress before it fails, such as 30000."
    )
  );

export const credentialsCheck = (credentials: string | undefined) =>
  optional(
    credentials,
    oneOf(
      ["credentials"],
      ["include", "omit", "same-origin"],
      'Pass "include" to send cookies to an endpoint on another origin, or leave credentials out to send them only to the same origin.'
    )
  );

export const headersCheck = <H>(headers: H): Checked<H> => {
  if (headers === undefined || Predicate.isFunction(headers)) {
    return Result.succeed(headers);
  }

  if (!Predicate.isObject(headers)) {
    return invalidOption(
      ["headers"],
      "is not an object or a function",
      "Pass an object of header names to string values, or a function that returns one."
    );
  }

  const name = Object.keys(headers).find(
    (key) => !Predicate.isString(headers[key])
  );

  return name === undefined
    ? Result.succeed(headers)
    : invalidOption(
        ["headers", name],
        "is not a string",
        "Pass each header value as a string."
      );
};
