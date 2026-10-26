import type { StandardSchemaV1 as Spec } from "@standard-schema/spec";
import * as Schema from "effect/Schema";
import { describe, expectTypeOf, it } from "vitest";

import type {
  StandardSchemaV1,
  StandardSchemaV1FailureResult,
  StandardSchemaV1Issue,
  StandardSchemaV1Options,
  StandardSchemaV1PathSegment,
  StandardSchemaV1Props,
  StandardSchemaV1Result,
  StandardSchemaV1SuccessResult,
  StandardSchemaV1Types,
} from "../../src/server/standard-schema.js";

interface Input {
  readonly ticketId: string;
}

interface Output {
  readonly ticketId: number;
}

describe("the copied Standard Schema V1 types", () => {
  it("equal the @standard-schema/spec types one by one", () => {
    expectTypeOf<StandardSchemaV1<Input, Output>>().toEqualTypeOf<
      Spec<Input, Output>
    >();
    expectTypeOf<StandardSchemaV1Props<Input, Output>>().toEqualTypeOf<
      Spec.Props<Input, Output>
    >();
    expectTypeOf<StandardSchemaV1Types<Input, Output>>().toEqualTypeOf<
      Spec.Types<Input, Output>
    >();
    expectTypeOf<StandardSchemaV1Options>().toEqualTypeOf<Spec.Options>();
    expectTypeOf<StandardSchemaV1Result<Output>>().toEqualTypeOf<
      Spec.Result<Output>
    >();
    expectTypeOf<StandardSchemaV1SuccessResult<Output>>().toEqualTypeOf<
      Spec.SuccessResult<Output>
    >();
    expectTypeOf<StandardSchemaV1FailureResult>().toEqualTypeOf<Spec.FailureResult>();
    expectTypeOf<StandardSchemaV1Issue>().toEqualTypeOf<Spec.Issue>();
    expectTypeOf<StandardSchemaV1PathSegment>().toEqualTypeOf<Spec.PathSegment>();
  });

  it("accept an Effect Schema converted with toStandardSchemaV1", () => {
    const ticket = Schema.toStandardSchemaV1(
      Schema.Struct({ ticketId: Schema.String })
    );

    expectTypeOf(ticket).toExtend<StandardSchemaV1<Input, Input>>();
  });
});
