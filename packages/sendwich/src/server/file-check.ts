import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { restrictionsOf } from "#protocol";
import type { FileClaim, Size } from "#protocol/types";

import { acceptSchema, sizeSchema } from "./schemas.js";

export interface FileRules {
  readonly accept?: readonly string[];
  readonly maxSize?: Size;
}

export type FileRefusal =
  | { readonly reason: "type"; readonly accept: readonly string[] }
  | { readonly reason: "size"; readonly maxSize: number };

const decodeRules = Schema.decodeUnknownResult(
  Schema.Struct({
    accept: Schema.optionalKey(acceptSchema),
    maxSize: Schema.optionalKey(sizeSchema),
  })
);

export const fileCheck = (
  rules: FileRules
): ((file: FileClaim) => FileRefusal | null) => {
  const restrictions = restrictionsOf(
    decodeRules(rules).pipe(
      Result.getOrThrowWith(
        (issue) =>
          new TypeError(
            `sendwich fileCheck rules are not valid: ${issue.message}`
          )
      )
    )
  );

  return (file) =>
    Result.match(restrictions.check(file), {
      onFailure: (rejection): FileRefusal =>
        rejection.reason === "type"
          ? { accept: restrictions.accept, reason: "type" }
          : rejection,
      onSuccess: () => null,
    });
};
