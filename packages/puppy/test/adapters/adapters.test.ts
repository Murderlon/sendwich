// @effect-diagnostics-next-line nodeBuiltinImport:off -- these integration tests bind real HTTP servers on port zero
import { createServer } from "node:http";

import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { flow } from "effect/Function";
import fastify from "fastify";
import type { FastifyRequest } from "fastify";
import { Hono } from "hono";
import { createClient } from "puppy/client";
import { puppyFastify } from "puppy/fastify";
import { toNextHandler } from "puppy/next";
import { toNodeHandler } from "puppy/node";
import { vi } from "vitest";

import { expressServer } from "./express.js";
import {
  fetchWeb,
  fromPublicOrigin,
  listen,
  holdUntilAbort,
  makeRouter,
  mount,
  nodeListener,
  png,
  publicOrigin,
  run,
  session,
  tlsProxy,
  withSession,
} from "./fixtures.js";

const startExpress = (
  router: ReturnType<typeof makeRouter>,
  contexts: string[]
) =>
  listen(() =>
    expressServer(
      toNodeHandler(router, {
        context: (request) => {
          contexts.push("upload");

          return session(request.headers.cookie);
        },
      }),
      toNodeHandler(router, {
        context: (request) => {
          contexts.push("serve");

          return session(request.headers.cookie);
        },
      })
    )
  );

const startNode = (router: ReturnType<typeof makeRouter>, contexts: string[]) =>
  listen(() =>
    createServer(
      nodeListener(
        toNodeHandler(router, {
          context: (request) => {
            contexts.push(
              request.url?.startsWith(`${mount}/`) === true ? "serve" : "upload"
            );

            return session(request.headers.cookie);
          },
        })
      )
    )
  );

const startNext = (
  router: ReturnType<typeof makeRouter>,
  contexts: string[]
) => {
  const handlers = toNextHandler(router, {
    context: () => {
      contexts.push("upload");

      return { user: "alice" };
    },
  });

  const files = toNextHandler(router, {
    context: () => {
      contexts.push("serve");

      return { user: "alice" };
    },
  });

  return listen(() =>
    createServer(
      nodeListener(
        toNodeHandler(
          {
            ...router,
            // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
            fetch: (request) => {
              if (new URL(request.url).pathname.startsWith(`${mount}/`)) {
                return files.GET(request);
              }

              switch (request.method) {
                case "POST": {
                  return handlers.POST(request);
                }

                case "PUT": {
                  return handlers.PUT(request);
                }

                default: {
                  return handlers.GET(request);
                }
              }
            },
          },
          { context: () => ({ user: "unused" }) }
        )
      )
    )
  );
};

const startFastify = (
  router: ReturnType<typeof makeRouter>,
  contexts: string[]
) =>
  Effect.gen(function* startFastifyServer() {
    const app = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const instance = fastify({ bodyLimit: 1 });
        instance.register(puppyFastify, {
          context: (request: FastifyRequest) => {
            contexts.push("upload");

            return session(request.headers.cookie);
          },
          prefix: "/api/upload",
          router,
        });
        instance.register(puppyFastify, {
          context: (request: FastifyRequest) => {
            contexts.push("serve");

            return session(request.headers.cookie);
          },
          prefix: mount,
          router,
        });
        instance.post("/ordinary", (_request, reply) =>
          reply.send({ ordinary: true })
        );

        return instance;
      }),
      // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
      (instance) => run(() => instance.close())
    );

    // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
    const url = yield* run(() => app.listen({ host: "127.0.0.1", port: 0 }));

    return { url };
  });

const startHono = (
  router: ReturnType<typeof makeRouter>,
  contexts: string[]
) => {
  const app = new Hono();
  // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
  app.all("/api/upload", (c) =>
    router.fetch(c.req.raw, {
      context: () => {
        contexts.push("upload");

        return session(c.req.header("cookie"));
      },
    })
  );
  // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
  app.all(`${mount}/*`, (c) =>
    router.fetch(c.req.raw, {
      context: () => {
        contexts.push("serve");

        return session(c.req.header("cookie"));
      },
    })
  );

  return listen(() =>
    createServer(
      nodeListener(
        toNodeHandler(
          {
            ...router,
            // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
            fetch: (request) => Promise.resolve(app.fetch(request)),
          },
          { context: () => ({ user: "unused" }) }
        )
      )
    )
  );
};

const adapters = [
  {
    name: "Express with toNodeHandler mounted at /api/upload and /files",
    start: startExpress,
  },
  {
    name: "Node http with one toNodeHandler for the endpoint and the files",
    start: startNode,
  },
  {
    name: "Next App Router toNextHandler at the endpoint and the file route",
    start: startNext,
  },
  {
    name: "Fastify registered at /api/upload and /files with a raw parser below its bodyLimit",
    start: startFastify,
  },
  {
    name: "Hono calling router.fetch without an adapter",
    start: startHono,
  },
];

describe("framework adapters", () => {
  for (const { name, start } of adapters) {
    it.effect(
      `${name} uploads through the P07 client and serves the exact PNG with safe headers`,
      () =>
        Effect.gen(function* uploadAndServe() {
          const contexts: string[] = [];
          const router = makeRouter();
          const { url } = yield* start(router, contexts);
          expect(contexts).toStrictEqual([]);

          const upload = createClient<typeof router>({
            headers: { cookie: "session=alice" },
            url: `${url}/api/upload`,
          });

          const result = yield* run(upload.avatar.upload, [
            new File([png], "avatar.png", { type: "image/png" }),
          ]);

          expect(result.error).toBeNull();
          expect(result.failed).toStrictEqual([]);
          expect(result.completed).toHaveLength(1);
          expect(result.completed[0]?.result).toStrictEqual({ owner: "alice" });
          expect(contexts).toStrictEqual(["upload"]);
          const [file] = result.completed;
          expect(file).toBeDefined();

          const response = yield* run(
            withSession,
            new Request(`${url}${file?.url ?? "/missing"}`)
          );

          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe("image/png");
          expect(response.headers.get("content-disposition")).toBe("inline");
          expect(response.headers.get("x-content-type-options")).toBe(
            "nosniff"
          );
          expect(response.headers.get("content-security-policy")).toBe(
            "default-src 'none'; sandbox"
          );
          expect(
            // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
            new Uint8Array(yield* run(() => response.arrayBuffer()))
          ).toStrictEqual(png);
          expect(contexts).toStrictEqual(["upload", "serve"]);

          const head = yield* run(
            withSession,
            new Request(`${url}${file?.url ?? "/missing"}`, { method: "HEAD" })
          );

          expect(head.status).toBe(200);
          expect(head.headers.get("content-length")).toBe(String(png.length));
          // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
          expect(yield* run(() => head.text())).toBe("");

          const missing = yield* run(
            withSession,
            new Request(`${url}${mount}/missing.png`)
          );

          expect(missing.status).toBe(404);
          // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
          expect(yield* run(() => missing.text())).toBe("");

          if (name.startsWith("Fastify")) {
            const ordinary = yield* run(
              fetchWeb,
              new Request(`${url}/ordinary`, {
                body: JSON.stringify({ hello: "world" }),
                headers: { "content-type": "application/json" },
                method: "POST",
              })
            );

            expect(ordinary.status).toBe(413);
          }
        })
    );
  }

  it.effect(
    "names Next Pages Router bodyParser: false when middleware already parsed the body",
    () =>
      Effect.gen(function* parsedBody() {
        const router = makeRouter();

        const { url } = yield* listen(() =>
          expressServer(
            toNodeHandler(router, { context: () => ({ user: "alice" }) }),
            toNodeHandler(router, { context: () => ({ user: null }) }),
            { parseBody: true }
          )
        );

        const upload = createClient<typeof router>({
          url: `${url}/api/upload`,
        });

        const result = yield* run(upload.avatar.upload, [
          new File([png], "avatar.png", { type: "image/png" }),
        ]);

        expect(result.error).toMatchObject({
          code: "bad_input",
          retryable: false,
        });
        expect(result.error?.message).toContain(
          "export const config = { api: { bodyParser: false } }"
        );
      })
  );

  it.effect(
    "denies unauthenticated framework context in Express, Fastify and Next",
    () =>
      Effect.gen(function* requireSession() {
        for (const start of [startExpress, startFastify]) {
          const router = makeRouter();
          const { url } = yield* start(router, []);

          const upload = createClient<typeof router>({
            url: `${url}/api/upload`,
          });

          const result = yield* run(upload.avatar.upload, [
            new File([png], "avatar.png", { type: "image/png" }),
          ]);

          expect(result.error).toMatchObject({
            code: "forbidden",
            message: "Sign in to upload an avatar.",
          });
        }

        const router = makeRouter();

        const handlers = toNextHandler(router, {
          context: () => ({ user: null }),
        });

        vi.stubGlobal(
          "fetch",
          // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
          (request: Request) =>
            request.method === "GET"
              ? handlers.GET(request)
              : handlers.POST(request)
        );

        const upload = createClient<typeof router>({
          url: "http://localhost/api/upload",
        });

        const result = yield* run(upload.avatar.upload, [
          new File([png], "avatar.png", { type: "image/png" }),
        ]);

        expect(result.error).toMatchObject({
          code: "forbidden",
          message: "Sign in to upload an avatar.",
        });
      })
  );

  it.effect(
    "passes Node and Fastify disconnects to the web Request signal",
    () =>
      Effect.gen(function* disconnectSignals() {
        for (const start of [startExpress, startFastify]) {
          const ready = yield* Deferred.make<Request>();
          const aborted = yield* Deferred.make<boolean>();

          const router = makeRouter();

          const { url } = yield* start(
            { ...router, fetch: holdUntilAbort(ready, aborted) },
            []
          );

          // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
          const pending = yield* Effect.promise((signal) =>
            fetchWeb(new Request(`${url}/api/upload`, { signal }))
          ).pipe(Effect.forkChild);

          yield* Deferred.await(ready);
          yield* Fiber.interrupt(pending);
          expect(yield* Deferred.await(aborted)).toBe(true);
        }
      })
  );

  it.effect("passes Next's abort signal to the web Request", () =>
    Effect.gen(function* nextSignal() {
      const ready = yield* Deferred.make<Request>();
      const aborted = yield* Deferred.make<boolean>();
      const router = makeRouter();

      const handler = toNextHandler(
        { ...router, fetch: holdUntilAbort(ready, aborted) },
        { context: () => ({ user: "alice" }) }
      );

      const controller = new AbortController();

      const request = new Request("http://localhost/api/upload", {
        signal: controller.signal,
      });

      const pending = yield* run(handler.GET, request).pipe(Effect.forkChild);
      expect((yield* Deferred.await(ready)).signal.aborted).toBe(false);
      controller.abort();
      expect(yield* Deferred.await(aborted)).toBe(true);
      expect((yield* Fiber.join(pending)).status).toBe(499);
    })
  );

  it.effect(
    "Next handlers accept a browser on the public host next start forwards",
    () =>
      Effect.gen(function* nextPublicHost() {
        const router = makeRouter();

        const handlers = toNextHandler(router, {
          context: () => ({ user: "alice" }),
        });

        const asNextStart = fromPublicOrigin("http://localhost:3000", {
          host: "uploads.example.com",
          "x-forwarded-host": "uploads.example.com",
          "x-forwarded-proto": "https",
        });

        vi.stubGlobal(
          "fetch",
          // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
          (request: Request) => {
            const next = asNextStart(request);

            return next.method === "PUT"
              ? handlers.PUT(next)
              : handlers.POST(next);
          }
        );

        const upload = createClient<typeof router>({
          url: `${publicOrigin}/api/upload`,
        });

        const result = yield* run(upload.avatar.upload, [
          new File([png], "avatar.png", { type: "image/png" }),
        ]);

        expect(result.error).toBeNull();
        expect(result.completed[0]?.result).toStrictEqual({ owner: "alice" });

        const smuggled = yield* run(
          handlers.POST,
          new Request(
            "http://localhost:3000//evil.example/api/upload?route=avatar",
            {
              body: JSON.stringify({
                files: [{ name: "a.png", size: png.length, type: "image/png" }],
              }),
              headers: {
                "content-type": "application/json",
                host: "uploads.example.com",
                origin: "https://evil.example",
                "x-forwarded-proto": "https",
              },
              method: "POST",
            }
          )
        );

        expect(smuggled.status).toBe(403);
        // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
        expect(yield* run(() => smuggled.json())).toMatchObject({
          code: "forbidden",
          message:
            "The request origin https://evil.example is not allowed. Send uploads from the page's own origin, or list the origin in cors.origins.",
        });
      })
  );

  it.effect(
    "Node takes the scheme from Express trust proxy and ignores forwarded headers without it",
    () =>
      Effect.gen(function* trustProxy() {
        const router = makeRouter();

        const express = yield* listen(() =>
          expressServer(
            toNodeHandler(router, {
              context: (request) => session(request.headers.cookie),
            }),
            toNodeHandler(router, {
              context: (request) => session(request.headers.cookie),
            }),
            { trustProxy: true }
          )
        );

        vi.stubGlobal(
          "fetch",
          flow(fromPublicOrigin((yield* tlsProxy(express.url)).url), fetchWeb)
        );

        const trusted = createClient<typeof router>({
          url: `${publicOrigin}/api/upload`,
        });

        const result = yield* run(trusted.avatar.upload, [
          new File([png], "avatar.png", { type: "image/png" }),
        ]);

        expect(result.error).toBeNull();
        expect(result.completed[0]?.result).toStrictEqual({ owner: "alice" });

        const plain = yield* listen(() =>
          createServer(
            nodeListener(
              toNodeHandler(router, {
                context: (request) => session(request.headers.cookie),
              })
            )
          )
        );

        vi.stubGlobal(
          "fetch",
          flow(fromPublicOrigin((yield* tlsProxy(plain.url)).url), fetchWeb)
        );

        const untrusted = createClient<typeof router>({
          url: `${publicOrigin}/api/upload`,
        });

        const denied = yield* run(untrusted.avatar.upload, [
          new File([png], "avatar.png", { type: "image/png" }),
        ]);

        expect(denied.error).toMatchObject({
          code: "forbidden",
          message: `The request origin ${publicOrigin} is not allowed. Send uploads from the page's own origin, or list the origin in cors.origins.`,
        });
      })
  );
});
