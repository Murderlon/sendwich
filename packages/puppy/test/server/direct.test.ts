// @effect-diagnostics-next-line nodeBuiltinImport:off -- the client-driven tests reach the fake bucket over real Node HTTP, so the Content-Length is the one fetch sends
import { createServer } from "node:http";

import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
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
import { storagePort, webCryptoLayer } from "../../src/server/services.js";
import { fetchWeb, listen, nodeListener } from "../adapters/fixtures.js";
import { presigningStorage, uploadIdHeader } from "./bucket.js";
import {
  authorizeRequest,
  declared,
  endpoint,
  headOf,
  jpeg,
  objectKey,
  origin,
  png,
  probeStorage,
  putRequest,
  readJson,
  readResponse,
  secret,
  send,
  storeObject,
} from "./fixtures.js";

interface Context {
  readonly user: string | null;
}

const bucketOrigin = "http://bucket.test";

const layer = webCryptoLayer(globalThis.crypto);

const grantedDirect = Schema.decodeUnknownSync(
  Schema.Struct({
    files: Schema.Tuple([
      Schema.Struct({
        id: Schema.String,
        target: Schema.Struct({
          headers: Schema.Record(Schema.String, Schema.String),
          kind: Schema.Literal("direct"),
          method: Schema.Literal("PUT"),
          url: Schema.String,
        }),
        token: Schema.String,
      }),
    ]),
  })
);

const completedWith = Schema.Struct({
  result: Schema.Struct({ call: Schema.Finite, method: Schema.String }),
});

const verdictOf = Schema.Struct({
  code: Schema.optional(Schema.String),
  status: Schema.Literals(["stored", "rejected"]),
});

const completeKey = (id: string) => `.puppy/receipt-states/${id}/complete.json`;

const asUser = () => ({ user: "u1" });

interface Malformed {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
}

const presigned = (overrides: Partial<Malformed>): Storage => {
  const result: Malformed = {
    headers: { "content-type": "image/png" },
    method: "PUT",
    url: "https://bucket.example/key?sig=1",
    ...overrides,
  };

  return {
    ...memoryStorage(),
    // SAFETY: the test models a storage that breaks the presign contract, which the port must catch at runtime.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/promise-function-async -- a contract-breaking storage cannot be typed as one that keeps it, and the Effect diagnostics forbid async functions
    presign: () => Promise.resolve(result as PresignedUpload),
  };
};

const verdictKey = (id: string) => `.puppy/receipt-states/${id}/verdict.json`;

class HostBucket implements Storage {
  readonly id = "host-bucket";
  readonly host: string;
  readonly put: Storage["put"];
  readonly get: Storage["get"];
  readonly head: Storage["head"];
  readonly delete: Storage["delete"];
  readonly url: Storage["url"];

  constructor(host: string, inner: Storage = memoryStorage()) {
    this.host = host;
    this.put = inner.put;
    this.get = inner.get;
    this.head = inner.head;
    this.delete = inner.delete;
    this.url = inner.url;
  }

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and Storage.presign answers with a Promise
  presign(key: string): Promise<PresignedUpload> {
    return Promise.resolve({
      headers: {},
      method: "PUT",
      url: `https://${this.host}/${key}`,
    });
  }
}

const grantedTarget = Schema.decodeUnknownEffect(
  Schema.Struct({
    files: Schema.Tuple([
      Schema.Struct({ target: Schema.Struct({ url: Schema.String }) }),
    ]),
  })
);

const setup = (storage: Storage = memoryStorage({ publicUrl: "/files" })) => {
  const place = { origin: bucketOrigin };
  const bucket = presigningStorage(storage, { origin: () => place.origin });
  const probe = probeStorage(bucket.storage);
  const counts = { uploaded: 0 };

  const p = createPuppy<Context>({ secret, storage: probe.storage });

  const router = p.router({
    avatar: p.route({
      accept: ["image/png"],
      authorize: ({ context }) => ({ userId: context.user }),
      key: ({ file }) => `avatars/${file.id}${file.ext}`,
      maxSize: "1MB",
      onUploaded: ({ request }) => {
        counts.uploaded += 1;

        return { call: counts.uploaded, method: request.method };
      },
    }),
  });

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the stub only hands the bucket's or the router's Promise to the client
  const fetch = (request: Request) =>
    request.url.startsWith(`${place.origin}/`)
      ? fetchWeb(request)
      : router.fetch(request, { context: asUser });

  vi.stubGlobal("fetch", fetch);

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

  const call = (request: Request) => send(router, request, asUser);

  const grant = () =>
    call(
      authorizeRequest("avatar", JSON.stringify({ files: [declared()] }))
    ).pipe(
      Effect.map(({ body }) => {
        const [file] = grantedDirect(body).files;

        return { ...file, key: `avatars/${file.id}.png` };
      })
    );

  const bucketPut = (
    file: {
      readonly target: {
        readonly url: string;
        readonly headers: Readonly<Record<string, string>>;
      };
    },
    bytes: Uint8Array = png
  ) =>
    Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the bucket's Promise to Effect
      () =>
        bucket.handle(
          new Request(file.target.url, {
            body: new Uint8Array(bytes),
            headers: {
              ...file.target.headers,
              "content-length": String(bytes.byteLength),
            },
            method: "PUT",
          })
        )
    ).pipe(Effect.map(({ status }) => ({ status })));

  const complete = (token: string, body: string | null = null) =>
    call(
      new Request(`${endpoint}?route=avatar&action=complete`, {
        body,
        headers: { origin, "x-puppy-token": token },
        method: "POST",
      })
    );

  return {
    bucket,
    bucketPut,
    call,
    complete,
    counts,
    grant,
    probe,
    router,
    serveBucket,
    storage,
    upload: createClient<typeof router>({ url: endpoint }),
  };
};

describe("direct uploads end to end", () => {
  it.effect(
    "authorizes a direct target, PUTs to the bucket, completes and runs onUploaded with the complete POST",
    () =>
      Effect.gen(function* directUpload() {
        const { bucket, counts, probe, serveBucket, storage, upload } = setup();

        yield* serveBucket;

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
        expect(bucket.puts).toEqual([{ key, status: 200 }]);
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

  it.effect("drives the uploader through the bucket", () =>
    Effect.gen(function* viaUploader() {
      const { bucket, serveBucket, upload } = setup();

      yield* serveBucket;

      const uploader = upload.avatar.uploader();

      uploader.add([
        new File([new Uint8Array(png)], "me.png", { type: "image/png" }),
      ]);

      const result = yield* Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the uploader's Promise to Effect
        () => uploader.upload()
      );

      expect(result.completed.map((file) => file.status)).toEqual(["complete"]);
      expect(bucket.puts.map(({ status }) => status)).toEqual([200]);
      uploader.destroy();
    })
  );

  it.effect("returns a direct target with the presigned URL and headers", () =>
    Effect.gen(function* directTarget() {
      const { grant } = setup();
      const file = yield* grant();
      const url = new URL(file.target.url);

      expect(`${url.origin}${url.pathname}`).toBe(
        `${bucketOrigin}/bucket/avatars/${file.id}.png`
      );
      expect(file.target.headers).toEqual({
        "content-type": "image/png",
        "if-none-match": "*",
        [uploadIdHeader]: file.id,
      });
    })
  );
});

describe("the complete action", () => {
  it.effect("answers bad_input when nothing reached the presigned URL", () =>
    Effect.gen(function* nothingYet() {
      const { complete, counts, grant } = setup();
      const file = yield* grant();

      const response = yield* complete(file.token);

      const message =
        "Nothing has reached the presigned URL for this upload yet. PUT the bytes to the presigned URL first, then post complete again.";

      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        code: "bad_input",
        data: { message },
        message,
        retryable: false,
      });
      expect(counts.uploaded).toBe(0);
    })
  );

  it.effect("refuses a body on the complete POST", () =>
    Effect.gen(function* withBody() {
      const { complete, grant } = setup();
      const file = yield* grant();

      const response = yield* complete(file.token, "{}");

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        code: "bad_input",
        message:
          "The complete request takes no body. POST ?route=<name>&action=complete with the token header and an empty body.",
      });
    })
  );

  it.effect("requires an Origin, as authorize does", () =>
    Effect.gen(function* noOrigin() {
      const { call, grant } = setup();
      const file = yield* grant();

      const response = yield* call(
        new Request(`${endpoint}?route=avatar&action=complete`, {
          headers: { "x-puppy-token": file.token },
          method: "POST",
        })
      );

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ code: "forbidden" });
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
    "records a rejected verdict on a %s mismatch, keeps the object and never runs the hook",
    ([, bytes, type, status, code]) =>
      Effect.gen(function* mismatch() {
        const { complete, counts, grant, storage } = setup();
        const file = yield* grant();

        yield* storeObject(storage, file.key, file.id, bytes, type);

        const first = yield* complete(file.token);
        const again = yield* complete(file.token);

        expect([first.status, again.status]).toEqual([status, status]);
        expect(first.body).toMatchObject({ code });
        expect(again.body).toMatchObject({ code });
        expect(yield* headOf(storage, file.key)).toEqual({
          size: bytes.byteLength,
          type,
          uploadId: file.id,
        });
        expect(
          yield* readJson(storage, verdictKey(file.id), verdictOf)
        ).toEqual({
          code,
          status: "rejected",
        });
        expect(counts.uploaded).toBe(0);
      })
  );

  it.effect(
    "writes one complete witness for two concurrent completes and answers both with it",
    () =>
      Effect.gen(function* concurrentCompletes() {
        const { bucketPut, complete, grant, probe, storage } = setup();
        const file = yield* grant();

        yield* bucketPut(file);

        const atComplete = (key: string) => key === completeKey(file.id);
        const first = probe.hold(atComplete);
        const second = probe.hold(atComplete);

        const r1 = yield* Effect.forkChild(complete(file.token));

        yield* first.arrived;

        const r2 = yield* Effect.forkChild(complete(file.token));

        yield* second.arrived;
        yield* second.release;

        const winner = yield* Fiber.join(r2);

        yield* first.release;

        const loser = yield* Fiber.join(r1);

        const witness = yield* readJson(
          storage,
          completeKey(file.id),
          completedWith
        );

        expect([winner.status, loser.status]).toEqual([200, 200]);
        expect(winner.body).toMatchObject({ result: witness?.result });
        expect(loser.body).toMatchObject({ result: witness?.result });
        expect(
          probe.puts.filter((key) => key === completeKey(file.id))
        ).toHaveLength(2);
      })
  );

  it.effect(
    "replays a completed upload after a repeat bucket PUT answers 412",
    () =>
      Effect.gen(function* replay() {
        const { bucket, bucketPut, complete, counts, grant } = setup();
        const file = yield* grant();

        const stored = yield* bucketPut(file);
        const done = yield* complete(file.token);
        const again = yield* bucketPut(file);
        const replayed = yield* complete(file.token);

        expect([
          stored.status,
          done.status,
          again.status,
          replayed.status,
        ]).toEqual([200, 200, 412, 200]);
        expect(done.body).toMatchObject({
          id: file.id,
          key: file.key,
          result: { call: 1, method: "POST" },
        });
        expect(replayed.body).toMatchObject({
          id: file.id,
          key: file.key,
          result: { call: 1, method: "POST" },
        });
        expect(bucket.puts.map(({ status }) => status)).toEqual([200, 412]);
        expect(counts.uploaded).toBe(1);
      })
  );

  it.effect("keeps a direct token valid for an hour", () =>
    Effect.gen(function* tokenLife() {
      const { bucketPut, router } = setup();
      const core = coreRouter(router);
      const context = Effect.succeed({ user: "u1" });

      const exchange = (request: Request) =>
        fetchEffect(core, request, context).pipe(Effect.flatMap(readResponse));

      const granted = yield* exchange(
        authorizeRequest("avatar", JSON.stringify({ files: [declared()] }))
      );

      const [file] = grantedDirect(granted.body).files;

      yield* bucketPut(file);

      const completeRequest = () =>
        new Request(`${endpoint}?route=avatar&action=complete`, {
          headers: { origin, "x-puppy-token": file.token },
          method: "POST",
        });

      yield* TestClock.adjust("59 minutes");

      const inTime = yield* exchange(completeRequest());

      yield* TestClock.adjust("2 minutes");

      const late = yield* exchange(completeRequest());

      expect(inTime.status).toBe(200);
      expect(late.status).toBe(401);
      expect(late.body).toMatchObject({ code: "expired" });
    }).pipe(Effect.provide(layer))
  );
});

describe("transport binding", () => {
  it.effect(
    "refuses a direct token at the handler PUT before any storage call",
    () =>
      Effect.gen(function* directAtHandler() {
        const { call, counts, grant, probe, storage } = setup();
        const file = yield* grant();
        const seen = probe.calls.length;

        const response = yield* call(
          putRequest(`${endpoint}?route=avatar`, file.token, png)
        );

        expect(response.status).toBe(403);
        expect(response.body).toEqual({
          code: "forbidden",
          data: {
            message:
              "The upload token is for a direct upload. PUT the bytes to the presigned URL the authorize response returned, then POST ?route=<name>&action=complete with this token.",
          },
          message:
            "The upload token is for a direct upload. PUT the bytes to the presigned URL the authorize response returned, then POST ?route=<name>&action=complete with this token.",
          retryable: false,
        });
        expect(probe.calls.slice(seen)).toEqual([]);
        expect(yield* headOf(storage, file.key)).toBeNull();
        expect(counts.uploaded).toBe(0);
      })
  );

  it.effect("refuses a handler token at complete before any storage call", () =>
    Effect.gen(function* handlerAtComplete() {
      const storage = memoryStorage();
      const probe = probeStorage(storage);
      const p = createPuppy<Context>({ secret, storage: probe.storage });

      const router = p.router({
        avatar: p.route({ accept: ["image/png"], authorize: () => ({}) }),
      });

      const granted = yield* send(
        router,
        authorizeRequest("avatar", JSON.stringify({ files: [declared()] })),
        () => ({ user: "u1" })
      );

      const {
        files: [{ token }],
      } = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          files: Schema.Tuple([Schema.Struct({ token: Schema.String })]),
        })
      )(granted.body);

      const seen = probe.calls.length;

      const response = yield* send(
        router,
        new Request(`${endpoint}?action=complete&route=avatar`, {
          headers: { origin, "x-puppy-token": token },
          method: "POST",
        }),
        () => ({ user: "u1" })
      );

      const message =
        "The upload token is for an upload through the upload endpoint. PUT the bytes to the upload endpoint with this token in the x-puppy-token header instead of posting complete.";

      expect(response.status).toBe(403);
      expect(response.body).toEqual({
        code: "forbidden",
        data: { message },
        message,
        retryable: false,
      });
      expect(probe.calls.slice(seen)).toEqual([]);
    })
  );
});

describe("presign results", () => {
  it.effect.each([
    [
      "a relative URL",
      { url: "/bucket/key" },
      'presign returned the url "/bucket/key", which is not an absolute http(s) URL. Return the full presigned URL, such as "https://bucket.example.com/key?X-Amz-Signature=...".\n  at ["url"]',
    ],
    ["a POST method", { method: "POST" }, 'Expected "PUT"\n  at ["method"]'],
    [
      "the token header",
      { headers: { "x-puppy-token": "t" } },
      'presign returned the header "x-puppy-token", which a browser cannot send to the bucket. Sign it into the URL instead, and return only the headers the client must send with the PUT.\n  at ["headers"]',
    ],
    ...[
      "Content-Length",
      "User-Agent",
      "X-HTTP-Method",
      "X-HTTP-Method-Override",
      "X-Method-Override",
    ].map(
      (name) =>
        [
          `the browser-forbidden header ${name}`,
          { headers: { [name]: "PUT" } },
          `presign returned the header "${name}", which a browser cannot send to the bucket. Sign it into the URL instead, and return only the headers the client must send with the PUT.\n  at ["headers"]`,
        ] as const
    ),
    [
      "a URL with credentials",
      { url: "https://user:secret@bucket.example/key?sig=1" },
      'presign returned a url for bucket.example with a username or password in it, which fetch refuses to send. Sign the credentials into the query string instead.\n  at ["url"]',
    ],
  ] as const)(
    "rejects %s as an invalid storage result",
    ([, overrides, reason]) =>
      Effect.gen(function* invalidPresign() {
        const port = storagePort(presigned(overrides));

        const presign = Option.getOrThrow(port.presign);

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

  it.effect("turns a presign rejection into a retryable server error", () =>
    Effect.gen(function* presignFails() {
      const p = createPuppy<Context>({
        secret,
        storage: {
          ...memoryStorage(),
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this storage models an SDK whose Promise rejects
          presign: () => Promise.reject(new Error("the SDK is down")),
        },
      });

      const router = p.router({
        avatar: p.route({ accept: ["image/png"], authorize: () => ({}) }),
      });

      const response = yield* send(
        router,
        authorizeRequest("avatar", JSON.stringify({ files: [declared()] })),
        () => ({ user: "u1" })
      );

      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        code: "server",
        message: "The upload failed on the server. Try again.",
        retryable: true,
      });
    })
  );

  it.effect(
    "reserves nothing when presign rejects, so the same key authorizes again",
    () =>
      Effect.gen(function* presignRecovers() {
        const bucket = presigningStorage(memoryStorage(), {
          origin: () => bucketOrigin,
        });

        const calls = { presign: 0 };

        const p = createPuppy<Context>({
          secret,
          storage: {
            ...bucket.storage,
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this storage models an SDK whose first Promise rejects
            presign: (key, options) => {
              calls.presign += 1;

              return calls.presign === 1
                ? Promise.reject(new Error("the SDK is down"))
                : (bucket.storage.presign?.(key, options) ??
                    Promise.reject(new Error("the bucket cannot presign")));
            },
          },
        });

        const router = p.router({
          avatar: p.route({
            accept: ["image/png"],
            authorize: () => ({}),
            key: () => "avatars/me.png",
          }),
        });

        const authorize = () =>
          send(
            router,
            authorizeRequest("avatar", JSON.stringify({ files: [declared()] })),
            () => ({ user: "u1" })
          );

        const first = yield* authorize();
        const second = yield* authorize();
        const { files } = yield* grantedTarget(second.body);

        expect([first.status, second.status]).toEqual([500, 200]);
        expect(new URL(files[0].target.url).pathname).toBe(
          "/bucket/avatars/me.png"
        );
        expect(calls.presign).toBe(2);
      })
  );

  it.effect("calls presign on a class-based storage with its receiver", () =>
    Effect.gen(function* classStorage() {
      const p = createPuppy<Context>({
        secret,
        storage: new HostBucket("signed.example"),
      });

      const router = p.router({
        avatar: p.route({
          accept: ["image/png"],
          authorize: () => ({}),
          key: () => "avatars/me.png",
        }),
      });

      const response = yield* send(
        router,
        authorizeRequest("avatar", JSON.stringify({ files: [declared()] })),
        () => ({ user: "u1" })
      );

      const { files } = yield* grantedTarget(response.body);

      expect(response.status).toBe(200);
      expect(files[0].target.url).toBe("https://signed.example/avatars/me.png");
    })
  );

  it.effect("presigns the bucket URL for the direct token's whole life", () =>
    Effect.gen(function* presignLife() {
      const lifetimes: number[] = [];

      const bucket = presigningStorage(memoryStorage(), {
        origin: () => bucketOrigin,
      });

      const p = createPuppy<Context>({
        secret,
        storage: {
          ...bucket.storage,
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this storage records each presign before handing it to the bucket's Promise
          presign: (key, options) => {
            lifetimes.push(options.expiresIn);

            return (
              bucket.storage.presign?.(key, options) ??
              Promise.reject(new Error("the bucket cannot presign"))
            );
          },
        },
      });

      const router = p.router({
        avatar: p.route({ accept: ["image/png"], authorize: () => ({}) }),
      });

      const core = coreRouter(router);

      const response = yield* fetchEffect(
        core,
        authorizeRequest("avatar", JSON.stringify({ files: [declared()] })),
        Effect.succeed({ user: "u1" })
      ).pipe(Effect.flatMap(readResponse));

      expect(response.status).toBe(200);
      expect(lifetimes).toEqual([3600]);
    }).pipe(Effect.provide(layer))
  );
});
