import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import { signWithCredentials } from "puppy/client";
import type { S3Credentials, S3Request } from "puppy/client";
import { vi } from "vitest";

import { objectUrl, presign } from "../../src/client/sigv4.js";
import { fakeTime, gate, run } from "./fixtures.js";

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

const credentials: S3Credentials = {
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  expiration: "2013-05-24T01:00:00.000Z",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  sessionToken: "token+/=",
};

const options = {
  credentials: () => credentials,
  endpoint: "https://s3.example.com/bucket",
  region: "us-east-1",
};

const put: S3Request = {
  contentType: "text/plain",
  key: "folder/café.txt",
  operation: "putObject",
};

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and these thunks hand public signer and assertion Promises to Effect
it.live(
  "signs every S3 operation with literal URLs at the public clock boundary",
  () =>
    Effect.gen(function* signOperations() {
      yield* fakeTime;
      vi.setSystemTime(1_369_353_600_000);
      const sign = signWithCredentials(options);

      expect(yield* run(sign, put)).toStrictEqual({
        url: "https://s3.example.com/bucket/folder/caf%C3%A9.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=3600&X-Amz-Security-Token=token%2B%2F%3D&X-Amz-SignedHeaders=host&X-Amz-Signature=87063f7231586a7f9e299726216e6c6e2e3388e4a8febd33998726c716f0db0c",
      });
      expect(
        yield* run(sign, { ...put, operation: "createMultipartUpload" })
      ).toStrictEqual({
        url: "https://s3.example.com/bucket/folder/caf%C3%A9.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=3600&X-Amz-Security-Token=token%2B%2F%3D&X-Amz-SignedHeaders=host&uploads=&X-Amz-Signature=8c9c5fca4ad2484ff846b4742298ad63739f103c5005382513a123d4e9231ca0",
      });
      expect(
        yield* run(sign, {
          key: put.key,
          operation: "uploadPart",
          partNumber: 7,
          uploadId: "upload+/=",
        })
      ).toStrictEqual({
        url: "https://s3.example.com/bucket/folder/caf%C3%A9.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=3600&X-Amz-Security-Token=token%2B%2F%3D&X-Amz-SignedHeaders=host&partNumber=7&uploadId=upload%2B%2F%3D&X-Amz-Signature=166b33724002ff19cef3dec005fffcc261cdd764a4a841cb6fdfcff5a07b4101",
      });
      expect(
        yield* run(sign, {
          key: put.key,
          operation: "completeMultipartUpload",
          uploadId: "upload+/=",
        })
      ).toStrictEqual({
        url: "https://s3.example.com/bucket/folder/caf%C3%A9.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=3600&X-Amz-Security-Token=token%2B%2F%3D&X-Amz-SignedHeaders=host&uploadId=upload%2B%2F%3D&X-Amz-Signature=6ae1eccf7ac187ea85520326d016cad734ff9e5cbafaa7d7c603418f55f06b89",
      });
      expect(
        yield* run(sign, {
          key: put.key,
          operation: "abortMultipartUpload",
          uploadId: "upload+/=",
        })
      ).toStrictEqual({
        url: "https://s3.example.com/bucket/folder/caf%C3%A9.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=3600&X-Amz-Security-Token=token%2B%2F%3D&X-Amz-SignedHeaders=host&uploadId=upload%2B%2F%3D&X-Amz-Signature=5c8f6fbba71237d33b255364c7c832f3adbeea0768ee2b33eb4660bfdcea116b",
      });
    })
);

it.live(
  "shares concurrent first calls and cached credentials across many requests",
  () =>
    Effect.gen(function* shareCredentials() {
      yield* fakeTime;
      vi.setSystemTime(1_369_353_600_000);
      const pending = gate<S3Credentials>();
      const fetchCredentials = vi.fn(() => pending.promise);

      const sign = signWithCredentials({
        ...options,
        credentials: fetchCredentials,
      });

      const first = Promise.all(Array.from({ length: 10 }, () => sign(put)));

      expect(fetchCredentials).toHaveBeenCalledTimes(1);
      pending.open(credentials);
      yield* run(() => first);

      for (let index = 0; index < 10; index += 1) {
        yield* run(sign, { ...put, key: String(index) });
      }

      expect(fetchCredentials).toHaveBeenCalledTimes(1);
    })
);

it.live(
  "refreshes exactly five minutes before expiration and keeps signer caches separate",
  () =>
    Effect.gen(function* refreshCredentials() {
      yield* fakeTime;
      vi.setSystemTime(1_369_353_600_000);
      const fetchCredentials = vi.fn(() => credentials);

      const sign = signWithCredentials({
        ...options,
        credentials: fetchCredentials,
      });

      yield* run(sign, put);
      vi.setSystemTime(1_369_356_899_999);
      yield* run(sign, put);
      expect(fetchCredentials).toHaveBeenCalledTimes(1);
      vi.setSystemTime(1_369_356_900_000);
      yield* run(sign, put);
      expect(fetchCredentials).toHaveBeenCalledTimes(2);
      yield* run(
        signWithCredentials({ ...options, credentials: fetchCredentials }),
        put
      );
      expect(fetchCredentials).toHaveBeenCalledTimes(3);
    })
);

it.live("does not cache a failed credentials fetch", () =>
  Effect.gen(function* retryCredentials() {
    yield* fakeTime;
    vi.setSystemTime(1_369_353_600_000);

    const source = new Error("offline");

    const fetchCredentials = vi
      .fn(() => Promise.resolve(credentials))
      .mockRejectedValueOnce(source);

    const sign = signWithCredentials({
      ...options,
      credentials: fetchCredentials,
    });

    const rejected = sign(put);

    yield* run(() =>
      expect(rejected).rejects.toHaveProperty(
        "message",
        "The credentials option of signWithCredentials threw: offline. Fix the callback so it returns current S3 credentials."
      )
    );
    yield* run(() => expect(rejected).rejects.toHaveProperty("cause", source));
    yield* run(sign, put);
    expect(fetchCredentials).toHaveBeenCalledTimes(2);
  })
);

it.live(
  "rejects malformed and expired credentials with actionable messages",
  () =>
    Effect.gen(function* invalidCredentials() {
      yield* fakeTime;
      vi.setSystemTime(1_369_353_600_000);

      for (const answer of [
        { ...credentials, accessKeyId: "" },
        { ...credentials, expiration: "not a date" },
        { ...credentials, expiration: "2013" },
        { accessKeyId: "key", secretAccessKey: "secret" },
      ]) {
        const sign = signWithCredentials({
          ...options,
          // @ts-expect-error -- credentials are untrusted at the JavaScript boundary and may omit expiration
          credentials: () => answer,
        });

        yield* run(() =>
          expect(sign(put)).rejects.toHaveProperty(
            "message",
            "The credentials option of signWithCredentials returned an invalid value. Return { accessKeyId, secretAccessKey, sessionToken?, expiration } with non-empty strings and an ISO 8601 expiration."
          )
        );
      }

      const expired = signWithCredentials({
        ...options,
        credentials: () => ({
          ...credentials,
          expiration: "2013-05-24T00:00:00Z",
        }),
      });

      yield* run(() =>
        expect(expired(put)).rejects.toHaveProperty(
          "message",
          "The credentials option of signWithCredentials returned expired credentials. Fetch fresh credentials and return their future ISO 8601 expiration."
        )
      );
    })
);

it("rejects malformed options at construction naming the bad option", () => {
  expect(() =>
    signWithCredentials({ ...options, endpoint: "relative/bucket" })
  ).toThrow(
    new TypeError(
      'puppy signWithCredentials options are not valid: Expected a valid URL string\n  at ["endpoint"]'
    )
  );
  expect(() => signWithCredentials({ ...options, region: "" })).toThrow(
    new TypeError(
      'puppy signWithCredentials options are not valid: Expected a value with a length of at least 1\n  at ["region"]'
    )
  );
  expect(() =>
    // @ts-expect-error -- JavaScript callers may omit the credentials callback
    signWithCredentials({ endpoint: options.endpoint, region: options.region })
  ).toThrow(
    new TypeError(
      'puppy signWithCredentials options are not valid: Missing key\n  at ["credentials"]'
    )
  );
});

it.live.prop(
  "matches a credentials cache model over generated time advances and failed fetches",
  {
    commands: Schema.Array(
      Schema.Struct({
        advance: Schema.Int.check(
          Schema.isGreaterThanOrEqualTo(0),
          Schema.isLessThanOrEqualTo(3_600_000)
        ),
        fail: Schema.Boolean,
      })
    ).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
  },
  ({ commands }) =>
    Effect.gen(function* cacheModel() {
      yield* fakeTime;

      let now = 1_369_353_600_000;
      let expiresAt = 0;
      let expectedCalls = 0;
      let fail = false;

      const fetchCredentials = vi.fn(() => {
        if (fail) {
          throw new Error("offline");
        }

        return {
          ...credentials,
          expiration: DateTime.formatIso(DateTime.makeUnsafe(now + 3_600_000)),
        };
      });

      const sign = signWithCredentials({
        ...options,
        credentials: fetchCredentials,
      });

      for (const { advance, fail: shouldFail } of commands) {
        now += advance;
        fail = shouldFail;
        vi.setSystemTime(now);

        const fetches = now >= expiresAt;

        if (fetches) {
          expectedCalls += 1;
        }

        if (fetches && fail) {
          yield* run(() =>
            expect(sign(put)).rejects.toHaveProperty(
              "message",
              "The credentials option of signWithCredentials threw: offline. Fix the callback so it returns current S3 credentials."
            )
          );
        } else {
          yield* run(sign, put);

          if (fetches) {
            expiresAt = now + 3_300_000;
          }
        }

        expect(fetchCredentials).toHaveBeenCalledTimes(expectedCalls);
      }
    })
);
// oxlint-enable typescript/promise-function-async
