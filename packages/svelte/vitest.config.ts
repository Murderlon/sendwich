import { svelte } from "@sveltejs/vite-plugin-svelte";
import { playwright } from "@vitest/browser-playwright";
import * as Effect from "effect/Effect";
import type { toNodeHandler } from "puppy/node";
import type { Component } from "svelte";
import type { render } from "svelte/server";
import type { Plugin, ViteDevServer } from "vite";
import { defineConfig } from "vitest/config";
import type { BrowserCommand } from "vitest/node";

import type { FixtureProps, uploadRouter } from "./test/router.js";

const load = <Module>(server: ViteDevServer, id: string) =>
  Effect.map(
    Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands Vite's Promise to Effect
      () => server.ssrLoadModule(id)
    ),
    // SAFETY: every id passed to load names a module whose exports match Module.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ssrLoadModule returns an untyped module record
    (module) => module as Module
  );

const puppyRouter: Plugin = {
  configureServer: (server) => {
    server.middlewares.use((request, response, next) => {
      if (request.url?.startsWith("/api/upload") !== true) {
        next();

        return;
      }

      Effect.runFork(
        Effect.gen(function* serveUpload() {
          const node = yield* load<{
            readonly toNodeHandler: typeof toNodeHandler;
          }>(server, "puppy/node");

          const routes = yield* load<{
            readonly uploadRouter: typeof uploadRouter;
          }>(server, "/test/router.ts");

          const handler = node.toNodeHandler(routes.uploadRouter, {
            context: () => null,
          });

          yield* Effect.promise(
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the node handler's Promise to Effect
            () => handler(request, response)
          );
        })
      );
    });
  },
  name: "puppy-test-router",
};

const toUpload = (url: URL) => url.pathname.startsWith("/api/upload");

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and these commands only hand Playwright's and Vite's Promises to Effect and Effect's to Vitest
const renderOnServer: BrowserCommand<[fixture: string, props: FixtureProps]> = (
  { project },
  fixture,
  props
) =>
  Effect.runPromise(
    Effect.gen(function* renderFixture() {
      const server = project.vite;

      const svelteServer = yield* load<{ readonly render: typeof render }>(
        server,
        "svelte/server"
      );

      const fixtureModule = yield* load<{
        readonly default: Component<FixtureProps>;
      }>(server, fixture);

      const platformFetch = globalThis.fetch;
      let fetches = 0;

      globalThis.fetch = (...args) => {
        fetches += 1;

        // @effect-diagnostics-next-line globalFetch:off -- the probe counts and forwards the platform fetch the uploader would call during a server render
        return platformFetch(...args);
      };

      const { body } = svelteServer.render(fixtureModule.default, { props });

      yield* Effect.sleep("50 millis");
      globalThis.fetch = platformFetch;

      return { body, fetches };
    })
  );

const failNextPut: BrowserCommand<[status: number]> = ({ page }, status) => {
  let failed = false;

  return Effect.runPromise(
    Effect.promise(() =>
      page.route(toUpload, (route) => {
        if (failed || route.request().method() !== "PUT") {
          return route.fallback();
        }

        failed = true;

        return route.fulfill({ body: "", status });
      })
    )
  );
};

const holdPosts: BrowserCommand = ({ page }) =>
  Effect.runPromise(
    Effect.promise(() =>
      page.route(toUpload, (route) =>
        route.request().method() === "POST"
          ? Effect.runPromise(Effect.void)
          : route.fallback()
      )
    )
  );

const unroute: BrowserCommand = ({ page }) =>
  Effect.runPromise(
    Effect.promise(() => page.unrouteAll({ behavior: "ignoreErrors" }))
  );
// oxlint-enable typescript/promise-function-async

export default defineConfig({
  plugins: [svelte(), puppyRouter],
  resolve: {
    conditions: [
      "@puppy/source",
      "module",
      "browser",
      "development|production",
    ],
  },
  ssr: {
    resolve: {
      conditions: ["@puppy/source", "module", "node", "development|production"],
    },
  },
  test: {
    browser: {
      commands: { failNextPut, holdPosts, renderOnServer, unroute },
      enabled: true,
      headless: true,
      instances: [{ browser: "chromium" }],
      provider: playwright(),
      screenshotFailures: false,
    },
    include: ["test/**/*.test.ts"],
  },
});
