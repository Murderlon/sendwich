import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { tagOf } from "#protocol";

import type { Grant } from "./grant.js";

class S3Failure extends Data.TaggedError("S3Failure")<{
  readonly cause: unknown;
  readonly message: string;
}> {}

export const createUpload = Effect.fnUntraced(function* createUpload(
  url: URL,
  grant: Grant
) {
  const reply = yield* Effect.tryPromise({
    catch: (cause) =>
      new S3Failure({
        cause,
        message: `puppy s3Handler could not reach S3 at ${url.origin} to create the multipart upload of ${grant.key}. Check bucket.endpoint.`,
      }),
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk hands fetch's Promise to Effect
    try: () =>
      // @effect-diagnostics-next-line globalFetchInEffect:off -- the route opens the multipart upload itself, through the platform fetch, so the upload id is bound to the grant
      fetch(url, {
        headers: { "content-type": grant.type },
        method: "POST",
      }).then(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this callback chains the body's Promise
        (response) =>
          response.text().then((text) => ({ status: response.status, text }))
      ),
  }).pipe(Effect.orDie);

  const uploadId = tagOf("UploadId", reply.text);

  if (reply.status !== 200 || Option.isNone(uploadId)) {
    const said = [reply.status, ...Option.toArray(tagOf("Code", reply.text))];

    return yield* Effect.die(
      new S3Failure({
        cause: reply.text,
        message: `puppy s3Handler could not create the multipart upload of ${grant.key}: S3 answered ${said.join(" ")}. Check bucket.credentials, and that they may write to the bucket.`,
      })
    );
  }

  return uploadId.value;
});
