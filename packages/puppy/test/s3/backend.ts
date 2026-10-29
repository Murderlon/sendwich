import * as Effect from "effect/Effect";
import type { S3Request } from "puppy/client";

import { objectUrl, presign } from "../../src/client/sigv4.js";

export const sign = (
  method: string,
  key: string,
  query: Readonly<Record<string, string>> = {}
) =>
  presign(
    {
      accessKeyId: "puppyminio",
      region: "us-east-1",
      secretAccessKey: "puppyminiosecret",
      service: "s3",
    },
    {
      expiresIn: 60,
      method,
      query,
      url: objectUrl(new URL("http://localhost:9002/puppy"), key),
    }
  );

// oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the backend answers s3Upload's sign with the presigner's Promise
export const signPut = (request: S3Request) =>
  Effect.runPromise(
    sign("PUT", request.key).pipe(Effect.map((url) => ({ url: url.href })))
  );
