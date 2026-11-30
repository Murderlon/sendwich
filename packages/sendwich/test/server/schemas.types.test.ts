import { describe, expectTypeOf, it } from "vitest";

import type {
  CompleteRequest,
  OpenRequest,
  SignRequest,
  StartRequest,
} from "../../src/protocol/types.js";
import type {
  completeRequest,
  openRequest,
  signRequest,
  startRequest,
} from "../../src/server/schemas.js";

describe("the request schemas of s3Handler", () => {
  it("decode to the wire types s3Upload sends", () => {
    expectTypeOf<typeof startRequest.Type>().toEqualTypeOf<StartRequest>();
    expectTypeOf<typeof signRequest.Type>().toEqualTypeOf<SignRequest>();
    expectTypeOf<typeof openRequest.Type>().toEqualTypeOf<OpenRequest>();
    expectTypeOf<
      typeof completeRequest.Type
    >().toEqualTypeOf<CompleteRequest>();
  });
});
