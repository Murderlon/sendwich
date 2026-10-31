import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { Base64Url } from "effect/encoding";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export interface Grant {
  readonly key: string;
  readonly size: number;
  readonly type: string;
  readonly partSize: number;
  readonly expires: number;
  readonly uploadId?: string;
}

const grantJson = Schema.fromJsonString(
  Schema.Struct({
    expires: Schema.Int,
    key: Schema.NonEmptyString,
    partSize: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    type: Schema.String,
    uploadId: Schema.optionalKey(Schema.NonEmptyString),
  })
);

const encodeGrant = Schema.encodeSync(grantJson);

const decodeGrant = Schema.decodeUnknownOption(grantJson);

export class GrantRefused extends Data.TaggedError("GrantRefused")<{
  readonly reason: "expired" | "invalid";
}> {}

const hmacKey = (secret: string) =>
  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk hands WebCrypto's Promise to Effect
  Effect.promise(() =>
    globalThis.crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { hash: "SHA-256", name: "HMAC" },
      false,
      ["sign", "verify"]
    )
  );

const signed = (scope: string, payload: string) =>
  new TextEncoder().encode(`puppy-grant-v1\n${scope}\n${payload}`);

export const sealGrant = Effect.fnUntraced(function* sealGrant(
  secret: string,
  scope: string,
  grant: Grant
) {
  const key = yield* hmacKey(secret);
  const payload = Base64Url.encode(encodeGrant(grant));

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk hands WebCrypto's Promise to Effect
  const signature = yield* Effect.promise(() =>
    globalThis.crypto.subtle.sign("HMAC", key, signed(scope, payload))
  );

  return `${payload}.${Base64Url.encode(new Uint8Array(signature))}`;
});

export const openGrant = Effect.fnUntraced(function* openGrant(
  secret: string,
  scope: string,
  sealed: string
) {
  const invalid = new GrantRefused({ reason: "invalid" });
  const [payload, signature, ...rest] = sealed.split(".");

  if (payload === undefined || signature === undefined || rest.length > 0) {
    return yield* invalid;
  }

  const bytes = yield* Result.match(Base64Url.decode(signature), {
    onFailure: () => Effect.fail(invalid),
    onSuccess: Effect.succeed,
  });

  const key = yield* hmacKey(secret);

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk hands WebCrypto's Promise to Effect
  const valid = yield* Effect.promise(() =>
    globalThis.crypto.subtle.verify(
      "HMAC",
      key,
      new Uint8Array(bytes),
      signed(scope, payload)
    )
  );

  if (!valid) {
    return yield* invalid;
  }

  const grant = yield* Result.match(Base64Url.decodeString(payload), {
    onFailure: () => Effect.fail(invalid),
    onSuccess: (json) =>
      Option.match(decodeGrant(json), {
        onNone: () => Effect.fail(invalid),
        onSome: Effect.succeed,
      }),
  });

  if (grant.expires <= (yield* Clock.currentTimeMillis)) {
    return yield* new GrantRefused({ reason: "expired" });
  }

  return grant;
});
