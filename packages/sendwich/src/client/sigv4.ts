import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

import { objectUrl, presign, requestOf } from "#protocol";
import type { S3Request } from "#protocol/types";

import {
  hook,
  invalidOption,
  isNonEmptyString,
  nonEmptyText,
  validOptions,
} from "./checks.js";
import { messageOf } from "./failure.js";
import type { S3SignedRequest } from "./types.js";

export interface S3Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly expiration?: string;
}

export interface SignWithCredentialsOptions {
  readonly endpoint: string;
  readonly region: string;
  readonly credentials: () => S3Credentials | Promise<S3Credentials>;
}

const urlOf = (endpoint: string) =>
  Predicate.isString(endpoint)
    ? Result.getSuccess(Result.try(() => new URL(endpoint)))
    : Option.none();

const checkOptions = ({
  credentials,
  endpoint,
  region,
}: SignWithCredentialsOptions) =>
  Result.all({
    credentials: hook(
      ["credentials"],
      "Pass a function that returns current S3 credentials, such as ones your backend issues for this bucket."
    )(credentials),
    endpoint: Option.match(urlOf(endpoint), {
      onNone: () =>
        invalidOption(
          ["endpoint"],
          "is not an absolute URL",
          'Pass the URL of the bucket, such as "https://photos.s3.us-east-1.amazonaws.com".'
        ),
      onSome: Result.succeed,
    }),
    region: nonEmptyText(
      ["region"],
      'Pass the region of the bucket, such as "us-east-1".'
    )(region),
  });

const credentialsOf = (answer: S3Credentials) => {
  if (!Predicate.isObject(answer)) {
    return Option.none();
  }

  const { accessKeyId, expiration, secretAccessKey, sessionToken } = answer;

  if (
    !isNonEmptyString(accessKeyId) ||
    !isNonEmptyString(secretAccessKey) ||
    !(sessionToken === undefined || isNonEmptyString(sessionToken))
  ) {
    return Option.none();
  }

  const keys = {
    accessKeyId,
    secretAccessKey,
    ...(sessionToken !== undefined && { sessionToken }),
  };

  if (expiration === undefined) {
    return Option.some({ ...keys, expires: Number.POSITIVE_INFINITY });
  }

  return Predicate.isString(expiration)
    ? Option.map(DateTime.make(expiration), (expires) => ({
        ...keys,
        expires: DateTime.toEpochMillis(expires),
      }))
    : Option.none();
};

class CredentialsFailure extends Data.TaggedError("CredentialsFailure")<{
  readonly cause?: unknown;
  readonly message: string;
}> {}

export const signWithCredentials = (
  options: SignWithCredentialsOptions
): ((request: S3Request) => Promise<S3SignedRequest>) => {
  const { endpoint, region } = validOptions(
    "signWithCredentials",
    checkOptions(options)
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
          try: () => Promise.resolve(options.credentials()),
        });

        const parsed = yield* Effect.fromOption(credentialsOf(answer)).pipe(
          Effect.mapError(
            () =>
              new CredentialsFailure({
                message:
                  "The credentials option of signWithCredentials returned an invalid value. Return { accessKeyId, secretAccessKey, sessionToken?, expiration? } with non-empty strings, and expiration as an ISO 8601 date when the credentials expire.",
              })
          )
        );

        if (parsed.expires <= (yield* Clock.currentTimeMillis)) {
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
              exit.value.expires - clock.currentTimeMillisUnsafe() - 300_000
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

  return (request) =>
    Effect.runPromise(
      sign(request).pipe(
        Effect.catchTag("CredentialsFailure", ({ cause, message }) =>
          Effect.die(new Error(message, { cause }))
        )
      )
    );
};
