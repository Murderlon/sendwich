import * as Effect from "effect/Effect";
import { toNodeHandler } from "puppy/node";
import { routeConfig } from "puppy/server";
import type { Plugin } from "vite";
import type { BrowserCommand } from "vitest/node";

import type { ServerLog } from "./router.ts";
import { testServer } from "./router.ts";

export const puppyServer = (): Plugin => {
  const { faults, log, router } = testServer();
  const handle = toNodeHandler(router, { context: () => ({}) });

  const resetServer: BrowserCommand = () => {
    log.inputs.length = 0;
    log.captions.length = 0;
    log.abortedPuts = 0;
    log.puts = 0;
    faults.failPuts = 0;
    faults.holdPuts = false;
  };

  const faultServer: BrowserCommand<[failPuts: number, holdPuts: boolean]> = (
    _context,
    failPuts,
    holdPuts
  ) => {
    faults.failPuts = failPuts;
    faults.holdPuts = holdPuts;
  };

  const serverLog: BrowserCommand = (): ServerLog => ({
    abortedPuts: log.abortedPuts,
    captions: [...log.captions],
    inputs: [...log.inputs],
    puts: log.puts,
  });

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the command only hands the files API's Promise to Vitest
  const verifyAvatars: BrowserCommand<[refs: string[]]> = (_context, refs) =>
    Effect.runPromise(
      Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the files API's Promise to Effect
        () => router.files.avatar.verifyAll(refs, { max: 10 })
      ).pipe(Effect.map((files) => files.map(({ claims }) => claims)))
    );

  const avatarConfig: BrowserCommand = () => routeConfig(router).avatar;

  return {
    config: () => ({
      test: {
        browser: {
          commands: {
            avatarConfig,
            faultServer,
            resetServer,
            serverLog,
            verifyAvatars,
          },
        },
      },
    }),
    configureServer: (server) => {
      server.middlewares.use((incoming, outgoing, next) => {
        if (incoming.url?.startsWith("/api/upload") !== true) {
          next();

          return;
        }

        if (incoming.method === "PUT") {
          log.puts += 1;

          if (faults.failPuts > 0) {
            faults.failPuts -= 1;
            outgoing.statusCode = 418;
            outgoing.end("planted fault");

            return;
          }

          if (faults.holdPuts) {
            incoming.on("close", () => {
              log.abortedPuts += 1;
            });

            return;
          }
        }

        void handle(incoming, outgoing);
      });
    },
    name: "puppy-test-server",
  };
};
