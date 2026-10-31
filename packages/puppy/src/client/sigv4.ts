import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { S3Request } from "#protocol";
import { objectUrl, presign, requestOf } from "#protocol";

import { messageOf } from "./failure.js";
import { hook } from "./shared.js";
import type { S3SignedRequest } from "./types.js";

export interface S3Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly expiration: string;
}

export interface SignWithCredentialsOptions {
  readonly endpoint: string;
  readonly region: string;
  readonly credentials: () => S3Credentials | Promise<S3Credentials>;
}

const decodeOptions = Schema.decodeUnknownResult(
  Schema.Struct({
    credentials: hook,
    endpoint: Schema.URLFromString,
    region: Schema.NonEmptyString,
  })
);

const decodeCredentials = Schema.decodeUnknownEffect(
  Schema.Struct({
    accessKeyId: Schema.NonEmptyString,
    expiration: Schema.DateTimeUtcFromString,
    secretAccessKey: Schema.NonEmptyString,
    sessionToken: Schema.optionalKey(Schema.NonEmptyString),
  })
);

class CredentialsFailure extends Data.TaggedError("CredentialsFailure")<{
  readonly cause?: unknown;
  readonly message: string;
}> {}

export const signWithCredentials = (
  options: SignWithCredentialsOptions
): ((request: S3Request) => Promise<S3SignedRequest>) => {
  const { endpoint, region } = decodeOptions(options).pipe(
    Result.getOrThrowWith(
      (issue) =>
        new TypeError(
          `puppy signWithCredentials options are not valid: ${issue.message}`
        )
    )
  );

  const credentials = Effect.runSync(
    Effect.gen(function* cacheCredentials() {
      const clock = yield* Clock.Clock;

      const fetchCredentials = Effect.gen(function* fetchCredentials() {
        const answer = yield* Effect.tryPromise({
          catch: (cause) =>
            new CredentialsFailure({
              cause,
              message: `The credentials option of signWithCredentials threw: ${messageOf(cause)}. Fix the callback so it returns current S3 credentials.`,
            }),
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and credentials may return a value or a Promise
          try: () => Promise.resolve(options.credentials()),
        });

        const parsed = yield* decodeCredentials(answer).pipe(
          Effect.mapError(
            (cause) =>
              new CredentialsFailure({
                cause,
                message:
                  "The credentials option of signWithCredentials returned an invalid value. Return { accessKeyId, secretAccessKey, sessionToken?, expiration } with non-empty strings and an ISO 8601 expiration.",
              })
          )
        );

        if (
          DateTime.toEpochMillis(parsed.expiration) <=
          (yield* Clock.currentTimeMillis)
        ) {
          return yield* new CredentialsFailure({
            message:
              "The credentials option of signWithCredentials returned expired credentials. Fetch fresh credentials and return their future ISO 8601 expiration.",
          });
        }

        return parsed;
      });

      // oxlint-disable-next-line puppy-patterns/no-shared-pending-cache -- the cache lives as long as this signer, and every sign call runs it in its own root fiber that no file cancel interrupts
      return yield* Effect.cachedWithTTL(fetchCredentials, (exit) =>
        Exit.isSuccess(exit)
          ? Math.max(
              0,
              DateTime.toEpochMillis(exit.value.expiration) -
                clock.currentTimeMillisUnsafe() -
                300_000
            )
          : 0
      );
    })
  );

  const sign = Effect.fnUntraced(function* signRequest(request: S3Request) {
    const current = yield* credentials;

    const url = yield* presign(
      { ...current, region },
      {
        ...requestOf(request),
        expiresIn: 3600,
        url: objectUrl(endpoint, request.key),
      }
    );

    return { url: url.href };
  });

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the public signer returns Effect's Promise
  return (request) =>
    Effect.runPromise(
      sign(request).pipe(
        Effect.catchTag("CredentialsFailure", ({ cause, message }) =>
          Effect.die(new Error(message, { cause }))
        )
      )
    );
};
