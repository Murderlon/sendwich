import * as Option from "effect/Option";
import { expect, it } from "vitest";

import { toJson } from "#protocol";

class Point {
  readonly x = 1;
}

interface Loop {
  self?: Loop;
}

const cycle: Loop = {};

cycle.self = cycle;

it.each([
  ["null", null, null],
  ["a boolean", false, false],
  ["a negative fraction", -1.5, -1.5],
  ["an empty string", "", ""],
  [
    "nested arrays and objects",
    { list: [1, "two", null, { three: true }] },
    { list: [1, "two", null, { three: true }] },
  ],
  ["NaN, as null", Number.NaN, null],
  ["a class instance, as its own fields", new Point(), { x: 1 }],
  ["a Map, as an empty object", new Map([["a", 1]]), {}],
  ["undefined inside an array, as null", [undefined], [null]],
  ["an undefined field, by dropping it", { a: 1, b: undefined }, { a: 1 }],
  [
    "a toJSON method, as what it returns",
    { toJSON: () => ({ userId: "other" }) },
    { userId: "other" },
  ],
])("serializes %s", (_, value, expected) => {
  expect(toJson(value)).toStrictEqual(Option.some(expected));
});

it.each([
  ["undefined", undefined],
  ["a function", () => 1],
  ["a symbol", Symbol("s")],
  ["a bigint", 1n],
  ["a cycle", cycle],
  [
    "a throwing getter",
    Object.defineProperty({}, "userId", {
      enumerable: true,
      get: () => {
        throw new Error("getter ran");
      },
    }),
  ],
])("refuses %s", (_, value) => {
  expect(toJson(value)).toStrictEqual(Option.none());
});

it("returns a copy that later changes to the original cannot reach", () => {
  const claims = { roles: ["viewer"] };
  const copy = toJson(claims);

  claims.roles.push("admin");

  expect(copy).toStrictEqual(Option.some({ roles: ["viewer"] }));
});
