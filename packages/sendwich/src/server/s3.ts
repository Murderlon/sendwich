import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { deleteRequest, tagOf } from "#protocol";

import type { Grant } from "./grant.js";

class S3Failure extends Data.TaggedError("S3Failure")<{
  readonly cause: unknown;
  readonly message: string;
  readonly detail: string;
}> {}

const s3Failure = (cause: unknown, detail: string) =>
  new S3Failure({
    cause,
    detail,
    message: "The file storage is not available. Try again later.",
  });

export const createUpload = Effect.fnUntraced(function* createUpload(
  url: URL,
  grant: Grant
) {
  const reply = yield* Effect.tryPromise({
    catch: (cause) =>
      s3Failure(
        cause,
        `sendwich s3Handler could not reach S3 at ${url.origin} to create the multipart upload of ${grant.key}. Check the endpoint passed to s3Bucket.`
      ),
    try: () =>
      // @effect-diagnostics-next-line globalFetchInEffect:off -- the route opens the multipart upload itself, through the platform fetch, so the upload id is bound to the grant
      fetch(url, {
        headers: { "content-type": grant.type },
        method: "POST",
      }).then((response) =>
        response.text().then((text) => ({ status: response.status, text }))
      ),
  }).pipe(Effect.orDie);

  const uploadId = tagOf("UploadId", reply.text);

  if (reply.status !== 200 || Option.isNone(uploadId)) {
    const said = [reply.status, ...Option.toArray(tagOf("Code", reply.text))];

    return yield* Effect.die(
      s3Failure(
        reply.text,
        `sendwich s3Handler could not create the multipart upload of ${grant.key}: S3 answered ${said.join(" ")}. Check the credentials passed to s3Bucket, and that they may write to the bucket.`
      )
    );
  }

  return uploadId.value;
});

export interface NotRemoved {
  readonly key: string;
  readonly reason: string;
  readonly cause: unknown;
}

export const deleteObject = Effect.fnUntraced(function* deleteObject(
  url: URL,
  key: string
) {
  return yield* Effect.tryPromise({
    catch: (cause) =>
      s3Failure(cause, `S3 at ${url.origin} could not be reached`),
    try: () =>
      // @effect-diagnostics-next-line globalFetchInEffect:off -- remove deletes each object itself, through the platform fetch, so the app needs no second S3 client
      fetch(url, { method: deleteRequest.method }).then((response) =>
        response.text().then((text) => ({ status: response.status, text }))
      ),
  }).pipe(
    Effect.match({
      onFailure: ({ cause, detail }): Option.Option<NotRemoved> =>
        Option.some({ cause, key, reason: detail }),
      onSuccess: ({ status, text }): Option.Option<NotRemoved> => {
        if (status >= 200 && status <= 299) {
          return Option.none();
        }

        const said = [status, ...Option.toArray(tagOf("Code", text))];

        return Option.some({
          cause: text,
          key,
          reason: `S3 answered ${said.join(" ")}`,
        });
      },
    })
  );
});

export const notRemoved = (failures: readonly NotRemoved[], total: number) =>
  s3Failure(
    failures.map(({ cause }) => cause),
    `sendwich s3Bucket could not remove ${failures.length} of ${total} objects: ${failures.map(({ key, reason }) => `${key} (${reason})`).join(", ")}. Check the endpoint and credentials passed to s3Bucket, and that the credentials may delete objects with s3:DeleteObject. Removing the same keys again is safe, because a key S3 no longer holds counts as removed.`
  );

export const headObject = Effect.fnUntraced(function* headObject(
  url: URL,
  key: string
) {
  const reply = yield* Effect.tryPromise({
    catch: (cause) =>
      s3Failure(
        cause,
        `sendwich s3Handler could not reach S3 at ${url.origin} to check the object at ${key}. Check the endpoint passed to s3Bucket.`
      ),
    try: () =>
      // @effect-diagnostics-next-line globalFetchInEffect:off -- verify reads the stored size and type from S3 itself, through the platform fetch, rather than from what the browser reports
      fetch(url, { method: "HEAD" }),
  }).pipe(Effect.orDie);

  if (reply.status === 404) {
    return Option.none();
  }

  if (reply.status !== 200) {
    return yield* Effect.die(
      s3Failure(
        reply.status,
        `sendwich s3Handler could not check the object at ${key}: S3 answered ${reply.status}. Check the credentials passed to s3Bucket, and that they may read the bucket with s3:GetObject, plus s3:ListBucket so that a missing object answers 404 rather than 403.`
      )
    );
  }

  const etag = reply.headers.get("etag");

  if (etag === null || etag === "") {
    return yield* Effect.die(
      s3Failure(
        reply.headers,
        `sendwich s3Handler could not check the object at ${key}: S3 answered 200 with no ETag. Check the endpoint passed to s3Bucket, and that a proxy in front of the bucket passes the ETag header through.`
      )
    );
  }

  return Option.some({
    etag,
    length: reply.headers.get("content-length"),
    type: reply.headers.get("content-type"),
  });
});
