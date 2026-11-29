import * as Option from "effect/Option";
import * as Result from "effect/Result";

import type { Issue } from "./types.js";

const refused = (message: string): Result.Result<never, Issue> =>
  Result.fail({ message, path: [] });

export const wellFormed =
  (field: string) =>
  (text: string): Result.Result<string, Issue> =>
    /\p{Surrogate}/u.test(text)
      ? refused(
          `${field} ${JSON.stringify(text.slice(0, 80))} holds a lone UTF-16 surrogate, which no URL can carry. Send the ${field} as well-formed Unicode text.`
        )
      : Result.succeed(text);

const wellFormedKey = wellFormed("key");

export const objectKey = (key: string): Result.Result<string, Issue> => {
  if (key === "") {
    return refused(
      'key is empty. Use a non-empty object key, such as "photos/cat.jpg".'
    );
  }

  return Result.flatMap(wellFormedKey(key), () =>
    key.split("/").every((segment) => segment !== "." && segment !== "..")
      ? Result.succeed(key)
      : refused(
          `key ${JSON.stringify(key.slice(0, 80))} has a "." or ".." segment, which a URL resolves away. Use a key without "." or ".." segments, such as "photos/cat.jpg".`
        )
  );
};

const maxPathLength = 1024;

const wellFormedPath = wellFormed("relativePath");

const codePointsOver = (text: string, limit: number) => {
  let count = 0;

  for (const _ of text) {
    count += 1;

    if (count > limit) {
      return true;
    }
  }

  return false;
};

export const pathInFolder = (path: string): Result.Result<string, Issue> =>
  Result.flatMap(wellFormedPath(path), () => {
    if (codePointsOver(path, maxPathLength)) {
      return refused(
        `relativePath is longer than ${maxPathLength} characters, counting each Unicode code point once. Add the file with a relativePath of at most ${maxPathLength} characters, such as "trip/day-1/photo.jpg".`
      );
    }

    return path
      .split("/")
      .every((segment) => segment !== "" && segment !== "." && segment !== "..")
      ? Result.succeed(path)
      : refused(
          `relativePath ${JSON.stringify(path.slice(0, 80))} is not a path inside the dropped folder. Add the file with a relativePath of at most ${maxPathLength} characters such as "trip/day-1/photo.jpg", without a leading "/" and without empty, "." or ".." segments.`
        );
  });

interface Labeled {
  readonly name: string;
  readonly relativePath: string | null;
}

export const labelOf = ({ name, relativePath }: Labeled) =>
  relativePath ?? name;

export const keyClash = (
  named: readonly (readonly [file: Labeled, key: string])[],
  namer: string
): Option.Option<string> => {
  const firstByKey = new Map<string, Labeled>();

  for (const [file, key] of named) {
    const first = firstByKey.get(key);

    if (first !== undefined) {
      return Option.some(
        `${labelOf(first)} and ${labelOf(file)} would both upload to the key "${key}", so one would overwrite the other. Return a key from ${namer} that includes the file's relativePath or a random id, so each file in a batch gets its own key.`
      );
    }

    firstByKey.set(key, file);
  }

  return Option.none();
};
