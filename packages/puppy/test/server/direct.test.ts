// @effect-diagnostics-next-line nodeBuiltinImport:off -- the client-driven tests reach the fake bucket over real Node HTTP, so the Content-Length is the one fetch sends
import { createServer } from "node:http";

import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import { createClient } from "puppy/client";
import { toNodeHandler } from "puppy/node";
import { createPuppy } from "puppy/server";
import type { PresignedUpload, Storage } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";
import { vi } from "vitest";

import { InvalidStorageResult } from "../../src/server/failures.js";
import { fetchEffect } from "../../src/server/http.js";
import { coreRouter } from "../../src/server/route.js";
import {
  Hmac,
  storagePort,
  webCryptoLayer,
} from "../../src/server/services.js";
import { fetchWeb, listen, nodeListener } from "../adapters/fixtures.js";
import { presigningStorage } from "./bucket.js";
import type { Exchange } from "./fixtures.js";
import {
  authorizeRequest,
  declared,
  endpoint,
  granted,
  headOf,
  jpeg,
  objectKey,
  origin,
  png,
  probeStorage,
  putRequest,
  readResponse,
  secret,
  send,
  storeObject,
} from "./fixtures.js";

interface Ctx {
  readonly user: string | null;
}

const bucketOrigin = "http://bucket.test";

const asUser = () => ({ user: "u1" });

const grantedDirect = Schema.decodeUnknownSync(
  Schema.Struct({
    files: Schema.Tuple([
      Schema.Struct({
        id: Schema.String,
        target: Schema.Struct({
          headers: Schema.Record(Schema.String, Schema.String),
          url: Schema.String,
        }),
        token: Schema.String,
      }),
    ]),
  })
);

const completeRequest = (token: string, body: string | null = null) =>
  new Request(`${endpoint}?route=avatar&action=complete`, {
    body,
    headers: { origin, "x-puppy-token": token },
    method: "POST",
  });

const setupWith = (context: Context.Context<never>) => {
  const storage = memoryStorage({ publicUrl: "/files" });
  const place = { origin: bucketOrigin };

  const bucket = presigningStorage(storage, {
    context,
    origin: () => place.origin,
  });

  const probe = probeStorage(bucket.storage);
  const counts = { uploaded: 0 };

  const p = createPuppy<Ctx>({ secret, storage: probe.storage });

  const router = p.router({
    avatar: p.route({
      accept: ["image/png"],
      authorize: ({ context: { user } }) => ({ userId: user }),
      key: ({ file }) => `avatars/${file.id}${file.ext}`,
      maxSize: "1MB",
      onUploaded: ({ request }) => {
        counts.uploaded += 1;

        return { call: counts.uploaded, method: request.method };
      },
    }),
    plain: p.route({
      accept: ["image/png"],
      authorize: () => ({}),
      storage: { ...memoryStorage(), id: "plain" },
    }),
  });

  const exchange = (request: Request) =>
    fetchEffect(coreRouter(router), request, Effect.succeed(asUser())).pipe(
      Effect.flatMap(readResponse),
      Effect.provide(webCryptoLayer(globalThis.crypto))
    );

  const grant = (route = "avatar") =>
    exchange(
      authorizeRequest(route, JSON.stringify({ files: [declared()] }))
    ).pipe(Effect.map(({ body }) => granted(body).files[0]));

  const grantDirect = () =>
    exchange(
      authorizeRequest("avatar", JSON.stringify({ files: [declared()] }))
    ).pipe(
      Effect.map(({ body }) => {
        const [file] = grantedDirect(body).files;

        return { ...file, key: `avatars/${file.id}.png` };
      })
    );

  const bucketPut = (file: {
    readonly target: {
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
    };
  }) =>
    Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the bucket's Promise to Effect
      () =>
        bucket.handle(
          new Request(file.target.url, {
            body: new Uint8Array(png),
            headers: {
              ...file.target.headers,
              "content-length": String(png.byteLength),
            },
            method: "PUT",
          })
        )
    );

  const serveBucket = listen(() =>
    createServer(
      nodeListener(
        toNodeHandler(
          // oxlint-disable-next-line typescript/promise-function-async -- the node adapter only calls fetch, so the bucket's Promise stands in for the router's
          { ...router, fetch: (request: Request) => bucket.handle(request) },
          { context: asUser }
        )
      )
    )
  ).pipe(
    Effect.tap(({ url }) =>
      Effect.sync(() => {
        place.origin = url;
      })
    )
  );

  return {
    bucket,
    bucketPut,
    counts,
    exchange,
    grant,
    grantDirect,
    probe,
    router,
    serveBucket,
    storage,
  };
};

const setup = Effect.map(Effect.context(), setupWith);

const authorizeWith = (storage: Storage) => {
  const p = createPuppy<Ctx>({ secret, storage });

  const router = p.router({
    avatar: p.route({
      accept: ["image/png"],
      authorize: () => ({}),
      key: () => "avatars/me.png",
    }),
  });

  return send(
    router,
    authorizeRequest("avatar", JSON.stringify({ files: [declared()] })),
    asUser
  );
};

const targetUrl = (response: Exchange) =>
  granted(response.body).files[0].target.url.replace(/\?.*$/u, "");

describe("direct uploads", () => {
  it.effect(
    "uploads through the client to the bucket and runs onUploaded with the complete POST",
    () =>
      Effect.gen(function* directUpload() {
        const { counts, probe, router, serveBucket, storage } = yield* setup;

        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the stub only hands the bucket's or the router's Promise to the client
        const fetch = (request: Request) =>
          request.url.startsWith(endpoint)
            ? router.fetch(request, { context: asUser })
            : fetchWeb(request);

        vi.stubGlobal("fetch", fetch);

        yield* serveBucket;

        const upload = createClient<typeof router>({ url: endpoint });

        const result = yield* Effect.promise(
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the one-shot upload's Promise to Effect
          () =>
            upload.avatar.upload([
              new File([new Uint8Array(png)], "me.png", { type: "image/png" }),
            ])
        );

        const [done] = result.completed;
        const key = done?.key ?? "";

        expect(result.failed).toEqual([]);
        expect(result.error).toBeNull();
        expect(done).toMatchObject({
          result: { call: 1, method: "POST" },
          status: "complete",
          url: `/files/${key}`,
        });
        expect(key).toMatch(/^avatars\/.+\.png$/u);
        expect(
          probe.calls.filter(
            (call) => call.startsWith("put ") && objectKey(call.slice(4))
          )
        ).toEqual([]);
        expect(yield* headOf(storage, key)).toEqual({
          size: 12,
          type: "image/png",
          uploadId: key.slice("avatars/".length, -".png".length),
        });
        expect(counts.uploaded).toBe(1);
      })
  );

  it.effect(
    "keeps the direct token and its presigned URL valid for an hour",
    () =>
      Effect.gen(function* tokenLife() {
        const { bucketPut, exchange, grantDirect } = yield* setup;
        const file = yield* grantDirect();

        yield* TestClock.adjust("59 minutes");

        const stored = yield* bucketPut(file);
        const inTime = yield* exchange(completeRequest(file.token));

        yield* TestClock.adjust("2 minutes");

        const late = yield* exchange(completeRequest(file.token));

        expect([stored.status, inTime.status, late.status]).toEqual([
          200, 200, 401,
        ]);
        expect(late.body).toMatchObject({ code: "expired" });
      })
  );

  it.effect(
    "presigns for the token's remaining lifetime when signing takes time",
    () =>
      Effect.gen(function* slowSigning() {
        const lifetimes: number[] = [];

        const p = createPuppy<Ctx>({
          secret,
          storage: {
            ...memoryStorage(),
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and Storage.presign answers with a Promise
            presign: (key, { expiresIn }) => {
              lifetimes.push(expiresIn);

              return Promise.resolve({
                headers: {},
                method: "PUT",
                url: `https://bucket.example/${key}`,
              });
            },
          },
        });

        const router = p.router({
          avatar: p.route({ accept: ["image/png"], authorize: () => ({}) }),
        });

        const response = yield* fetchEffect(
          coreRouter(router),
          authorizeRequest("avatar", JSON.stringify({ files: [declared()] })),
          Effect.succeed(asUser())
        ).pipe(
          Effect.provideServiceEffect(
            Hmac,
            Effect.map(Effect.service(Hmac), (hmac) => ({
              ...hmac,
              sign: (key: string, message: Uint8Array<ArrayBuffer>) =>
                hmac
                  .sign(key, message)
                  .pipe(Effect.tap(() => TestClock.adjust("1100 millis"))),
            }))
          ),
          Effect.provide(webCryptoLayer(globalThis.crypto))
        );

        expect(response.status).toBe(200);
        expect(lifetimes).toStrictEqual([3598]);
      })
  );
});

const refusal = (code: string, status: number, message: string) => ({
  body: { code, data: { message }, message, retryable: false },
  status,
});

describe("the complete action", () => {
  it.effect.each([
    [
      "a complete before the bytes reach the bucket",
      "avatar",
      (token: string) => completeRequest(token),
      refusal(
        "bad_input",
        400,
        "Nothing has reached the presigned URL for this upload yet. PUT the bytes to the presigned URL first, then post complete again."
      ),
    ],
    [
      "a complete with a body",
      "avatar",
      (token: string) => completeRequest(token, "{}"),
      refusal(
        "bad_input",
        400,
        "The complete request takes no body. POST ?route=<name>&action=complete with the token header and an empty body."
      ),
    ],
    [
      "a complete without an Origin",
      "avatar",
      (token: string) =>
        new Request(`${endpoint}?route=avatar&action=complete`, {
          headers: { "x-puppy-token": token },
          method: "POST",
        }),
      refusal(
        "forbidden",
        403,
        "The request origin (none) is not allowed. Send uploads from the page's own origin, or list the origin in cors.origins."
      ),
    ],
    [
      "a direct token at the handler PUT",
      "avatar",
      (token: string) => putRequest(`${endpoint}?route=avatar`, token, png),
      refusal(
        "forbidden",
        403,
        "The upload token is for a direct upload. PUT the bytes to the presigned URL the authorize response returned, then POST ?route=<name>&action=complete with this token."
      ),
    ],
    [
      "a handler token at complete",
      "plain",
      (token: string) =>
        new Request(`${endpoint}?action=complete&route=plain`, {
          headers: { origin, "x-puppy-token": token },
          method: "POST",
        }),
      refusal(
        "forbidden",
        403,
        "The upload token is for an upload through the upload endpoint. PUT the bytes to the upload endpoint with this token in the x-puppy-token header instead of posting complete."
      ),
    ],
  ] as const)("refuses %s", ([, route, request, expected]) =>
    Effect.gen(function* refused() {
      const { counts, exchange, grant } = yield* setup;
      const file = yield* grant(route);

      const response = yield* exchange(request(file.token));

      expect({ body: response.body, status: response.status }).toEqual(
        expected
      );
      expect(counts.uploaded).toBe(0);
    })
  );

  it.effect.each([
    [
      "size, one byte over",
      Uint8Array.of(...png, 0),
      "image/png",
      413,
      "too_large",
    ],
    [
      "size, one byte under",
      png.subarray(0, 11),
      "image/png",
      400,
      "bad_input",
    ],
    ["type", png, "image/jpeg", 415, "invalid_type"],
    ["content", jpeg, "image/png", 415, "invalid_type"],
  ] as const)(
    "rejects a %s mismatch for good, keeps the object and never runs the hook",
    ([, bytes, type, status, code]) =>
      Effect.gen(function* mismatch() {
        const { counts, exchange, grantDirect, storage } = yield* setup;
        const file = yield* grantDirect();

        yield* storeObject(storage, file.key, file.id, bytes, type);

        const response = yield* exchange(completeRequest(file.token));

        expect(response.status).toBe(status);
        expect(response.body).toMatchObject({ code });
        expect(yield* headOf(storage, file.key)).toEqual({
          size: bytes.byteLength,
          type,
          uploadId: file.id,
        });

        yield* storeObject(storage, file.key, file.id, png, "image/png", false);

        const again = yield* exchange(completeRequest(file.token));

        expect(again.status).toBe(status);
        expect(again.body).toMatchObject({ code });
        expect(counts.uploaded).toBe(0);
      })
  );
});

const forbidden = (name: string) =>
  `presign returned the header "${name}", which a browser cannot send to the bucket. Sign it into the URL instead, and return only the headers the client must send with the PUT.\n  at ["headers"]`;

describe("presign", () => {
  it.effect(
    "fails authorize as a retryable server error and reserves nothing when it rejects",
    () =>
      Effect.gen(function* presignRecovers() {
        const bucket = presigningStorage(memoryStorage(), {
          origin: () => bucketOrigin,
        });

        const calls = { presign: 0 };

        const storage: Storage = {
          ...bucket.storage,
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this storage models an SDK whose first Promise rejects
          presign: (key, options) => {
            calls.presign += 1;

            return calls.presign === 1
              ? Promise.reject(new Error("the SDK is down"))
              : (bucket.storage.presign?.(key, options) ??
                  Promise.reject(new Error("the bucket cannot presign")));
          },
        };

        const first = yield* authorizeWith(storage);
        const second = yield* authorizeWith(storage);

        expect([first.status, second.status]).toEqual([500, 200]);
        expect(first.body).toEqual({
          code: "server",
          message: "The upload failed on the server. Try again.",
          retryable: true,
        });
        expect(targetUrl(second)).toBe(`${bucketOrigin}/bucket/avatars/me.png`);
      })
  );

  it.effect("is called on a class instance with the storage as this", () =>
    Effect.gen(function* classStorage() {
      class SignedHost {
        readonly host = "signed.example";

        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and Storage.presign answers with a Promise
        presign(key: string): Promise<PresignedUpload> {
          return Promise.resolve({
            headers: {},
            method: "PUT",
            url: `https://${this.host}/${key}`,
          });
        }
      }

      const response = yield* authorizeWith(
        Object.assign(new SignedHost(), memoryStorage())
      );

      expect(targetUrl(response)).toBe("https://signed.example/avatars/me.png");
    })
  );

  it.effect.each([
    [
      "a relative URL",
      { url: "/bucket/key" },
      'presign returned the url "/bucket/key", which is not an absolute http(s) URL. Return the full presigned URL, such as "https://bucket.example.com/key?X-Amz-Signature=...".\n  at ["url"]',
    ],
    [
      "a URL with credentials",
      { url: "https://user:secret@bucket.example/key?sig=1" },
      'presign returned a url for bucket.example with a username or password in it, which fetch refuses to send. Sign the credentials into the query string instead.\n  at ["url"]',
    ],
    ["a POST method", { method: "POST" }, 'Expected "PUT"\n  at ["method"]'],
    ...[
      "x-puppy-token",
      "Content-Length",
      "User-Agent",
      "X-HTTP-Method",
      "X-HTTP-Method-Override",
      "X-Method-Override",
    ].map(
      (name) =>
        [
          `the header ${name}`,
          { headers: { [name]: "PUT" } },
          forbidden(name),
        ] as const
    ),
  ] as const)(
    "rejects %s as an invalid storage result",
    ([, overrides, reason]) =>
      Effect.gen(function* invalidPresign() {
        const presigned = {
          headers: { "content-type": "image/png" },
          method: "PUT",
          url: "https://bucket.example/key?sig=1",
          ...overrides,
        };

        const presign = Option.getOrThrow(
          storagePort({
            ...memoryStorage(),
            // SAFETY: the test models a storage that breaks the presign contract, which the port must catch at runtime.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/promise-function-async -- a contract-breaking storage cannot be typed as one that keeps it, and the Effect diagnostics forbid async functions
            presign: () => Promise.resolve(presigned as PresignedUpload),
          }).presign
        );

        const exit = yield* Effect.exit(
          presign("key", {
            expiresIn: 600,
            size: 12,
            type: "image/png",
            uploadId: "id",
          })
        );

        const defect = Exit.isFailure(exit) ? Cause.squash(exit.cause) : null;

        expect(defect).toBeInstanceOf(InvalidStorageResult);
        expect(defect).toMatchObject({ operation: "presign", reason });
      })
  );
});
