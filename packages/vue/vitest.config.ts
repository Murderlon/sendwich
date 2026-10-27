// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test server mounts the router on Vite's node:http middleware
import type { IncomingMessage, ServerResponse } from "node:http";

import { playwright } from "@vitest/browser-playwright";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import type { BrowserCommand } from "vitest/node";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64"
);

class HarnessFailed extends Data.TaggedError("HarnessFailed")<{
  readonly cause: unknown;
}> {}

const TestServer = Schema.Struct({
  testServer: Schema.declare(
    (
      value
    ): value is () => {
      readonly events: string[];
      readonly handle: (
        request: IncomingMessage,
        response: ServerResponse
      ) => Promise<void>;
    } => Predicate.isFunction(value)
  ),
});

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and these thunks only hand Playwright's and Vite's Promises to Effect and Effect's to Vitest
const chooseFiles: BrowserCommand<[names: string[], timeout: number]> = (
  { page },
  names,
  timeout
) =>
  Effect.runPromise(
    Effect.gen(function* pickFiles() {
      const chooser = yield* Effect.tryPromise({
        catch: () => new HarnessFailed({ cause: "no file chooser opened" }),
        try: () => page.waitForEvent("filechooser", { timeout }),
      });

      yield* Effect.promise(() =>
        chooser.setFiles(
          names.map((name) => ({ buffer: png, mimeType: "image/png", name }))
        )
      );

      return { multiple: chooser.isMultiple() };
    }).pipe(Effect.option, Effect.map(Option.getOrNull))
  );

const uploadServer = (): Plugin => ({
  configureServer: (server) => {
    const loaded = Effect.runSync(
      Effect.cached(
        Effect.tryPromise({
          catch: (cause) => new HarnessFailed({ cause }),
          try: () => server.ssrLoadModule("./test/server.ts"),
        }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(TestServer)),
          Effect.map(({ testServer }) => testServer())
        )
      )
    );

    server.middlewares.use((request, response, next) => {
      const path = request.url ?? "";

      if (!path.startsWith("/api/upload") && path !== "/test/events") {
        next();

        return;
      }

      Effect.runFork(
        loaded.pipe(
          Effect.flatMap(({ events, handle }) =>
            path === "/test/events"
              ? Effect.sync(() => {
                  response.setHeader("content-type", "application/json");
                  response.end(JSON.stringify(events));
                })
              : Effect.promise(() => handle(request, response))
          ),
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              response.statusCode = 500;
              response.end(Cause.pretty(cause));
            })
          )
        )
      );
    });
  },
  name: "puppy-vue-test-server",
});
// oxlint-enable typescript/promise-function-async

export default defineConfig({
  define: {
    __VUE_OPTIONS_API__: "true",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
  },
  plugins: [uploadServer()],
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
    projects: [
      {
        extends: true,
        test: {
          include: ["test/ssr.test.ts"],
          name: "ssr",
        },
      },
      {
        extends: true,
        optimizeDeps: { exclude: ["@effect/vitest"] },
        resolve: {
          alias: [
            { find: /^vue$/u, replacement: "vue/dist/vue.esm-bundler.js" },
          ],
        },
        test: {
          browser: {
            commands: { chooseFiles },
            enabled: true,
            headless: true,
            instances: [{ browser: "chromium" }],
            provider: playwright(),
            screenshotFailures: false,
          },
          exclude: ["test/ssr.test.ts"],
          include: ["test/**/*.test.ts"],
          name: "browser",
        },
      },
    ],
  },
});
