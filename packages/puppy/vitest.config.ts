import { playwright } from "@vitest/browser-playwright";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { defineConfig } from "vitest/config";
import type { BrowserCommand } from "vitest/node";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64"
);

class NoChooser extends Data.TaggedError("NoChooser") {}

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the command only hands Playwright's Promises to Effect and Effect's to Vitest
const chooseFiles: BrowserCommand<[names: string[], timeout: number]> = (
  { page },
  names,
  timeout
) =>
  Effect.runPromise(
    Effect.gen(function* pickFiles() {
      const chooser = yield* Effect.tryPromise({
        catch: () => new NoChooser(),
        try: () => page.waitForEvent("filechooser", { timeout }),
      });

      const accept = yield* Effect.promise(() =>
        chooser.element().getAttribute("accept")
      );

      yield* Effect.promise(() =>
        chooser.setFiles(
          names.map((name) => ({ buffer: png, mimeType: "image/png", name }))
        )
      );

      return { accept, multiple: chooser.isMultiple() };
    }).pipe(Effect.option, Effect.map(Option.getOrNull))
  );
// oxlint-enable typescript/promise-function-async

export default defineConfig({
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
          exclude: ["test/dom/**"],
          include: ["test/**/*.test.ts"],
          name: "node",
          unstubGlobals: true,
        },
      },
      {
        extends: true,
        optimizeDeps: { exclude: ["@effect/vitest"] },
        test: {
          browser: {
            commands: { chooseFiles },
            enabled: true,
            headless: true,
            instances: [{ browser: "chromium" }],
            provider: playwright({
              contextOptions: {
                permissions: ["clipboard-read", "clipboard-write"],
              },
            }),
            screenshotFailures: false,
          },
          include: ["test/dom/**/*.test.ts"],
          name: "dom",
        },
      },
    ],
  },
});
