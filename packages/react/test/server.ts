// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test receiver reads the client's request from Vite's node:http middleware
import type { IncomingMessage } from "node:http";

import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type { Plugin } from "vite";
import type { BrowserCommand } from "vitest/node";

import type { Received, ServerLog } from "./log.ts";

const bodyOf = (incoming: IncomingMessage) =>
  Effect.callback<Uint8Array>((resume) => {
    const chunks: Uint8Array[] = [];

    incoming.on("data", (chunk: Uint8Array) => {
      chunks.push(chunk);
    });
    incoming.on("end", () => {
      resume(Effect.succeed(Buffer.concat(chunks)));
    });
  });

const formOf = (incoming: IncomingMessage) =>
  bodyOf(incoming).pipe(
    Effect.flatMap((body) =>
      Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to Effect
        () =>
          new Response(new Uint8Array(body), {
            headers: { "content-type": incoming.headers["content-type"] ?? "" },
          }).formData()
      )
    )
  );

export const receiver = (): Plugin => {
  const received: Received[] = [];
  const counts = { abortedPosts: 0, posts: 0 };
  const faults = { failPosts: 0, holdPosts: false };

  const resetServer: BrowserCommand = () => {
    received.length = 0;
    counts.abortedPosts = 0;
    counts.posts = 0;
    faults.failPosts = 0;
    faults.holdPosts = false;
  };

  const faultServer: BrowserCommand<[failPosts: number, holdPosts: boolean]> = (
    _context,
    failPosts,
    holdPosts
  ) => {
    faults.failPosts = failPosts;
    faults.holdPosts = holdPosts;
  };

  const serverLog: BrowserCommand = (): ServerLog => ({
    ...counts,
    received: [...received],
  });

  return {
    config: () => ({
      test: { browser: { commands: { faultServer, resetServer, serverLog } } },
    }),
    configureServer: (server) => {
      server.middlewares.use((incoming, outgoing, next) => {
        const route = /^\/api\/upload\/(?<route>\w+)$/u.exec(incoming.url ?? "")
          ?.groups?.route;

        if (route === undefined || incoming.method !== "POST") {
          next();

          return;
        }

        counts.posts += 1;

        if (faults.failPosts > 0) {
          faults.failPosts -= 1;
          outgoing.statusCode = 418;
          outgoing.end("planted fault");

          return;
        }

        if (faults.holdPosts) {
          incoming.on("close", () => {
            counts.abortedPosts += 1;
          });

          return;
        }

        Effect.runFork(
          formOf(incoming).pipe(
            Effect.flatMap((form) =>
              Effect.sync(() => {
                const file = form.get("file");
                const name = file instanceof File ? file.name : "";

                received.push({
                  fields: Object.fromEntries(
                    [...form.entries()].flatMap(([field, value]) =>
                      Predicate.isString(value) ? [[field, value]] : []
                    )
                  ),
                  name,
                  route,
                });
                outgoing.setHeader("content-type", "application/json");
                outgoing.end(
                  JSON.stringify({ id: `${route}-${received.length}`, name })
                );
              })
            )
          )
        );
      });
    },
    name: "puppy-test-receiver",
  };
};
