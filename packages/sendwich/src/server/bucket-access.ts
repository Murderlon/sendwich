import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { SigningKey } from "#protocol";

import type { S3Bucket } from "./s3-bucket.js";

export interface BucketAccess {
  readonly endpoint: URL;
  readonly signingKey: Effect.Effect<SigningKey>;
}

const buckets = new WeakMap<S3Bucket, BucketAccess>();

export const registerBucket = (bucket: S3Bucket, access: BucketAccess) => {
  buckets.set(bucket, access);
};

export const bucketAccess = (bucket: S3Bucket): Option.Option<BucketAccess> =>
  Option.fromNullishOr(buckets.get(bucket));
