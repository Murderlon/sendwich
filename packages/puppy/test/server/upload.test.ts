import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import { createPuppy, PuppyError, publicAccess } from "puppy/server";
import type { Storage } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";

import { toPromise } from "../../src/server/edge.js";
import { RefRejected } from "../../src/server/failures.js";
import { fetchEffect } from "../../src/server/http.js";
import { coreRouter } from "../../src/server/route.js";
import { webCryptoLayer } from "../../src/server/services.js";
import { openRef } from "../../src/server/tickets.js";
import {
  authorizeRequest,
  declared,
  endpoint,
  jpeg,
  objectKey,
  origin,
  png,
  probeStorage,
  putRequest,
  readResponse,
  secret,
  send,
} from "./fixtures.js";

interface Context {
  readonly user: string | null;
}

const layer = webCryptoLayer(globalThis.crypto);

const authorized = Schema.decodeUnknownSync(
  Schema.Struct({
    files: Schema.Tuple([
      Schema.Struct({
        id: Schema.String,
        target: Schema.Struct({ url: Schema.String }),
        token: Schema.String,
      }),
    ]),
  })
);

const completed = Schema.decodeUnknownSync(
  Schema.Struct({ key: Schema.String, ref: Schema.String })
);

const setup = (storage: Storage = memoryStorage({ mount: "/files" })) => {
  const probe = probeStorage(storage);
  const counts = { authorize: 0, context: 0, uploaded: 0 };

  const build = () => {
    const p = createPuppy<Context>()({ secret, storage: probe.storage });

    return p.router({
      avatar: p
        .route({ accept: ["image/png"], maxSize: "1MB" })
        .authorize(({ ctx }) => {
          counts.authorize += 1;

          if (ctx.user === null) {
            throw new PuppyError("forbidden", "Sign in to change your avatar");
          }

          return { userId: ctx.user };
        })
        .key(
          ({ claims, file }) => `avatars/${claims.userId}/${file.id}${file.ext}`
        )
        .onUploaded(() => {
          counts.uploaded += 1;

          return { call: counts.uploaded };
        }),
      fixed: p
        .route({ accept: ["image/png"] })
        .authorize(publicAccess)
        .key(() => "shared/logo.png"),
    });
  };

  const router = build();

  const context = (user: string | null) => () => {
    counts.context += 1;

    return { user };
  };

  const call = (
    request: Request,
    user: string | null = "u1",
    target = router
  ) => send(target, request, context(user));

  const grant = (route = "avatar", size = png.byteLength) =>
    call(
      authorizeRequest(route, JSON.stringify({ files: [declared(size)] }))
    ).pipe(
      Effect.map(({ body }) => {
        const [file] = authorized(body).files;

        return file;
      })
    );

  return { build, call, counts, grant, probe, router, storage };
};

describe("router.fetch routing", () => {
  it.effect.each([
    ["GET", "?route=avatar", 404],
    ["POST", "?route=avatar&action=complete", 404],
    ["POST", "?route=nope", 404],
    ["PUT", "", 404],
    ["DELETE", "?route=avatar", 405],
  ] as const)(
    "answers %s %s with %i before context runs",
    ([method, query, status]) =>
      Effect.gen(function* routeRequest() {
        const { call, counts } = setup();

        const response = yield* call(
          new Request(`${endpoint}${query}`, { headers: { origin }, method })
        );

        expect(response.status).toBe(status);
        expect(response.body).toMatchObject({
          code: "bad_input",
          retryable: false,
        });
        expect(counts.context).toBe(0);
      })
  );

  it.effect("names the routes in a 404 and the methods in a 405", () =>
    Effect.gen(function* explainRejection() {
      const { call } = setup();

      const missing = yield* call(
        new Request(`${endpoint}?route=nope`, { method: "POST" })
      );

      const method = yield* call(
        new Request(`${endpoint}?route=avatar`, { method: "DELETE" })
      );

      const routes =
        "A POST to the upload endpoint takes exactly ?route=<name> with a route name. Routes: avatar, fixed.";

      expect(missing.body).toEqual({
        code: "bad_input",
        data: { message: routes },
        message: routes,
        retryable: false,
      });
      expect(method.headers.get("allow")).toBe("GET, HEAD, POST, PUT, OPTIONS");
    })
  );

  it.effect("serves the route config with an ETag and answers 304", () =>
    Effect.gen(function* serveConfig() {
      const { call, counts } = setup();

      const first = yield* call(new Request(endpoint));
      const etag = first.headers.get("etag") ?? "";

      const again = yield* call(
        new Request(endpoint, { headers: { "if-none-match": etag } })
      );

      expect(first.status).toBe(200);
      expect(first.headers.get("cache-control")).toBe("no-cache");
      expect(first.body).toEqual({
        avatar: {
          accept: [{ maxSize: 1_000_000, pattern: "image/png" }],
          inputRequired: false,
          maxFiles: 1,
        },
        fixed: {
          accept: [{ maxSize: 4_000_000, pattern: "image/png" }],
          inputRequired: false,
          maxFiles: 1,
        },
      });
      expect(again.status).toBe(304);
      expect(counts.context).toBe(0);
    })
  );
});

describe("authorize", () => {
  it.effect(
    "runs context and authorize once and returns a handler target",
    () =>
      Effect.gen(function* authorizeOne() {
        const { call, counts } = setup();

        const response = yield* call(
          authorizeRequest("avatar", JSON.stringify({ files: [declared()] }))
        );

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({
          files: [
            {
              target: {
                kind: "handler",
                method: "PUT",
                url: "/api/upload?route=avatar",
              },
            },
          ],
        });
        expect(counts).toEqual({ authorize: 1, context: 1, uploaded: 0 });
      })
  );

  it.effect.each([
    ["no Origin", {}],
    ["a foreign Origin", { origin: "http://evil.example" }],
  ] as const)("refuses %s before context runs", ([, headers]) =>
    Effect.gen(function* refuseOrigin() {
      const { call, counts } = setup();

      const response = yield* call(
        authorizeRequest("avatar", JSON.stringify({ files: [declared()] }), {
          ...headers,
        })
      );

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ code: "forbidden" });
      expect(counts.context).toBe(0);
    })
  );

  it.effect("returns the exact message authorize throws", () =>
    Effect.gen(function* forbidden() {
      const { call } = setup();

      const response = yield* call(
        authorizeRequest("avatar", JSON.stringify({ files: [declared()] })),
        null
      );

      expect(response.status).toBe(403);
      expect(response.body).toEqual({
        code: "forbidden",
        data: { message: "Sign in to change your avatar" },
        message: "Sign in to change your avatar",
        retryable: false,
      });
    })
  );

  it.effect("checks the declared type and size against the route", () =>
    Effect.gen(function* recheck() {
      const { call, counts } = setup();

      const type = yield* call(
        authorizeRequest(
          "avatar",
          JSON.stringify({ files: [declared(12, "image/jpeg")] })
        )
      );

      const size = yield* call(
        authorizeRequest(
          "avatar",
          JSON.stringify({ files: [declared(1_000_001)] })
        )
      );

      expect(type.status).toBe(415);
      expect(type.body).toMatchObject({ code: "invalid_type" });
      expect(size.status).toBe(413);
      expect(size.body).toMatchObject({ code: "too_large" });
      expect(counts.context).toBe(0);
    })
  );

  it.effect(
    "refuses an authorize body over 1,000,000 bytes before context",
    () =>
      Effect.gen(function* oversizedBody() {
        const { call, counts } = setup();
        const meta = { note: "x".repeat(1_000_000) };

        const response = yield* call(
          authorizeRequest(
            "avatar",
            JSON.stringify({ files: [{ ...declared(), meta }] })
          )
        );

        const message =
          "The authorize request body is larger than 1000000 bytes. Send fewer files or smaller meta in one batch.";

        expect(response.status).toBe(400);
        expect(response.body).toEqual({
          code: "bad_input",
          data: { message },
          message,
          retryable: false,
        });
        expect(counts.context).toBe(0);
      })
  );

  it.effect("refuses a key held by an outside object and leaves it alone", () =>
    Effect.gen(function* outsideObject() {
      const storage = memoryStorage();
      const { call } = setup(storage);

      yield* Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to Effect
        () =>
          storage.put(
            "shared/logo.png",
            new Blob([new Uint8Array(png)]).stream(),
            {
              ifAbsent: true,
              signal: new AbortController().signal,
              size: png.byteLength,
              type: "image/png",
              uploadId: "outside",
            }
          )
      );

      const response = yield* call(
        authorizeRequest("fixed", JSON.stringify({ files: [declared()] }))
      );

      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        code: "server",
        message:
          'The key "shared/logo.png" already belongs to another upload or object. Include file.id in the key that the route\'s key() returns, so every upload gets its own key.',
        retryable: false,
      });
      expect(
        yield* Effect.promise(
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to Effect
          () => storage.head("shared/logo.png")
        )
      ).toEqual({ size: 12, type: "image/png", uploadId: "outside" });
    })
  );

  it.effect("refuses a second grant for a key another grant reserved", () =>
    Effect.gen(function* reservedKey() {
      const { grant, call } = setup();

      yield* grant("fixed");

      const second = yield* call(
        authorizeRequest("fixed", JSON.stringify({ files: [declared()] }))
      );

      expect(second.status).toBe(500);
      expect(second.body).toMatchObject({ code: "server" });
    })
  );
});

describe("handler PUT", () => {
  it.effect("stores a PNG sent in one-byte chunks", () =>
    Effect.gen(function* oneByteChunks() {
      const { call, grant } = setup();
      const file = yield* grant();

      const response = yield* call(
        putRequest(
          file.target.url,
          file.token,
          ...[...png].map((byte) => Uint8Array.of(byte))
        )
      );

      expect(response.status).toBe(200);
      expect(Object.keys(response.body ?? {}).toSorted()).toEqual([
        "id",
        "key",
        "ref",
        "result",
        "url",
      ]);
      expect(response.body).toMatchObject({
        id: file.id,
        key: `avatars/u1/${file.id}.png`,
        result: { call: 1 },
        url: `/files/avatars/u1/${file.id}.png`,
      });
    })
  );

  it.effect("refuses JPEG bytes declared as PNG before put", () =>
    Effect.gen(function* sniffFirst() {
      const { call, grant, probe } = setup();
      const file = yield* grant();

      const response = yield* call(
        putRequest(file.target.url, file.token, jpeg)
      );

      expect(response.status).toBe(415);
      expect(response.body).toEqual({
        code: "invalid_type",
        message:
          "The file content is not image/png. Upload a real image/png file.",
        retryable: false,
      });
      expect(probe.puts.filter(objectKey)).toEqual([]);
    })
  );

  it.effect.each([
    ["one byte over", Uint8Array.of(...png, 0), 413, "too_large"],
    ["one byte under", png.subarray(0, 11), 400, "bad_input"],
  ] as const)(
    "refuses a body %s and stores nothing",
    ([, body, status, code]) =>
      Effect.gen(function* exactSize() {
        const { call, grant, storage } = setup();
        const file = yield* grant();
        const key = `avatars/u1/${file.id}.png`;

        const response = yield* call(
          putRequest(file.target.url, file.token, body)
        );

        expect(response.status).toBe(status);
        expect(response.body).toMatchObject({ code });
        expect(
          yield* Effect.promise(
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to Effect
            () => storage.head(key)
          )
        ).toBeNull();
      })
  );

  it.effect.each([
    ["before the first byte", [], 1, 0],
    ["after the first chunk", [png], 2, 1],
  ] as const)(
    "answers too_large with a BODY_SIZE_LIMIT hint and publishes nothing when the host refuses the body %s",
    ([, chunks, reads, attempts]) =>
      Effect.gen(function* hostLimit() {
        const { call, grant, probe, storage } = setup();
        const file = yield* grant();
        const pending = [...chunks];
        let pulls = 0;

        const refused = Object.assign(
          new Error("Content-length of 69 exceeds limit of 10 bytes."),
          { status: 413 }
        );

        const response = yield* call(
          new Request(new URL(file.target.url, origin), {
            body: new ReadableStream({
              pull: (controller) => {
                pulls += 1;
                const chunk = pending.shift();

                if (chunk === undefined) {
                  controller.error(refused);
                } else {
                  controller.enqueue(chunk);
                }
              },
            }),
            duplex: "half",
            headers: { origin, "x-puppy-token": file.token },
            method: "PUT",
          })
        );

        expect(response.status).toBe(413);
        expect(response.body).toEqual({
          code: "too_large",
          hint: "BODY_SIZE_LIMIT",
          message:
            "The server framework stopped the upload body at its size limit: Content-length of 69 exceeds limit of 10 bytes. Raise the framework's body size limit, such as BODY_SIZE_LIMIT for SvelteKit's adapter-node, which defaults to 512K.",
          retryable: false,
        });
        expect([pulls, probe.puts.filter(objectKey).length]).toEqual([
          reads,
          attempts,
        ]);
        expect(
          yield* Effect.promise(
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to Effect
            () => storage.head(`avatars/u1/${file.id}.png`)
          )
        ).toBeNull();
      })
  );

  it.effect("refuses a token on another route or from a foreign Origin", () =>
    Effect.gen(function* tokenBinding() {
      const { call, counts, grant } = setup();
      const file = yield* grant();

      const otherRoute = yield* call(
        putRequest(`${endpoint}?route=fixed`, file.token, png)
      );

      const foreign = yield* call(
        new Request(new URL(file.target.url, origin), {
          body: new Uint8Array(png),
          headers: {
            origin: "http://evil.example",
            "x-puppy-token": file.token,
          },
          method: "PUT",
        })
      );

      expect(otherRoute.status).toBe(403);
      expect(otherRoute.body).toMatchObject({
        code: "forbidden",
        message:
          "The upload token is not valid for this upload. Start the upload again.",
      });
      expect(foreign.status).toBe(403);
      expect(counts.uploaded).toBe(0);
    })
  );

  it.effect("keeps too_large when the storage replaces the stream error", () =>
    Effect.gen(function* faultWins() {
      const { call, grant, probe } = setup();
      const file = yield* grant();

      probe.wrapErrors();

      const response = yield* call(
        putRequest(file.target.url, file.token, png, Uint8Array.of(0))
      );

      expect(response.status).toBe(413);
      expect(response.body).toMatchObject({ code: "too_large" });
    })
  );

  it.effect("replays a repeat PUT with no writes and no second hook", () =>
    Effect.gen(function* replay() {
      const { build, call, counts, grant, probe } = setup();
      const file = yield* grant();

      const first = yield* call(putRequest(file.target.url, file.token, png));
      const writes = probe.puts.length;

      const again = yield* call(putRequest(file.target.url, file.token, png));

      const restarted = yield* call(
        putRequest(file.target.url, file.token, png),
        "u1",
        build()
      );

      expect(first.status).toBe(200);
      expect(again.body).toMatchObject({ id: file.id, result: { call: 1 } });
      expect(restarted.body).toMatchObject({
        id: file.id,
        result: { call: 1 },
      });
      expect(probe.puts.length).toBe(writes);
      expect(counts.uploaded).toBe(1);
    })
  );

  it.effect("signs a fresh ref on every replay", () =>
    Effect.gen(function* freshRef() {
      const { counts, router } = setup();
      const core = coreRouter(router);
      const context = Effect.succeed({ user: "u1" });

      const exchange = (request: Request) =>
        fetchEffect(core, request, context).pipe(Effect.flatMap(readResponse));

      const grantBody = yield* exchange(
        authorizeRequest("avatar", JSON.stringify({ files: [declared()] }))
      );

      const [file] = authorized(grantBody.body).files;

      const first = yield* exchange(
        putRequest(file.target.url, file.token, png)
      );

      yield* TestClock.adjust("9 minutes");

      const replay = yield* exchange(
        putRequest(file.target.url, file.token, png)
      );

      yield* TestClock.adjust("56 minutes");

      const firstRef = yield* openRef(core, completed(first.body).ref).pipe(
        Effect.flip
      );

      const replayRef = yield* openRef(core, completed(replay.body).ref);

      expect(firstRef).toEqual(new RefRejected({ code: "expired" }));
      expect(replayRef).toMatchObject({ id: file.id, route: "avatar" });
      expect(counts.uploaded).toBe(1);
    }).pipe(Effect.provide(layer))
  );
});

const uploader = () => ({ user: "u1" });

const hookFile = (id: string, url: string | null) => ({
  ext: ".png",
  id,
  key: `${id}.png`,
  meta: {},
  name: "me.png",
  size: 12,
  type: "image/png",
  url,
});

describe("route hooks", () => {
  it.effect(
    "hand onUploaded and onError the grant's claims, input and file",
    () =>
      Effect.gen(function* hookArguments() {
        const calls: unknown[] = [];

        const p = createPuppy<Context>()({
          secret,
          storage: memoryStorage({ mount: "/files" }),
        });

        const router = p.router({
          tickets: p
            .route({
              accept: ["image/png"],
              input: Schema.toStandardSchemaV1(
                Schema.Struct({ ticket: Schema.String })
              ),
            })
            .authorize(({ ctx }) => ({ userId: ctx.user }))
            .onUploaded(({ claims, file, input, request }) => {
              calls.push({
                claims,
                file,
                hook: "onUploaded",
                input,
                method: request.method,
              });
            })
            .onError(({ claims, error, file, input }) => {
              calls.push({
                claims,
                code: error.code,
                file,
                hook: "onError",
                input,
              });
            }),
        });

        const grant = () =>
          send(
            router,
            authorizeRequest(
              "tickets",
              JSON.stringify({ files: [declared()], input: { ticket: "T1" } })
            ),
            uploader
          ).pipe(
            Effect.map(({ body }) => {
              const [file] = authorized(body).files;

              return file;
            })
          );

        const stored = yield* grant();

        yield* send(
          router,
          putRequest(stored.target.url, stored.token, png),
          uploader
        );

        const refused = yield* grant();

        yield* send(
          router,
          putRequest(refused.target.url, refused.token, jpeg),
          uploader
        );

        expect(calls).toEqual([
          {
            claims: { userId: "u1" },
            file: hookFile(stored.id, `/files/${stored.id}.png`),
            hook: "onUploaded",
            input: { ticket: "T1" },
            method: "PUT",
          },
          {
            claims: { userId: "u1" },
            code: "invalid_type",
            file: hookFile(refused.id, null),
            hook: "onError",
            input: { ticket: "T1" },
          },
        ]);
      })
  );
});

describe("edge", () => {
  it.effect("turns a defect into a server PuppyError with the cause kept", () =>
    Effect.gen(function* defect() {
      const exit = yield* Effect.exit(
        Effect.promise(
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the edge's Promise to Effect
          () => toPromise(Effect.die(new TypeError("boom")), layer)
        )
      );

      const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : null;

      expect(error).toBeInstanceOf(PuppyError);
      expect(error).toMatchObject({
        cause: new TypeError("boom"),
        code: "server",
        message: "The upload failed on the server. Try again.",
      });
    })
  );
});
