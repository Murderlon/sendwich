import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";

import { objectUrl, presign } from "../../src/client/sigv4.js";

it.effect(
  "matches AWS's documented query authentication example at https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sigv4-query-string-auth.html",
  () =>
    Effect.gen(function* awsExample() {
      yield* TestClock.setTime(1_369_353_600_000);

      const url = yield* presign(
        {
          accessKeyId: "AKIAIOSFODNN7EXAMPLE",
          region: "us-east-1",
          secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
          service: "s3",
        },
        {
          expiresIn: 86_400,
          method: "GET",
          url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
        }
      );

      expect(url.href).toBe(
        "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
      );
    })
);

it("builds an object URL with escaped segments and leading key slashes removed", () => {
  expect(
    objectUrl(
      new URL("https://s3.example.com/bucket/"),
      "/folder/café !'()*.txt"
    ).href
  ).toBe(
    "https://s3.example.com/bucket/folder/caf%C3%A9%20%21%27%28%29%2A.txt"
  );
});
