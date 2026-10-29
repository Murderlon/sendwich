import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Base64Url } from "effect/encoding";
import * as Result from "effect/Result";
import { TestClock } from "effect/testing";
import { createPuppy, PuppyError, RefError } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";

import {
  BadRequest,
  RefRejected,
  TokenRejected,
  toPublic,
} from "../../src/server/failures.js";
import { coreRouter } from "../../src/server/route.js";
import type { Hmac } from "../../src/server/services.js";
import { webCryptoLayer } from "../../src/server/services.js";
import type { Grant } from "../../src/server/tickets.js";
import {
  openRef,
  openToken,
  sealRef,
  sealToken,
} from "../../src/server/tickets.js";

const current = "the-current-secret-of-at-least-32-bytes";

const previous = "the-previous-secret-of-at-least-32-bytes";

const router = (secret: string | [string, string], storageId = "memory") => {
  const p = createPuppy({
    secret,
    storage: memoryStorage({ id: storageId }),
  });

  return coreRouter(
    p.router({
      avatar: p.route({ accept: ["image/png"], authorize: () => ({}) }),
    })
  );
};

const grant: Grant = {
  claims: { userId: "u1" },
  file: {
    ext: ".png",
    meta: {},
    name: "me.png",
    relativePath: null,
    size: 68,
    type: "image/png",
  },
  id: "upl_1",
  key: "upl_1.png",
  route: "avatar",
  storageId: "memory",
  target: "handler",
};

const sealed = { ...grant, purpose: "upload", version: 1 } as const;

const refGrant = {
  claims: grant.claims,
  id: grant.id,
  key: grant.key,
  route: grant.route,
  storageId: grant.storageId,
};

const withCrypto = <A, E>(effect: Effect.Effect<A, E, Hmac>) =>
  effect.pipe(Effect.provide(webCryptoLayer(globalThis.crypto)));

const forgeClaims = (token: string): string => {
  const [purpose, body, signature] = token.split(".");
  const payload = Result.getOrThrow(Base64Url.decodeString(body ?? ""));

  return `${purpose}.${Base64Url.encode(payload.replace('"u1"', '"u2"'))}.${signature}`;
};

const flipSignature = (token: string): string => {
  const index = token.lastIndexOf(".") + 8;

  return `${token.slice(0, index)}${token[index] === "A" ? "B" : "A"}${token.slice(index + 1)}`;
};

describe("upload tokens", () => {
  it.effect("open with the current and the previous secret", () =>
    withCrypto(
      Effect.gen(function* rotation() {
        yield* TestClock.setTime(1000);
        const { token } = yield* sealToken(router(previous), grant);

        expect(yield* openToken(router([current, previous]), token)).toEqual({
          ...sealed,
          expiresAt: 601_000,
          issuedAt: 1000,
        });
        expect((yield* sealToken(router(previous), grant)).expiresAt).toBe(
          601_000
        );
        expect(
          yield* Effect.flip(openToken(router(current), token))
        ).toStrictEqual(new TokenRejected({ reason: "invalid" }));
      })
    )
  );

  it.effect("stay valid at the TTL and expire one millisecond after", () =>
    withCrypto(
      Effect.gen(function* expiry() {
        const { token } = yield* sealToken(router(current), grant);

        yield* TestClock.adjust("10 minutes");
        expect(yield* openToken(router(current), token)).toEqual({
          ...sealed,
          expiresAt: 600_000,
          issuedAt: 0,
        });

        yield* TestClock.adjust("1 millis");
        const error = yield* Effect.flip(openToken(router(current), token));

        expect(error).toStrictEqual(new TokenRejected({ reason: "expired" }));
        expect(toPublic(error)).toEqual(
          new PuppyError(
            "expired",
            "The upload token expired. Start the upload again."
          )
        );
      })
    )
  );

  it.effect.each<readonly [string, (token: string) => string]>([
    ["claims", forgeClaims],
    ["signature", flipSignature],
  ])("fail as invalid with one tampered byte in the %s", ([, tamper]) =>
    withCrypto(
      Effect.gen(function* tampered() {
        const { token } = yield* sealToken(router(current), grant);

        const error = yield* Effect.flip(
          openToken(router(current), tamper(token))
        );

        expect(error).toStrictEqual(new TokenRejected({ reason: "invalid" }));
        expect(toPublic(error)).toEqual(
          new PuppyError(
            "forbidden",
            "The upload token is not valid for this upload. Start the upload again."
          )
        );
      })
    )
  );

  it.effect("reject a ref presented as a token on its purpose", () =>
    withCrypto(
      Effect.gen(function* purpose() {
        const ref = yield* sealRef(router(current), refGrant);

        expect(
          yield* Effect.flip(openToken(router(current), ref))
        ).toStrictEqual(new TokenRejected({ reason: "purpose" }));
      })
    )
  );

  it.effect("expire when the route's storage id changed", () =>
    withCrypto(
      Effect.gen(function* storageMoved() {
        const { token } = yield* sealToken(router(current), grant);

        expect(
          yield* Effect.flip(openToken(router(current, "memory-eu"), token))
        ).toStrictEqual(new TokenRejected({ reason: "expired" }));
      })
    )
  );

  it.effect("fail with bad_input when the token outgrows the header", () =>
    withCrypto(
      Effect.gen(function* oversized() {
        const kilobyte = { note: "x".repeat(1024) };

        const fits = yield* sealToken(router(current), {
          ...grant,
          claims: kilobyte,
        });

        const error = yield* Effect.flip(
          sealToken(router(current), {
            ...grant,
            claims: { note: "x".repeat(5000) },
          })
        );

        expect(fits.token.length).toBe(1777);
        expect(error).toStrictEqual(
          new BadRequest({
            field: undefined,
            reason:
              'The upload token for "me.png" is 7078 bytes, over the 6000-byte limit of the x-puppy-token header. Send less input and file meta, or return smaller claims from authorize.',
          })
        );
        expect(toPublic(error)).toMatchObject({ code: "bad_input" });
      })
    )
  );
});

describe("refs", () => {
  it.effect("open for an hour and expire one millisecond after", () =>
    withCrypto(
      Effect.gen(function* refExpiry() {
        const ref = yield* sealRef(router(current), refGrant);

        yield* TestClock.adjust("1 hour");
        expect(yield* openRef(router([current, previous]), ref)).toEqual({
          ...refGrant,
          expiresAt: 3_600_000,
          purpose: "ref",
          version: 1,
        });

        yield* TestClock.adjust("1 millis");
        const error = yield* Effect.flip(openRef(router(current), ref));

        expect(error).toStrictEqual(new RefRejected({ code: "expired" }));
        expect(toPublic(error)).toEqual(
          new RefError(
            "expired",
            "The upload ref expired. Upload the file again."
          )
        );
      })
    )
  );

  it.effect("reject a token presented as a ref as invalid", () =>
    withCrypto(
      Effect.gen(function* tokenAsRef() {
        const { token } = yield* sealToken(router(current), grant);

        expect(
          yield* Effect.flip(openRef(router(current), token))
        ).toStrictEqual(new RefRejected({ code: "invalid" }));
      })
    )
  );
});
