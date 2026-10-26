import { Effect } from "effect";
import { describe, it } from "@effect/vitest";
import { adversarialSchedules, makeReceiptHarness } from "./receipt-model.js";

describe("receipt schedules", () => {
  for (const schedule of adversarialSchedules) {
    it.effect(schedule.name, () =>
      Effect.flatMap(makeReceiptHarness(), (harness) => harness.run(schedule)),
    );
  }
});
