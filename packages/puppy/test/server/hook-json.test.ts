import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { createPuppy } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";

import {
  authorizeRequest,
  declared,
  png,
  putRequest,
  secret,
  send,
} from "./fixtures.js";

const authorized = Schema.decodeUnknownSync(
  Schema.Struct({
    files: Schema.Tuple([
      Schema.Struct({
        target: Schema.Struct({ url: Schema.String }),
        token: Schema.String,
      }),
    ]),
  })
);

const completedKey = Schema.decodeUnknownSync(
  Schema.Struct({ key: Schema.String })
);

const rewritingClaims = () => {
  const prototype = { toJSON: () => ({ userId: "serialized" }) };
  const claims = { userId: "live" };

  Object.setPrototypeOf(prototype, null);
  Object.setPrototypeOf(claims, prototype);

  return claims;
};

const context = () => ({});

const setup = (returned: {
  readonly claims: () => { readonly userId: string };
  readonly result: () => { readonly seen: string };
}) => {
  const p = createPuppy()({ secret, storage: memoryStorage() });
  const seen: string[] = [];

  const router = p.router({
    avatar: p
      .route({ accept: ["image/png"] })
      .authorize(() => returned.claims())
      .key(({ claims, file }) => `avatars/${claims.userId}/${file.id}.png`)
      .onUploaded(({ claims }) => {
        seen.push(claims.userId);

        return returned.result();
      }),
  });

  const upload = Effect.gen(function* uploadPng() {
    const authorize = yield* send(
      router,
      authorizeRequest("avatar", JSON.stringify({ files: [declared()] })),
      context
    );

    if (authorize.status !== 200) {
      return { authorize, put: null };
    }

    const [file] = authorized(authorize.body).files;

    const put = yield* send(
      router,
      putRequest(file.target.url, file.token, png),
      context
    );

    return { authorize, put };
  });

  return { seen, upload };
};

describe("hook values cross into puppy as serialized JSON", () => {
  it.effect(
    "signs the claims authorize's toJSON produces, so key() and onUploaded see the same value",
    () =>
      Effect.gen(function* signedAsSerialized() {
        const { seen, upload } = setup({
          claims: rewritingClaims,
          result: () => ({ seen: "ok" }),
        });

        const { put } = yield* upload;

        expect([
          put?.status,
          put === null ? null : completedKey(put.body).key.split("/")[1],
          seen,
        ]).toStrictEqual([200, "serialized", ["serialized"]]);
      })
  );

  it.effect(
    "answers a redacted server error when authorize returns claims with a cycle",
    () =>
      Effect.gen(function* cyclicClaims() {
        const { upload } = setup({
          claims: () => {
            const claims = { self: {}, userId: "u1" };

            claims.self = claims;

            return claims;
          },
          result: () => ({ seen: "ok" }),
        });

        const { authorize } = yield* upload;

        expect([authorize.status, authorize.body]).toStrictEqual([
          500,
          {
            code: "server",
            message: "The upload failed on the server. Try again.",
            retryable: true,
          },
        ]);
      })
  );

  it.effect(
    "answers a redacted server error when onUploaded returns a result with a throwing getter",
    () =>
      Effect.gen(function* throwingResult() {
        const { upload } = setup({
          claims: () => ({ userId: "u1" }),
          result: () =>
            Object.defineProperty({ seen: "ok" }, "seen", {
              enumerable: true,
              get: () => {
                throw new Error("the result getter broke");
              },
            }),
        });

        const { put } = yield* upload;

        expect([put?.status, put?.body]).toStrictEqual([
          500,
          {
            code: "server",
            message: "The upload failed on the server. Try again.",
            retryable: true,
          },
        ]);
      })
  );
});
