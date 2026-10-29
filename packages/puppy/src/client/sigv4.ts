import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { messageOf } from "./failure.js";
import { hook } from "./shared.js";
import type { S3Request, SignedRequest } from "./types.js";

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
    expiration: Schema.String.check(
      Schema.isPattern(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u
      )
    ).pipe(Schema.decodeTo(Schema.DateTimeUtcFromString)),
    secretAccessKey: Schema.NonEmptyString,
    sessionToken: Schema.optionalKey(Schema.NonEmptyString),
  })
);

class CredentialsFailure extends Data.TaggedError("CredentialsFailure")<{
  readonly cause?: unknown;
  readonly message: string;
}> {}

export interface SigningKey {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly region: string;
  readonly service: string;
}

export interface Presignable {
  readonly method: string;
  readonly url: URL;
  readonly query?: Readonly<Record<string, string>>;
  readonly expiresIn: number;
}

const requestOf = (
  request: S3Request
): Pick<Presignable, "method" | "query"> => {
  switch (request.operation) {
    case "putObject": {
      return { method: "PUT" };
    }

    case "createMultipartUpload": {
      return { method: "POST", query: { uploads: "" } };
    }

    case "uploadPart": {
      return {
        method: "PUT",
        query: {
          partNumber: String(request.partNumber),
          uploadId: request.uploadId,
        },
      };
    }

    case "completeMultipartUpload": {
      return { method: "POST", query: { uploadId: request.uploadId } };
    }

    case "abortMultipartUpload": {
      return { method: "DELETE", query: { uploadId: request.uploadId } };
    }

    default: {
      const exhaustive: never = request;

      return exhaustive;
    }
  }
};

const uriEscape = (value: string) =>
  encodeURIComponent(value)
    .replaceAll("!", "%21")
    .replaceAll("'", "%27")
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
    .replaceAll("*", "%2A");

export const objectUrl = (endpoint: URL, key: string): URL => {
  const url = new URL(endpoint);
  const escaped = key.replace(/^\/+/u, "").split("/").map(uriEscape).join("/");

  url.pathname = `${url.pathname.replace(/\/$/u, "")}/${escaped}`;

  return url;
};

const hex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

const hmac = Effect.fnUntraced(function* hmacSha256(
  key: ArrayBuffer,
  content: string
) {
  const encoder = new TextEncoder();
  const { subtle } = globalThis.crypto;

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk hands WebCrypto's Promise to Effect
  const secret = yield* Effect.promise(() =>
    subtle.importKey("raw", key, { hash: "SHA-256", name: "HMAC" }, false, [
      "sign",
    ])
  );

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk hands WebCrypto's Promise to Effect
  return yield* Effect.promise(() =>
    subtle.sign("HMAC", secret, encoder.encode(content))
  );
});

export const presign = Effect.fnUntraced(function* presignRequest(
  signing: SigningKey,
  request: Presignable
) {
  const url = new URL(request.url);

  const datetime = DateTime.formatIso(yield* DateTime.now).replaceAll(
    /[:-]|\.\d{3}/gu,
    ""
  );

  const date = datetime.slice(0, 8);
  const scope = `${date}/${signing.region}/${signing.service}/aws4_request`;

  for (const [name, value] of Object.entries(request.query ?? {})) {
    url.searchParams.set(name, value);
  }

  url.searchParams.delete("X-Amz-Signature");
  url.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  url.searchParams.set("X-Amz-Credential", `${signing.accessKeyId}/${scope}`);
  url.searchParams.set("X-Amz-Date", datetime);
  url.searchParams.set("X-Amz-Expires", String(request.expiresIn));
  url.searchParams.set("X-Amz-SignedHeaders", "host");

  if (signing.sessionToken !== undefined) {
    url.searchParams.set("X-Amz-Security-Token", signing.sessionToken);
  }

  const query = Array.from(url.searchParams, ([name, value]) => ({
    name: uriEscape(name),
    value: uriEscape(value),
  }))
    .toSorted(
      (left, right) =>
        Order.String(left.name, right.name) ||
        Order.String(left.value, right.value)
    )
    .map(({ name, value }) => `${name}=${value}`)
    .join("&");

  const canonical = [
    request.method,
    url.pathname,
    query,
    `host:${url.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk hands WebCrypto's Promise to Effect
  const hash = yield* Effect.promise(() =>
    globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(canonical)
    )
  );

  const toSign = ["AWS4-HMAC-SHA256", datetime, scope, hex(hash)].join("\n");

  const dateKey = yield* hmac(
    new TextEncoder().encode(`AWS4${signing.secretAccessKey}`).buffer,
    date
  );

  const regionKey = yield* hmac(dateKey, signing.region);

  const serviceKey = yield* hmac(regionKey, signing.service);

  const signingKey = yield* hmac(serviceKey, "aws4_request");

  const signature = yield* hmac(signingKey, toSign);

  url.search = `${query}&X-Amz-Signature=${hex(signature)}`;

  return url;
});

export const signWithCredentials = (
  options: SignWithCredentialsOptions
): ((request: S3Request) => Promise<SignedRequest>) => {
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
      { ...current, region, service: "s3" },
      {
        ...requestOf(request),
        expiresIn: 3600,
        url: objectUrl(endpoint, request.key),
      }
    );

    return { url: url.href };
  });

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the public signer returns Effect's Promise
  return (request) => Effect.runPromise(sign(request));
};
