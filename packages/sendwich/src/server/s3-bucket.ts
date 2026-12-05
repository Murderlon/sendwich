import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { objectUrl, presign } from "#protocol";

import { registerBucket } from "./bucket-access.js";
import { keySchema } from "./schemas.js";

export interface S3Keys {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string | undefined;
}

export interface S3BucketOptions {
  readonly endpoint: string;
  readonly region: string;
  readonly credentials: S3Keys | (() => S3Keys | Promise<S3Keys>);
}

export interface ReadOptions {
  readonly expiresIn?: number | undefined;
}

export interface S3Bucket {
  readonly url: (key: string, options?: ReadOptions) => Promise<string>;
}

const readLifetime = 60 * 60;

const maxReadLifetime = 7 * 24 * 60 * 60;

const s3Keys = Schema.Struct({
  accessKeyId: Schema.NonEmptyString,
  secretAccessKey: Schema.NonEmptyString,
  sessionToken: Schema.optional(Schema.NonEmptyString),
});

const decodeKeys = Schema.decodeUnknownEffect(s3Keys);

const decodeOptions = Schema.decodeUnknownResult(
  Schema.Struct({
    credentials: Schema.Union([
      s3Keys,
      Schema.declare(Predicate.isFunction, { expected: "a function" }),
    ]),
    endpoint: Schema.URLFromString,
    region: Schema.NonEmptyString,
  })
);

const decodeKey = Schema.decodeUnknownResult(keySchema);

const decodeReadOptions = Schema.decodeUnknownResult(
  Schema.Struct({
    expiresIn: Schema.optional(
      Schema.Finite.check(
        Schema.makeFilter(
          (seconds: number) =>
            (Number.isInteger(seconds) &&
              seconds >= 1 &&
              seconds <= maxReadLifetime) ||
            `expiresIn is ${seconds}, and url takes a whole number of seconds from 1 to ${maxReadLifetime} (7 days), such as 3600 for an hour.`
        )
      )
    ),
  })
);

const misuse = (message: string) =>
  Effect.die(new TypeError(`sendwich s3Bucket: ${message}`));

export const s3Bucket = (options: S3BucketOptions): S3Bucket => {
  const { endpoint, region } = decodeOptions(options).pipe(
    Result.getOrThrowWith(
      (issue) =>
        new TypeError(
          `sendwich s3Bucket options are not valid: ${issue.message}`
        )
    )
  );

  const { credentials } = options;

  const signingKey = Effect.gen(function* signingKey() {
    const keys = Predicate.isFunction(credentials)
      ? yield* Effect.promise(() => Promise.resolve(credentials())).pipe(
          Effect.flatMap(decodeKeys),
          Effect.catchTag("SchemaError", ({ message }) =>
            misuse(
              `credentials returned keys that are not valid: ${message}. Return { accessKeyId, secretAccessKey, sessionToken? } with non-empty strings.`
            )
          )
        )
      : credentials;

    return {
      accessKeyId: keys.accessKeyId,
      region,
      secretAccessKey: keys.secretAccessKey,
      ...(keys.sessionToken !== undefined && {
        sessionToken: keys.sessionToken,
      }),
    };
  });

  const signedUrl = Effect.fnUntraced(function* signedUrl(
    key: string,
    reading: ReadOptions = {}
  ) {
    const named = decodeKey(key);

    if (Result.isFailure(named)) {
      return yield* misuse(
        `url got the key ${JSON.stringify(key)}. Pass a non-empty object key of well-formed Unicode without . or .. segments, such as the key verify answered.`
      );
    }

    const read = decodeReadOptions(reading);

    if (Result.isFailure(read)) {
      return yield* misuse(
        `url options are not valid: ${read.failure.message}`
      );
    }

    const url = yield* presign(yield* signingKey, {
      expiresIn: read.success.expiresIn ?? readLifetime,
      method: "GET",
      url: objectUrl(endpoint, named.success),
    });

    return url.href;
  });

  const bucket: S3Bucket = Object.freeze({
    url: (key: string, reading?: ReadOptions) =>
      Effect.runPromise(signedUrl(key, reading)),
  });

  registerBucket(bucket, { endpoint, signingKey });

  return bucket;
};
