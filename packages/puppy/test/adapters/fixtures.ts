// @effect-diagnostics-next-line nodeBuiltinImport:off -- tests exercise adapters through real Node HTTP servers
import type { IncomingMessage, ServerResponse, Server } from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the proxy fixture forwards over real Node HTTP
import { createServer, request as forward } from "node:http";

import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as Predicate from "effect/Predicate";
import { createPuppy, PuppyError } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";

export const png = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d,
]);

export const mount = "/files";

export const makeRouter = () => {
  const p = createPuppy<{ user: string | null }>({
    secret: "adapter-tests-need-at-least-32-secret-bytes",
    storage: memoryStorage({ publicUrl: mount }),
  });

  return p.router({
    avatar: p.route({
      accept: ["image/png"],
      authorize: ({ context }) => {
        if (context.user === null) {
          throw new PuppyError("forbidden", "Sign in to upload an avatar.");
        }

        return { user: context.user };
      },
      maxSize: "1MB",
      onUploaded: ({ claims }) => ({ owner: claims.user }),
      read: ({ claims, context }) => context.user === claims.user,
    }),
  });
};

export const run = <Args extends readonly unknown[], A>(
  call: (...args: Args) => Promise<A>,
  ...args: Args
) =>
  // oxlint-disable-next-line typescript/promise-function-async -- this boundary passes an existing public Promise into Effect
  Effect.promise(() => call(...args));

export const listen = (make: () => Server) =>
  Effect.acquireRelease(
    Effect.callback<{ server: Server; url: string }>((resume) => {
      const server = make();
      server.once("error", (error) => {
        resume(Effect.die(error));
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();

        if (address === null || Predicate.isString(address)) {
          resume(
            Effect.die(new Error("The test server did not bind a TCP port."))
          );

          return;
        }

        resume(
          Effect.succeed({ server, url: `http://127.0.0.1:${address.port}` })
        );
      });

      return Effect.sync(() => {
        server.close();
      });
    }),
    ({ server }) =>
      Effect.callback<null>((resume) => {
        server.close((failure) => {
          resume(
            failure === undefined ? Effect.succeed(null) : Effect.die(failure)
          );
        });
        server.closeAllConnections();
      })
  );

export const session = (cookie: string | undefined) => ({
  user: cookie === "session=alice" ? "alice" : null,
});

const platformFetch = globalThis.fetch;

export const fetchWeb = flow(
  (request: Request) =>
    Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- the test hands the platform Promise into Effect
      () =>
        // @effect-diagnostics-next-line globalFetchInEffect:off -- fetch is the test's real HTTP transport, pinned before tests stub the global
        platformFetch(request)
    ),
  Effect.runPromise
);

// oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
export const withSession = (request: Request) => {
  const headers = new Headers(request.headers);
  headers.set("cookie", "session=alice");

  return fetchWeb(new Request(request, { headers }));
};

export const nodeListener =
  (
    handler: (
      request: IncomingMessage,
      response: ServerResponse
    ) => Promise<void>
  ) =>
  (request: IncomingMessage, response: ServerResponse): void => {
    void handler(request, response);
  };

export const holdUntilAbort = (
  ready: Deferred.Deferred<Request>,
  aborted: Deferred.Deferred<boolean>
) =>
  flow(
    (request: Request) =>
      Effect.gen(function* waitForDisconnect() {
        yield* Deferred.succeed(ready, request);

        return yield* Effect.callback<Response>((resume) => {
          const abort = () => {
            resume(
              Deferred.succeed(aborted, request.signal.aborted).pipe(
                Effect.as(new Response(null, { status: 499 }))
              )
            );
          };

          if (request.signal.aborted) {
            abort();
          } else {
            request.signal.addEventListener("abort", abort, { once: true });
          }

          return Effect.sync(() => {
            request.signal.removeEventListener("abort", abort);
          });
        });
      }),
    Effect.runPromise
  );

export const publicOrigin = "https://uploads.example.com";

export const tlsProxy = (upstream: string) =>
  listen(() =>
    createServer((incoming, outgoing) => {
      const upstreamRequest = forward(
        `${upstream}${incoming.url ?? "/"}`,
        {
          headers: {
            ...incoming.headers,
            host: new URL(publicOrigin).host,
            "x-forwarded-proto": "https",
          },
          method: incoming.method,
        },
        (response) => {
          outgoing.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(outgoing);
        }
      );

      incoming.pipe(upstreamRequest);
    })
  );

export const fromPublicOrigin =
  (target: string, extra: Record<string, string> = {}) =>
  (request: Request) => {
    const headers = new Headers(request.headers);
    headers.set("cookie", "session=alice");

    for (const [name, value] of Object.entries(extra)) {
      headers.set(name, value);
    }

    return new Request(request.url.replace(publicOrigin, target), {
      body: request.body,
      duplex: "half",
      headers,
      method: request.method,
      signal: request.signal,
    });
  };
