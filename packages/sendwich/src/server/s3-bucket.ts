import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { deleteRequest, objectUrl, presign, wellFormed } from "#protocol";

import { registerBucket } from "./bucket-access.js";
import { deleteObject, notRemoved } from "./s3.js";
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
  readonly download?: string | undefined;
}

export interface S3Bucket {
  readonly url: (key: string, options?: ReadOptions) => Promise<string>;
  readonly remove: (keys: string | readonly string[]) => Promise<void>;
}

const readLifetime = 60 * 60;

const maxReadLifetime = 7 * 24 * 60 * 60;

const removeLifetime = 60;

const removeConcurrency = 8;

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

const wellFormedName = wellFormed("download");

const decodeReadOptions = Schema.decodeUnknownResult(
  Schema.Struct({
    download: Schema.optional(
      Schema.String.check(
        Schema.makeFilter(
          (name: string) =>
            (name !== "" && Result.isSuccess(wellFormedName(name))) ||
            `download is ${JSON.stringify(name.slice(0, 80))}, and url takes the file name the browser saves the file under, as non-empty, well-formed Unicode text such as "report.pdf".`
        )
      )
    ),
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

const percentEncoded = (text: string) =>
  encodeURIComponent(text).replaceAll(
    /['()*]/gu,
    (char) => `%${char.codePointAt(0)?.toString(16).toUpperCase() ?? ""}`
  );

const contentDisposition = (name: string) => {
  const safe = name.replaceAll(/[\p{Cc}/\\]/gu, "_");
  const fallback = safe.replaceAll(/[^\u0020-\u007E]|["%]/gu, "_");

  return `attachment; filename="${fallback}"; filename*=UTF-8''${percentEncoded(safe)}`;
};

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

    const { download, expiresIn = readLifetime } = read.success;

    const url = yield* presign(yield* signingKey, {
      expiresIn,
      method: "GET",
      ...(download !== undefined && {
        query: { "response-content-disposition": contentDisposition(download) },
      }),
      url: objectUrl(endpoint, named.success),
    });

    return url.href;
  });

  const removed = Effect.fnUntraced(function* removed(
    keys: string | readonly string[]
  ) {
    const named: string[] = [];

    for (const key of Predicate.isString(keys) ? [keys] : keys) {
      const checked = decodeKey(key);

      if (Result.isFailure(checked)) {
        return yield* misuse(
          `remove got the key ${JSON.stringify(key)}. Pass a non-empty object key of well-formed Unicode without . or .. segments, or an array of them, such as the keys verify answered.`
        );
      }

      named.push(checked.success);
    }

    const signing = yield* signingKey;

    const outcomes = yield* Effect.all(
      named.map((key) =>
        presign(signing, {
          ...deleteRequest,
          expiresIn: removeLifetime,
          url: objectUrl(endpoint, key),
        }).pipe(Effect.flatMap((url) => deleteObject(url, key)))
      ),
      { concurrency: removeConcurrency }
    );

    const failures = outcomes.flatMap(Option.toArray);

    return yield* failures.length === 0
      ? Effect.void
      : Effect.die(notRemoved(failures, named.length));
  });

  const bucket: S3Bucket = Object.freeze({
    remove: (keys: string | readonly string[]) =>
      Effect.runPromise(removed(keys)),
    url: (key: string, reading?: ReadOptions) =>
      Effect.runPromise(signedUrl(key, reading)),
  });

  registerBucket(bucket, { endpoint, signingKey });

  return bucket;
};
