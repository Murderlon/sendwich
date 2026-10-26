import { expect, it } from "vitest";

import { isJson } from "#protocol";

class Point {
  readonly x = 1;
}

interface Loop {
  self?: Loop;
}

interface Nest {
  readonly value?: Nest;
}

const cycle: Loop = {};

cycle.self = cycle;

const shared = { tag: "a" };

const sparse: number[] = [];

sparse[2] = 1;

const hiddenNaN = Object.assign([Number.NaN], {
  [Symbol.iterator]: () => [1][Symbol.iterator](),
});

const hiddenCycle: object[] = [];

hiddenCycle.push(hiddenCycle);

Object.assign(hiddenCycle, {
  [Symbol.iterator]: () => [][Symbol.iterator](),
});

const deep = (levels: number): Nest => {
  let value: Nest = {};

  for (let level = 1; level < levels; level += 1) {
    value = { value };
  }

  return value;
};

it.each([
  ["null", null],
  ["a boolean", false],
  ["a negative fraction", -1.5],
  ["an empty string", ""],
  ["nested arrays and objects", { list: [1, "two", null, { three: true }] }],
  [
    "an object without a prototype",
    Object.assign(Object.create(null), { a: 1 }),
  ],
  ["a value shared twice without a cycle", { first: shared, second: shared }],
  ["64 levels", deep(64)],
])("accepts %s as JSON", (_, value) => {
  expect(isJson(value)).toBe(true);
});

it.each([
  ["undefined", undefined],
  ["NaN", Number.NaN],
  ["Infinity", Number.POSITIVE_INFINITY],
  ["a bigint", 1n],
  ["a symbol", Symbol("s")],
  ["a function", () => 1],
  // @effect-diagnostics-next-line globalDate:off -- isJson must reject the Date a hook author returns by mistake.
  ["a Date", new Date(0)],
  ["a Map", new Map()],
  ["a class instance", new Point()],
  ["a sparse array", sparse],
  ["an array holding undefined", [undefined]],
  ["a cycle", cycle],
  [
    "a getter",
    Object.defineProperty({}, "x", { enumerable: true, get: () => 1 }),
  ],
  ["a symbol key", { [Symbol("k")]: 1 }],
  ["an array whose iterator hides NaN", hiddenNaN],
  ["an array whose iterator hides a cycle", hiddenCycle],
  [
    "an array built with a class prototype",
    Reflect.construct(Array, [1, 2], Point),
  ],
  ["an array with a named key", Object.assign([1], { extra: 2 })],
  ["a __proto__ own key", JSON.parse('{"__proto__":{"admin":true}}')],
  ["65 levels", deep(65)],
])("rejects %s", (_, value) => {
  expect(isJson(value)).toBe(false);
});

it("rejects an array getter and never runs a custom iterator", () => {
  const iterated: string[] = [];

  const getter = Object.defineProperty([], 0, {
    enumerable: true,
    get: () => 1,
  });

  const withIterator = Object.assign([Number.NaN], {
    [Symbol.iterator]: () => {
      iterated.push("iterator");

      return [1][Symbol.iterator]();
    },
  });

  expect([isJson(getter), isJson(withIterator), iterated]).toEqual([
    false,
    false,
    [],
  ]);
});

it("rejects an object getter without running it", () => {
  const ran: string[] = [];

  const claims = Object.defineProperty({}, "userId", {
    enumerable: true,
    get: () => {
      ran.push("getter");

      throw new Error("getter ran");
    },
  });

  expect([isJson(claims), ran]).toEqual([false, []]);
});

it("rejects data on a custom prototype whose toJSON rewrites it", () => {
  const prototype = { toJSON: () => ({ userId: "other" }) };

  const rewriting = { userId: "u5" };

  Object.setPrototypeOf(prototype, null);
  Object.setPrototypeOf(rewriting, prototype);

  expect(isJson(rewriting)).toBe(false);
});
