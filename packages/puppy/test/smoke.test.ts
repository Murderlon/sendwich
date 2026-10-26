import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

it.effect("runs an Effect through the test runtime", () =>
  Effect.gen(function* smoke() {
    const value = yield* Effect.succeed(1);

    expect(value).toBe(1);
  })
);
