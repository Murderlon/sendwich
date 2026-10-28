import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { createPuppy, PuppyError } from "puppy/server";
import type { Storage } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";

import { InvalidHookResult, toPublic } from "../../src/server/failures.js";
import type { KeyArgs } from "../../src/server/route.js";
import { coreRouter } from "../../src/server/route.js";
import { secret } from "./fixtures.js";

const puppy = (storage: Storage = memoryStorage()) =>
  createPuppy<{ readonly userId: string }>({ secret, storage });

const keyArgs: KeyArgs = {
  claims: { userId: "u1" },
  file: {
    ext: ".png",
    id: "upl_1",
    meta: {},
    name: "me.png",
    relativePath: null,
    size: 68,
    type: "image/png",
  },
  input: undefined,
};

const routeKey = (key: (args: KeyArgs) => string) => {
  const p = puppy();

  const router = p.router({
    avatar: p.route({ accept: ["image/png"], authorize: () => ({}), key }),
  });

  const avatar = coreRouter(router).routes.get("avatar");

  if (avatar === undefined) {
    throw new Error("the avatar route was not compiled");
  }

  return avatar.key(keyArgs);
};

describe("createPuppy", () => {
  it("rejects a secret under 32 bytes and names the minimum", () => {
    expect(() =>
      createPuppy({ secret: "sixteen-byte-key", storage: memoryStorage() })
    ).toThrow(
      new TypeError(
        "puppy needs a secret of at least 32 bytes, and this one has 16. Generate one with `openssl rand -base64 32`."
      )
    );
  });

  it("rejects a missing secret with the fix", () => {
    expect(() =>
      createPuppy({ secret: undefined, storage: memoryStorage() })
    ).toThrow(
      "puppy needs a secret, and none was passed. Set secret to a random string of at least 32 bytes, such as process.env.PUPPY_SECRET."
    );
  });

  it("checks every secret in a rotation list", () => {
    expect(() =>
      createPuppy({ secret: [secret, "short"], storage: memoryStorage() })
    ).toThrow("puppy needs a secret of at least 32 bytes, and this one has 5.");
  });

  it("rejects a storage that does not meet the contract", () => {
    expect(() =>
      createPuppy({
        secret,
        storage: { ...memoryStorage(), id: "" },
      })
    ).toThrow("puppy storage is not valid");
  });
});

describe("p.route", () => {
  it("throws on an accepted type outside the registry and names the registry", () => {
    expect(() =>
      puppy().route({
        accept: ["application/x-unknown"],
        authorize: () => ({}),
      })
    ).toThrow(
      'puppy route options are not valid: accept[0]: puppy cannot verify or name files of type "application/x-unknown". Accept a listed type, or add "application/x-unknown" to the registry: image/jpeg, image/png, image/gif, image/webp, image/avif, video/mp4, audio/wav, audio/mpeg, application/pdf, image/svg+xml, text/plain.'
    );
  });

  it("throws on an input that is not a Standard Schema", () => {
    expect(() =>
      puppy().route({
        accept: ["image/png"],
        authorize: () => ({}),
        // @ts-expect-error -- A plain object is not a Standard Schema.
        input: { ticketId: "string" },
      })
    ).toThrow("puppy route options are not valid");
  });

  it("throws when authorize is not a function and names the public form", () => {
    expect(() =>
      puppy().route({
        accept: ["image/png"],
        // @ts-expect-error -- authorize must be a function.
        authorize: true,
      })
    ).toThrow(
      new TypeError(
        'puppy route options are not valid: Expected a function\n  at ["authorize"]. Pass authorize as a function, such as authorize: () => ({}) for a public upload, read as "public" or a function, and input and meta as Standard Schemas, such as Schema.toStandardSchemaV1(MySchema).'
      )
    );
  });
});

describe("p.router", () => {
  it.each(["then", "$types", ""])(
    "rejects the reserved route name %j",
    (name) => {
      const p = puppy();

      expect(() =>
        p.router({
          [name]: p.route({ accept: ["image/png"], authorize: () => ({}) }),
        })
      ).toThrow(
        `Route name "${name}" is reserved. Rename the route; names cannot be empty, "then", or start with "$".`
      );
    }
  );

  it("rejects two different storages that share a mount", () => {
    const p = puppy();

    expect(() =>
      p.router({
        avatars: p.route({
          accept: ["image/png"],
          authorize: () => ({}),
          storage: memoryStorage({ id: "avatars", publicUrl: "/files" }),
        }),
        documents: p.route({
          accept: ["application/pdf"],
          authorize: () => ({}),
          storage: memoryStorage({ id: "documents", publicUrl: "/files" }),
        }),
      })
    ).toThrow(
      'Routes "avatars" and "documents" use two different storages with the same id or mount ("documents"). Give each storage its own id and mount, or share one storage object.'
    );
  });

  it("rejects a route value that p.route did not build", () => {
    const p = puppy();
    const avatar = p.route({ accept: ["image/png"], authorize: () => ({}) });

    expect(() => p.router({ avatar: { ...avatar } })).toThrow(
      new TypeError(
        'Route "avatar" was not built by p.route(...). Pass the value p.route returned.'
      )
    );
  });
});

describe("the compiled key stage", () => {
  it.effect("defaults the key to the file id and extension", () =>
    Effect.gen(function* defaultKey() {
      const p = puppy();

      const router = p.router({
        avatar: p.route({ accept: ["image/png"], authorize: () => ({}) }),
      });

      const avatar = coreRouter(router).routes.get("avatar");

      expect(yield* avatar?.key(keyArgs) ?? Effect.die("no route")).toBe(
        "upl_1.png"
      );
    })
  );

  it.effect.each<readonly [string, string]>([
    [
      "../escape.png",
      'The key "../escape.png" holds a "." or ".." segment. Return a path that stays inside the storage.',
    ],
    [
      "avatars/../../etc/passwd",
      'The key "avatars/../../etc/passwd" holds a "." or ".." segment. Return a path that stays inside the storage.',
    ],
    [
      "/etc/passwd",
      'The key "/etc/passwd" starts with "/". Return a relative path.',
    ],
    [
      "avatars\\u1.png",
      'The key "avatars\\u1.png" holds a backslash or a control character. Use "/" between segments and printable characters only.',
    ],
    [
      "avatars/u1\u0000.png",
      'The key "avatars/u1\u0000.png" holds a backslash or a control character. Use "/" between segments and printable characters only.',
    ],
    [
      ".puppy/receipts/x.json",
      'The key ".puppy/receipts/x.json" is under ".puppy/", which puppy reserves for receipts. Choose another prefix.',
    ],
  ])(
    "rejects the unsafe key %j as a defect naming the fix",
    ([unsafe, reason]) =>
      Effect.gen(function* unsafeKey() {
        const exit = yield* Effect.exit(routeKey(() => unsafe));

        expect(exit).toStrictEqual(
          Exit.die(new InvalidHookResult({ reason, stage: "key" }))
        );
      })
  );

  it.effect("passes a PuppyError thrown by the key hook to the client", () =>
    Effect.gen(function* rejectedKey() {
      const error = yield* routeKey(() => {
        throw new PuppyError("forbidden", "No avatars for guests");
      }).pipe(Effect.flip, Effect.map(toPublic));

      expect(error).toEqual(
        new PuppyError("forbidden", "No avatars for guests")
      );
      expect(error).toMatchObject({
        code: "forbidden",
        message: "No avatars for guests",
      });
    })
  );

  it.effect("redacts any other throw from the key hook as a server error", () =>
    Effect.gen(function* failedKey() {
      const thrown = new TypeError("claims.userId is undefined");

      const error = yield* routeKey(() => {
        throw thrown;
      }).pipe(Effect.flip, Effect.map(toPublic));

      expect(error).toMatchObject({
        cause: thrown,
        code: "server",
        message: "The upload failed on the server. Try again.",
      });
    })
  );
});
