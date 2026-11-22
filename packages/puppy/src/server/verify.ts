import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { SigningKey } from "#protocol";
import { objectUrl, presign } from "#protocol";

import type { Grant } from "./grant.js";
import { openGrant } from "./grant.js";
import { headObject } from "./s3.js";
import type { UploadRefusedError } from "./upload-refused.js";

export interface StoredObject {
  readonly key: string;
  readonly size: number;
  readonly type: string;
}

export interface VerifiedUpload<Meta = undefined> extends StoredObject {
  readonly meta: Meta;
}

interface Bucket {
  readonly endpoint: URL;
  readonly signingKey: Effect.Effect<SigningKey>;
}

interface Verifier<Meta> extends Bucket {
  readonly secret: string;
  readonly scope: string;
  readonly meta: (
    sealed: Schema.Json | undefined
  ) => Effect.Effect<Meta, Unverified>;
}

class Unverified extends Data.TaggedError("Unverified")<{
  readonly code: UploadRefusedError["code"];
  readonly detail: string;
}> {}

const headLifetime = 60;

const decodeToken = Schema.decodeUnknownResult(Schema.NonEmptyString);

const decodeCheck = Schema.decodeUnknownResult(
  Schema.Struct({ owner: Schema.NonEmptyString })
);

export const unverified = (code: UploadRefusedError["code"], detail: string) =>
  new Unverified({ code, detail });

export const storedUpload = Effect.fnUntraced(function* storedUpload(
  { endpoint, signingKey }: Bucket,
  grant: Grant
) {
  const stored = yield* headObject(
    yield* presign(yield* signingKey, {
      expiresIn: headLifetime,
      method: "HEAD",
      url: objectUrl(endpoint, grant.key),
    }),
    grant.key
  );

  if (Option.isNone(stored)) {
    return yield* unverified(
      "not_found",
      `S3 has no object at ${grant.key}, so the upload has not finished. Save the upload once the file is complete, or upload it again.`
    );
  }

  const { length, type } = stored.value;

  if (length !== String(grant.size) || type !== grant.type) {
    return yield* unverified(
      "conflict",
      `The object at ${grant.key} holds ${length ?? "an unknown number of"} bytes of ${type ?? "no type"}, and the upload was granted ${grant.size} bytes of ${grant.type}, so another upload replaced it. Upload the file again.`
    );
  }

  return {
    key: grant.key,
    size: grant.size,
    type: grant.type,
  } satisfies StoredObject;
});

export const verifyUpload = Effect.fnUntraced(function* verifyUpload<Meta>(
  { endpoint, meta, scope, secret, signingKey }: Verifier<Meta>,
  token: string,
  check: { readonly owner: string }
) {
  const checked = decodeCheck(check);

  if (Result.isFailure(checked)) {
    return yield* Effect.die(
      new TypeError(
        "puppy s3Handler: verify needs { owner }, a non-empty string that names the user who saves the upload, as authorize returned it."
      )
    );
  }

  const sealed = decodeToken(token);

  if (Result.isFailure(sealed)) {
    return yield* unverified(
      "forbidden",
      "The upload token is missing. Send the token from the result of s3Upload to save the upload."
    );
  }

  const grant = yield* openGrant(secret, scope, sealed.success).pipe(
    Effect.mapError(({ reason }) =>
      reason === "expired"
        ? unverified(
            "expired",
            "The upload token expired 24 hours after the upload started. Upload the file again."
          )
        : unverified(
            "forbidden",
            "The upload token is not valid for this route. Send the token s3Upload answered for a file uploaded through this route."
          )
    )
  );

  if (grant.owner !== checked.success.owner) {
    return yield* unverified(
      "forbidden",
      "The upload belongs to another user. Upload the file again as the user who saves it."
    );
  }

  const parsed = yield* meta(grant.meta);
  const stored = yield* storedUpload({ endpoint, signingKey }, grant);

  return { ...stored, meta: parsed } satisfies VerifiedUpload<Meta>;
});
