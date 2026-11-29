import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import { signWithCredentials } from "sendwich/client";
import type { S3Credentials, S3Request } from "sendwich/client";
import { vi } from "vitest";

import { objectUrl, presign } from "../../src/protocol/sigv4.js";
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

it.each([
  [
    "https://s3.example.com/bucket/",
    "folder/café !'()*.txt",
    "https://s3.example.com/bucket/folder/caf%C3%A9%20%21%27%28%29%2A.txt",
  ],
  ["https://s3.example.com/bucket", "//a", "https://s3.example.com/bucket///a"],
  [
    "https://bucket.s3.amazonaws.com/base!prefix+x%2b/",
    "a+b",
    "https://bucket.s3.amazonaws.com/base%21prefix%2Bx%2B/a%2Bb",
  ],
])(
  "builds the SigV4 canonical object URL from %s and the key %s",
  (endpoint, key, expected) => {
    expect(objectUrl(new URL(endpoint), key).href).toBe(expected);
  }
);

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

it.live(
  "signs a PUT and an uploadPart for an hour with the session token at the public clock boundary, pinning their signatures",
  () =>
    Effect.gen(function* signOperations() {
      yield* fakeTime;
      vi.setSystemTime(1_369_353_600_000);
      const sign = signWithCredentials(options);
      const signed: URL[] = [];

      for (const request of [
        put,
        {
          key: put.key,
          operation: "uploadPart",
          partNumber: 7,
          uploadId: "upload+/=",
        } as const,
      ]) {
        signed.push(new URL((yield* run(sign, request)).url));
      }

      const query = {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Credential":
          "AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request",
        "X-Amz-Date": "20130524T000000Z",
        "X-Amz-Expires": "3600",
        "X-Amz-Security-Token": "token+/=",
        "X-Amz-SignedHeaders": "host",
      };

      expect(
        signed.map((url) => [
          `${url.origin}${url.pathname}`,
          Object.fromEntries(url.searchParams),
        ])
      ).toStrictEqual([
        [
          "https://s3.example.com/bucket/folder/caf%C3%A9.txt",
          {
            ...query,
            "X-Amz-Signature":
              "87063f7231586a7f9e299726216e6c6e2e3388e4a8febd33998726c716f0db0c",
          },
        ],
        [
          "https://s3.example.com/bucket/folder/caf%C3%A9.txt",
          {
            ...query,
            "X-Amz-Signature":
              "166b33724002ff19cef3dec005fffcc261cdd764a4a841cb6fdfcff5a07b4101",
            partNumber: "7",
            uploadId: "upload+/=",
          },
        ],
      ]);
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

it.live(
  "fetches credentials without an expiration once and signs with them however much time passes",
  () =>
    Effect.gen(function* staticCredentials() {
      yield* fakeTime;
      vi.setSystemTime(1_369_353_600_000);

      const fetchCredentials = vi.fn((): S3Credentials => ({
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      }));

      const sign = signWithCredentials({
        ...options,
        credentials: fetchCredentials,
      });

      const first = new URL((yield* run(sign, put)).url);

      vi.setSystemTime(1_369_353_600_000 + 400 * 24 * 3_600_000);

      const later = new URL((yield* run(sign, put)).url);

      expect([
        fetchCredentials.mock.calls.length,
        first.searchParams.get("X-Amz-Credential"),
        first.searchParams.has("X-Amz-Security-Token"),
        later.searchParams.get("X-Amz-Date"),
      ]).toStrictEqual([
        1,
        "AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request",
        false,
        "20140628T000000Z",
      ]);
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
        { ...credentials, sessionToken: "" },
        { accessKeyId: "key" },
      ]) {
        const sign = signWithCredentials({
          ...options,
          // @ts-expect-error -- credentials are untrusted at the JavaScript boundary and may omit the secret
          credentials: () => answer,
        });

        yield* run(() =>
          expect(sign(put)).rejects.toHaveProperty(
            "message",
            "The credentials option of signWithCredentials returned an invalid value. Return { accessKeyId, secretAccessKey, sessionToken?, expiration? } with non-empty strings, and expiration as an ISO 8601 date when the credentials expire."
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

it.each([
  [
    { ...options, endpoint: "relative/bucket" },
    'sendwich signWithCredentials options are not valid: endpoint is not an absolute URL. Pass the URL of the bucket, such as "https://photos.s3.us-east-1.amazonaws.com".\n  at ["endpoint"]',
  ],
  [
    { ...options, endpoint: 42 },
    'sendwich signWithCredentials options are not valid: endpoint is not an absolute URL. Pass the URL of the bucket, such as "https://photos.s3.us-east-1.amazonaws.com".\n  at ["endpoint"]',
  ],
  [
    { ...options, region: "" },
    'sendwich signWithCredentials options are not valid: region is not a non-empty string. Pass the region of the bucket, such as "us-east-1".\n  at ["region"]',
  ],
  [
    { endpoint: options.endpoint, region: options.region },
    'sendwich signWithCredentials options are not valid: credentials is not a function. Pass a function that returns current S3 credentials, such as ones your backend issues for this bucket.\n  at ["credentials"]',
  ],
])("rejects malformed options at construction: %j", (malformed, message) => {
  // @ts-expect-error -- JavaScript callers may omit the credentials callback or pass a value of another type
  expect(() => signWithCredentials(malformed)).toThrow(new TypeError(message));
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
