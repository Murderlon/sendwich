// @effect-diagnostics-next-line nodeBuiltinImport:off -- this test backend signs MinIO STS requests with Node crypto
import { createHash, createHmac } from "node:crypto";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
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

const decodeSts = Schema.decodeUnknownEffect(
  Schema.Struct({
    accessKeyId: Schema.NonEmptyString,
    expiration: Schema.NonEmptyString,
    secretAccessKey: Schema.NonEmptyString,
    sessionToken: Schema.NonEmptyString,
  })
);

export const assumeRole = Effect.gen(function* getTemporaryCredentials() {
  const body = "Action=AssumeRole&Version=2011-06-15&DurationSeconds=900";

  const datetime = DateTime.formatIso(yield* DateTime.now).replaceAll(
    /[:-]|\.\d{3}/gu,
    ""
  );

  const date = datetime.slice(0, 8);
  const scope = `${date}/us-east-1/sts/aws4_request`;
  const signedHeaders = "content-type;host;x-amz-date";

  const canonical = [
    "POST",
    "/",
    "",
    `content-type:application/x-www-form-urlencoded\nhost:localhost:9002\nx-amz-date:${datetime}\n`,
    signedHeaders,
    createHash("sha256").update(body).digest("hex"),
  ].join("\n");

  const toSign = [
    "AWS4-HMAC-SHA256",
    datetime,
    scope,
    createHash("sha256").update(canonical).digest("hex"),
  ].join("\n");

  let key = new TextEncoder().encode("AWS4stspassword123");

  for (const value of [date, "us-east-1", "sts", "aws4_request"]) {
    key = createHmac("sha256", key).update(value).digest();
  }

  const signature = createHmac("sha256", key).update(toSign).digest("hex");

  const response = yield* Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk hands fetch's Promise to Effect
    () =>
      // @effect-diagnostics-next-line globalFetchInEffect:off -- the integration backend calls MinIO's STS endpoint through platform fetch
      fetch("http://localhost:9002/", {
        body,
        headers: {
          authorization: `AWS4-HMAC-SHA256 Credential=stsuser/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
          "content-type": "application/x-www-form-urlencoded",
          "x-amz-date": datetime,
        },
        method: "POST",
      })
  );

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk hands the response's Promise to Effect
  const xml = yield* Effect.promise(() => response.text());

  if (response.status !== 200) {
    return yield* Effect.die(
      new Error(`MinIO AssumeRole returned ${response.status}: ${xml}`)
    );
  }

  return yield* decodeSts({
    accessKeyId: /<AccessKeyId>(?<value>[^<]+)<\/AccessKeyId>/u.exec(xml)
      ?.groups?.value,
    expiration: /<Expiration>(?<value>[^<]+)<\/Expiration>/u.exec(xml)?.groups
      ?.value,
    secretAccessKey:
      /<SecretAccessKey>(?<value>[^<]+)<\/SecretAccessKey>/u.exec(xml)?.groups
        ?.value,
    sessionToken: /<SessionToken>(?<value>[^<]+)<\/SessionToken>/u.exec(xml)
      ?.groups?.value,
  });
});
