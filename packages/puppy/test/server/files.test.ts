import {
  afterEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { createPuppy, PuppyError, RefError } from "puppy/server";
import type { FormValue } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";

import {
  authorizeRequest,
  declared,
  granted,
  png,
  putRequest,
  removeObject,
  secret,
  send,
  storeObject,
} from "./fixtures.js";

const completed = Schema.decodeUnknownSync(
  Schema.Struct({ id: Schema.String, key: Schema.String, ref: Schema.String })
);

const promised = <Args extends readonly unknown[], A>(
  fn: (...args: Args) => Promise<A>,
  ...args: Args
) =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the files API's Promise to Effect
    () => fn(...args)
  );

const refused = <Args extends readonly unknown[], A>(
  fn: (...args: Args) => Promise<A>,
  ...args: Args
) =>
  Effect.exit(promised(fn, ...args)).pipe(
    Effect.map((exit) =>
      Exit.isFailure(exit) ? Cause.squash(exit.cause) : exit
    )
  );

const realNow = Date.now.bind(Date);

const skipAhead = (millis: number) => {
  vi.spyOn(Date, "now").mockImplementation(() => realNow() + millis);
};

const setup = () => {
  const storage = memoryStorage({ publicUrl: "/files" });
  const p = createPuppy<{ readonly user: string }>({ secret, storage });

  const router = p.router({
    attachments: p.route({
      accept: ["image/png", "application/pdf"],
      authorize: () => ({}),
      maxFiles: 10,
    }),
    avatar: p.route({
      accept: ["image/png"],
      authorize: ({ context }) => ({ userId: context.user }),
      key: ({ claims, file }) =>
        `avatars/${claims.userId}/${file.id}${file.ext}`,
      maxSize: "1MB",
    }),
    private: p.route({
      accept: ["image/png"],
      authorize: () => ({}),
      storage: memoryStorage({ id: "vault" }),
    }),
  });

  const upload = (route: "avatar" | "attachments") =>
    Effect.gen(function* uploadPng() {
      const authorized = yield* send(
        router,
        authorizeRequest(route, JSON.stringify({ files: [declared()] })),
        () => ({ user: "u1" })
      );

      const [file] = granted(authorized.body).files;

      const done = yield* send(
        router,
        putRequest(file.target.url, file.token, png),
        () => ({ user: "u1" })
      );

      return completed(done.body);
    });

  return { router, storage, upload };
};

const form = (ref: string) => {
  const data = new FormData();

  data.set("avatar", ref);

  return data.get("avatar");
};

const refMessages = {
  expired: "The upload ref expired. Upload the file again.",
  invalid: "The upload ref is not valid. Post the ref the upload returned.",
  missing:
    "No upload ref was posted. Upload the file, then post the ref the upload returned.",
  wrong_route:
    "The upload ref belongs to another route. Verify it with the files API of the route that uploaded it.",
} as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("files.<route>.verify", () => {
  it.effect("returns the upload with typed claims for a posted ref", () =>
    Effect.gen(function* verifyPosted() {
      const { router, upload } = setup();
      const done = yield* upload("avatar");

      const file = yield* promised(router.files.avatar.verify, form(done.ref));

      expectTypeOf(file.claims).toEqualTypeOf<{ userId: string }>();
      expect({ ...file, delete: null }).toStrictEqual({
        claims: { userId: "u1" },
        delete: null,
        id: done.id,
        key: `avatars/u1/${done.id}.png`,
        size: 12,
        type: "image/png",
        url: `/files/avatars/u1/${done.id}.png`,
      });
    })
  );

  const cases: readonly (readonly [
    keyof typeof refMessages,
    (done: { readonly key: string; readonly ref: string }) => FormValue | null,
  ])[] = [
    ["missing", () => null],
    ["missing", () => ""],
    ["invalid", (done) => done.key],
    ["invalid", (done) => new File([done.ref], "ref.txt")],
    ["wrong_route", (done) => done.ref],
    ["expired", (done) => done.ref],
  ];

  it.effect.each(cases)(
    "rejects with %s through verify and verifyAll",
    ([code, value]) =>
      Effect.gen(function* rejectRef() {
        const { router, upload } = setup();

        const done = yield* upload(
          code === "wrong_route" ? "attachments" : "avatar"
        );

        const files = router.files.avatar;

        if (code === "expired") {
          skipAhead(61 * 60 * 1000);
        }

        const expected = new RefError(code, refMessages[code]);
        const posted = value(done);

        expect(yield* refused(files.verify, posted)).toStrictEqual(expected);
        expect(
          yield* refused(files.verifyAll, posted === null ? [] : [posted], {
            max: 10,
            min: 1,
          })
        ).toStrictEqual(
          posted === null
            ? new RefError(
                "count",
                "Post at least 1 upload refs, and 0 were posted."
              )
            : expected
        );
      })
  );

  it.effect("rejects eleven refs with count before it verifies any", () =>
    Effect.gen(function* tooMany() {
      const { router, upload } = setup();
      const done = yield* upload("avatar");

      const error = yield* refused(
        router.files.avatar.verifyAll,
        Array.from({ length: 11 }, () => done.ref),
        { max: 10 }
      );

      expect(error).toStrictEqual(
        new RefError(
          "count",
          "Post at most 10 upload refs, and 11 were posted."
        )
      );
    })
  );

  it.effect("verifies every ref in order", () =>
    Effect.gen(function* inOrder() {
      const { router, upload } = setup();
      const first = yield* upload("attachments");
      const second = yield* upload("attachments");

      const files = yield* promised(
        router.files.attachments.verifyAll,
        [second.ref, first.ref],
        {
          max: 10,
        }
      );

      expect(files.map((file) => file.id)).toStrictEqual([second.id, first.id]);
    })
  );

  it.effect("rejects the ref of a deleted object as invalid", () =>
    Effect.gen(function* deleted() {
      const { router, upload } = setup();
      const done = yield* upload("avatar");
      const file = yield* promised(router.files.avatar.verify, done.ref);

      yield* promised(file.delete);

      expect(yield* promised(router.files.avatar.head, done.key)).toBeNull();
      expect(
        yield* refused(router.files.avatar.verify, done.ref)
      ).toStrictEqual(new RefError("invalid", refMessages.invalid));
    })
  );

  it.effect("rejects the ref when a foreign object replaced the upload", () =>
    Effect.gen(function* replaced() {
      const { router, storage, upload } = setup();
      const done = yield* upload("avatar");

      yield* removeObject(storage, done.key);
      yield* storeObject(storage, done.key, "foreign");

      expect(yield* promised(router.files.avatar.head, done.key)).toStrictEqual(
        {
          size: 12,
          type: "image/png",
        }
      );
      expect(
        yield* refused(router.files.avatar.verify, done.ref)
      ).toStrictEqual(new RefError("invalid", refMessages.invalid));
    })
  );
});

describe("files.<route>.put", () => {
  it.effect("stores a Response body and head reports it", () =>
    Effect.gen(function* putResponse() {
      const { router } = setup();

      const stored = yield* promised(
        router.files.avatar.put,
        "imports/logo.png",
        new Response(Stream.toReadableStream(Stream.make(png))),
        { type: "image/png" }
      );

      expect(stored).toStrictEqual({
        key: "imports/logo.png",
        size: 12,
        type: "image/png",
        url: "/files/imports/logo.png",
      });
      expect(
        yield* promised(router.files.avatar.head, "imports/logo.png")
      ).toStrictEqual({
        size: 12,
        type: "image/png",
      });
    })
  );

  it.effect("rejects HTML declared as image/png with invalid_type", () =>
    Effect.gen(function* sniffed() {
      const { router } = setup();

      const error = yield* refused(
        router.files.avatar.put,
        "imports/page.png",
        new TextEncoder().encode("<!doctype html><script>alert(1)</script>"),
        { type: "image/png" }
      );

      expect(error).toStrictEqual(
        new PuppyError(
          "invalid_type",
          "The file content is not image/png. Upload a real image/png file."
        )
      );
      expect(
        yield* promised(router.files.avatar.head, "imports/page.png")
      ).toBeNull();
    })
  );

  it.effect("buffers a stream of unknown length under the route cap", () =>
    Effect.gen(function* overCap() {
      const { router } = setup();
      const oversize = new Uint8Array(1_000_001);

      oversize.set(png);

      const error = yield* refused(
        router.files.avatar.put,
        "imports/big.png",
        Stream.toReadableStream(Stream.make(oversize)),
        { type: "image/png" }
      );

      expect(error).toMatchObject({ code: "too_large", field: "body" });
      expect(
        yield* promised(router.files.avatar.head, "imports/big.png")
      ).toBeNull();
    })
  );

  it.effect(
    "applies the key rules and keeps a deleted upload's key reserved",
    () =>
      Effect.gen(function* keyRules() {
        const { router, upload } = setup();
        const done = yield* upload("avatar");

        yield* promised(router.files.avatar.delete, done.key);

        const reservedKey = yield* refused(
          router.files.avatar.put,
          done.key,
          png,
          {
            type: "image/png",
          }
        );

        const receiptKey = yield* refused(
          router.files.avatar.put,
          ".puppy/receipts/x.json",
          png,
          {
            type: "image/png",
          }
        );

        expect(reservedKey).toStrictEqual(
          new PuppyError(
            "bad_input",
            `An object already exists at "${done.key}". Choose another key.`,
            { field: "key" }
          )
        );
        expect(reservedKey).toMatchObject({ field: "key" });
        expect(receiptKey).toMatchObject({ code: "bad_input", field: "key" });
      })
  );

  it.effect("rejects a put on a taken key and keeps the first object", () =>
    Effect.gen(function* takenKey() {
      const { router } = setup();

      yield* promised(router.files.avatar.put, "imports/logo.png", png, {
        type: "image/png",
      });

      const error = yield* refused(
        router.files.avatar.put,
        "imports/logo.png",
        new Blob([png, png]),
        { type: "image/png" }
      );

      expect(error).toStrictEqual(
        new PuppyError(
          "bad_input",
          'An object already exists at "imports/logo.png". Choose another key.',
          { field: "key" }
        )
      );
      expect(error).toMatchObject({ code: "bad_input", field: "key" });
      expect(
        yield* promised(router.files.avatar.head, "imports/logo.png")
      ).toStrictEqual({ size: png.byteLength, type: "image/png" });
    })
  );
});

describe("files.<route>.url", () => {
  it.effect("returns null on private memory storage", () =>
    Effect.gen(function* privateUrl() {
      const { router } = setup();

      yield* promised(router.files.private.put, "secret.png", new Blob([png]), {
        type: "image/png",
      });

      expect(
        yield* promised(router.files.private.url, "secret.png", {
          expiresIn: "5m",
        })
      ).toBeNull();
      expect(yield* promised(router.files.avatar.url, "a/b.png")).toBe(
        "/files/a/b.png"
      );
    })
  );
});
