// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test receiver reads the client's request from Vite's node:http middleware
import type { IncomingMessage } from "node:http";

import { svelte } from "@sveltejs/vite-plugin-svelte";
import { playwright } from "@vitest/browser-playwright";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type { Component } from "svelte";
import type { render } from "svelte/server";
import type { Plugin, ViteDevServer } from "vite";
import { defineConfig } from "vitest/config";
import type { BrowserCommand } from "vitest/node";

import type { FixtureProps } from "./test/upload.js";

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

const bodyOf = (request: IncomingMessage) =>
  Effect.callback<Uint8Array>((resume) => {
    const chunks: Uint8Array[] = [];

    request.on("data", (chunk: Uint8Array) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      resume(Effect.succeed(Buffer.concat(chunks)));
    });
  });

const textOf = (form: FormData, name: string) => {
  const value = form.get(name);

  return Predicate.isString(value) && value !== "" ? value : null;
};

const receiver: Plugin = {
  configureServer: (server) => {
    server.middlewares.use((request, response, next) => {
      if (request.url !== "/api/upload" || request.method !== "POST") {
        next();

        return;
      }

      Effect.runFork(
        bodyOf(request).pipe(
          Effect.flatMap((body) =>
            Effect.promise(
              // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to Effect
              () =>
                new Response(new Uint8Array(body), {
                  headers: {
                    "content-type": request.headers["content-type"] ?? "",
                  },
                  // oxlint-disable-next-line typescript/no-deprecated -- the receiver reads multipart the way a small backend would, with the platform's own parser
                }).formData()
            )
          ),
          Effect.flatMap((form) =>
            Effect.sync(() => {
              const file = form.get("file");

              response.setHeader("content-type", "application/json");
              response.end(
                JSON.stringify({
                  caption: textOf(form, "caption"),
                  name: file instanceof File ? file.name : null,
                  ticketId: textOf(form, "ticketId"),
                })
              );
            })
          )
        )
      );
    });
  },
  name: "puppy-test-receiver",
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

const failNextPost: BrowserCommand<[status: number]> = ({ page }, status) => {
  let failed = false;

  return Effect.runPromise(
    Effect.promise(() =>
      page.route(toUpload, (route) => {
        if (failed || route.request().method() !== "POST") {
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
  plugins: [svelte(), receiver],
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
      commands: { failNextPost, holdPosts, renderOnServer, unroute },
      enabled: true,
      headless: true,
      instances: [{ browser: "chromium" }],
      provider: playwright(),
      screenshotFailures: false,
    },
    include: ["test/**/*.test.ts"],
  },
});
