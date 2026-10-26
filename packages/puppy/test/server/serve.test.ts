import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { createPuppy, defineStorage, publicAccess } from "puppy/server";
import type { ServeRule, Storage } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";

import {
  authorizeRequest,
  declared,
  headOf,
  png,
  putRequest,
  removeObject,
  secret,
  send,
  storeObject,
} from "./fixtures.js";

interface Context {
  readonly user: string | null;
}

const granted = Schema.decodeUnknownSync(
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
  Schema.Struct({ key: Schema.String, url: Schema.String })
);

const photo = Uint8Array.from([
  ...png,
  ...Array.from({ length: 88 }, (_, i) => i),
]);

const svg = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
);

const uploader = () => ({ user: "u1" });

type Claims = Readonly<{ userId: string }>;

const ownerOnly: ServeRule<Context, Claims> = ({ ctx, claims }) =>
  claims.userId === ctx.user;

const setup = ({
  storage = memoryStorage({ mount: "/files" }),
  attachments = ownerOnly,
  context = (user: string | null): Context => ({ user }),
}: {
  readonly storage?: Storage;
  readonly attachments?: ServeRule<Context, Claims>;
  readonly context?: (user: string | null) => Context;
} = {}) => {
  const p = createPuppy<Context>()({ secret, storage });

  const router = p.router({
    attachments: p
      .route({ accept: ["image/png"] })
      .authorize(({ ctx }) => ({ userId: ctx.user ?? "anonymous" }))
      .key(
        ({ claims, file }) =>
          `attachments/${claims.userId}/${file.id}${file.ext}`
      ),
    avatar: p.route({ accept: ["image/png"] }).authorize(publicAccess),
    drafts: p.route({ accept: ["image/png"] }).authorize(publicAccess),
    publicLogo: p.route({ accept: ["image/svg+xml"] }).authorize(publicAccess),
  });

  const upload = (
    route: "attachments" | "avatar" | "drafts" | "publicLogo",
    bytes: Uint8Array,
    type: string
  ) =>
    Effect.gen(function* uploadFile() {
      const authorized = yield* send(
        router,
        authorizeRequest(
          route,
          JSON.stringify({ files: [declared(bytes.byteLength, type)] })
        ),
        uploader
      );

      const [file] = granted(authorized.body).files;

      const done = yield* send(
        router,
        putRequest(file.target.url, file.token, bytes),
        uploader
      );

      return completed(done.body);
    });

  const serve = (
    path: string,
    user: string | null = null,
    headers: Readonly<Record<string, string>> = {},
    method = "GET"
  ) =>
    Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the router's Promise to Effect
      () =>
        router.serve(
          new Request(`http://localhost${path}`, { headers, method }),
          {
            authorize: {
              attachments,
              avatar: publicAccess,
              publicLogo: publicAccess,
            },
            context: () => context(user),
          }
        )
    ).pipe(
      Effect.flatMap((response) =>
        Effect.promise(
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to Effect
          () => response.arrayBuffer()
        ).pipe(
          Effect.map((body) => ({
            body: new Uint8Array(body),
            headers: Object.fromEntries(response.headers),
            status: response.status,
          }))
        )
      )
    );

  return { router, serve, storage, upload };
};

const safe = {
  "content-security-policy": "default-src 'none'; sandbox",
  "x-content-type-options": "nosniff",
};

const refused = { ...safe, "cache-control": "no-store" };

const missing = { body: new Uint8Array(), headers: refused, status: 404 };

const logged = () => {
  const lines = vi.spyOn(console, "error");
  const infos = vi.spyOn(console, "log");

  return () =>
    [...lines.mock.calls, ...infos.mock.calls].flat().map(String).join("\n");
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("router.serve", () => {
  it.effect("serves a completed PNG inline with the safe headers", () =>
    Effect.gen(function* allowed() {
      const { serve, upload } = setup();
      const done = yield* upload("avatar", png, "image/png");
      const served = yield* serve(done.url);

      expect(served.status).toBe(200);
      expect(served.body).toStrictEqual(png);
      expect(served.headers).toStrictEqual({
        ...safe,
        "accept-ranges": "bytes",
        "cache-control": "no-cache",
        "content-disposition": "inline",
        "content-length": "12",
        "content-type": "image/png",
        etag: served.headers.etag,
      });
      expect(served.headers.etag).toMatch(/^"[\w-]{22}"$/u);
    })
  );

  it.effect("serves a private file to its owner and 404s everyone else", () =>
    Effect.gen(function* denied() {
      const { serve, upload } = setup();
      const done = yield* upload("attachments", png, "image/png");

      expect(done.url).toMatch(/^\/files\/attachments\/u1\//u);
      expect((yield* serve(done.url, "u1")).status).toBe(200);
      expect((yield* serve(done.url, "u1")).headers["cache-control"]).toBe(
        "private, no-cache"
      );
      expect(yield* serve(done.url, "u2")).toStrictEqual(missing);
      expect(yield* serve(done.url, null)).toStrictEqual(missing);
    })
  );

  it.effect("404s a completed upload of a route the map does not list", () =>
    Effect.gen(function* unlisted() {
      const { serve, upload } = setup();
      const done = yield* upload("drafts", png, "image/png");

      expect(yield* serve(done.url)).toStrictEqual(missing);
    })
  );

  it.effect("404s an object with no receipt and a pending upload", () =>
    Effect.gen(function* noReceipt() {
      const { router, serve, storage } = setup();

      yield* storeObject(storage, "loose.png", "loose");

      expect(yield* serve("/files/loose.png")).toStrictEqual(missing);
      expect(yield* serve("/files/nothing.png")).toStrictEqual(missing);

      const authorized = yield* send(
        router,
        authorizeRequest("avatar", JSON.stringify({ files: [declared()] })),
        uploader
      );

      const [file] = granted(authorized.body).files;

      expect(yield* serve(`/files/${file.id}.png`)).toStrictEqual(missing);
    })
  );

  it.effect("404s a completed key whose object was replaced", () =>
    Effect.gen(function* replaced() {
      const { serve, storage, upload } = setup();
      const done = yield* upload("avatar", png, "image/png");

      yield* removeObject(storage, done.key);
      yield* storeObject(storage, done.key, "foreign");

      expect(yield* serve(done.url)).toStrictEqual(missing);
    })
  );

  it.effect("404s an object written by the SDK put", () =>
    Effect.gen(function* sdkPut() {
      const { router, serve } = setup();

      const stored = yield* Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the files API's Promise to Effect
        () =>
          router.files.avatar.put("imports/logo.png", png, {
            type: "image/png",
          })
      );

      expect(stored.url).toBe("/files/imports/logo.png");
      expect(yield* serve("/files/imports/logo.png")).toStrictEqual(missing);
    })
  );

  it.effect("404s an object replaced while the rule runs", () =>
    Effect.gen(function* replacedDuringRule() {
      const storage = memoryStorage({ mount: "/files" });
      const replaced = { key: "" };

      const { serve, upload } = setup({
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this rule only hands the storage's Promises to serve
        attachments: () =>
          storage
            .put(replaced.key, Stream.toReadableStream(Stream.make(png)), {
              ifAbsent: false,
              signal: new AbortController().signal,
              size: png.byteLength,
              type: "image/png",
              uploadId: "foreign",
            })
            .then(() => true),
        storage,
      });

      const done = yield* upload("attachments", png, "image/png");
      replaced.key = done.key;

      expect(yield* serve(done.url, "u1")).toStrictEqual(missing);
      expect(yield* headOf(storage, done.key)).toStrictEqual({
        size: png.byteLength,
        type: "image/png",
        uploadId: "foreign",
      });
    })
  );

  it.effect("404s a throwing rule or context and logs the cause", () =>
    Effect.gen(function* throwing() {
      const output = logged();

      const rule = setup({
        attachments: () => {
          throw new Error("the session store is down");
        },
      });

      const ruleDone = yield* rule.upload("attachments", png, "image/png");

      expect(yield* rule.serve(ruleDone.url, "u1")).toStrictEqual(missing);
      expect(
        yield* rule.serve("/files/attachments/u1/absent.png")
      ).toStrictEqual(missing);

      const context = setup({
        context: () => {
          throw new Error("the cookie jar is down");
        },
      });

      const contextDone = yield* context.upload(
        "attachments",
        png,
        "image/png"
      );

      expect(yield* context.serve(contextDone.url, "u1")).toStrictEqual(
        missing
      );
      expect(output()).toContain("the session store is down");
      expect(output()).toContain("the cookie jar is down");
    })
  );

  it.effect("logs a storage failure and answers 500", () =>
    Effect.gen(function* broken() {
      const output = logged();
      const inner = memoryStorage({ mount: "/files" });
      let reads = true;

      const { serve, upload } = setup({
        storage: defineStorage({
          ...inner,
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this get only hands memory's Promise or a rejection to serve
          get: (key, options) =>
            reads
              ? inner.get(key, options)
              : Promise.reject(new Error("the bucket is gone")),
        }),
      });

      const done = yield* upload("avatar", png, "image/png");

      reads = false;

      const failed = yield* serve(done.url);

      expect(failed.status).toBe(500);
      expect(failed.headers).toStrictEqual({
        ...refused,
        "content-type": "application/json",
      });
      expect(JSON.parse(new TextDecoder().decode(failed.body))).toStrictEqual({
        code: "server",
        message: "The file could not be read. Try again.",
        retryable: true,
      });
      expect(output()).toContain("the bucket is gone");
    })
  );

  it.effect("answers a byte range with 206 and a bad range with 416", () =>
    Effect.gen(function* ranged() {
      const { serve, upload } = setup();
      const done = yield* upload("avatar", photo, "image/png");
      const part = yield* serve(done.url, null, { range: "bytes=10-19" });

      expect(part.status).toBe(206);
      expect(part.body).toStrictEqual(photo.subarray(10, 20));
      expect(part.headers["content-range"]).toBe("bytes 10-19/100");
      expect(part.headers["content-length"]).toBe("10");

      const tail = yield* serve(done.url, null, { range: "bytes=-5" });

      expect(tail.body).toStrictEqual(photo.subarray(95));
      expect(
        yield* serve(done.url, null, { range: "bytes=100-" })
      ).toStrictEqual({
        body: new Uint8Array(),
        headers: { ...refused, "content-range": "bytes */100" },
        status: 416,
      });
    })
  );

  it.effect("answers a matching If-None-Match with 304 and no body", () =>
    Effect.gen(function* revalidated() {
      const { serve, upload } = setup();
      const done = yield* upload("avatar", png, "image/png");
      const { etag } = (yield* serve(done.url)).headers;

      const fresh = yield* serve(done.url, null, {
        "if-none-match": etag ?? "",
      });

      expect(fresh.status).toBe(304);
      expect(fresh.body).toStrictEqual(new Uint8Array());
      expect(fresh.headers.etag).toBe(etag);
      expect(fresh.headers["x-content-type-options"]).toBe("nosniff");
      expect(
        (yield* serve(done.url, null, { "if-none-match": '"other"' })).status
      ).toBe(200);
    })
  );

  it.effect("sends an SVG as an attachment under the sandbox CSP", () =>
    Effect.gen(function* vector() {
      const { serve, upload } = setup();
      const done = yield* upload("publicLogo", svg, "image/svg+xml");
      const served = yield* serve(done.url);

      expect(served.status).toBe(200);
      expect(served.headers["content-type"]).toBe("image/svg+xml");
      expect(served.headers["content-disposition"]).toBe("attachment");
      expect(served.headers["content-security-policy"]).toBe(
        "default-src 'none'; sandbox"
      );
    })
  );

  it.effect("404s traversal and reserved receipt paths", () =>
    Effect.gen(function* traversal() {
      const { serve, upload } = setup();
      const done = yield* upload("avatar", png, "image/png");
      const name = done.key.split("/").at(-1) ?? "";

      expect((yield* serve(`/files/${name}`)).status).toBe(200);
      expect(yield* serve(`/files/x%2F..%2F${name}`)).toStrictEqual(missing);
      expect(yield* serve(`/files/%2e%2e/${name}`)).toStrictEqual(missing);
      expect(yield* serve(`/files/.puppy/receipts/${name}.json`)).toStrictEqual(
        missing
      );
      expect(yield* serve(`/files/%E0%A4%A`)).toStrictEqual(missing);
    })
  );

  it("throws at the first serve when a listed route's storage has no mount", () => {
    const p = createPuppy<Context>()({ secret, storage: memoryStorage() });

    const router = p.router({
      avatar: p.route({ accept: ["image/png"] }).authorize(publicAccess),
    });

    expect(
      // oxlint-disable-next-line typescript/promise-function-async -- serve throws before it builds a Promise, and toThrow needs the call wrapped
      () =>
        router.serve(new Request("http://localhost/files/a.png"), {
          authorize: { avatar: publicAccess },
          context: () => ({ user: null }),
        })
    ).toThrow(
      'serve lists route "avatar", whose storage "memory" has no mount, so no URL path reaches its files. Set publicUrl on fsStorage, such as fsStorage({ directory, publicUrl: "/files" }), or set mount on defineStorage.'
    );
  });
});
