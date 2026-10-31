import { playwright } from "@vitest/browser-playwright";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { defineConfig } from "vitest/config";
import type { BrowserCommand } from "vitest/node";

import { receiver } from "./test/server.ts";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64"
);

const chooseFiles: BrowserCommand<[names: string[], timeout: number]> = (
  { page },
  names,
  timeout
) =>
  Effect.runPromise(
    Effect.gen(function* pickFiles() {
      const chooser = yield* Effect.tryPromise(() =>
        page.waitForEvent("filechooser", { timeout })
      );

      if (names.length > 0) {
        yield* Effect.promise(() =>
          chooser.setFiles(
            names.map((name) => ({ buffer: png, mimeType: "image/png", name }))
          )
        );
      }

      return { multiple: chooser.isMultiple() };
    }).pipe(Effect.option, Effect.map(Option.getOrNull))
  );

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
          include: ["test/**/*.server.test.tsx"],
          name: "server",
        },
      },
      {
        extends: true,
        optimizeDeps: { exclude: ["@effect/vitest"] },
        plugins: [receiver()],
        test: {
          browser: {
            commands: { chooseFiles },
            enabled: true,
            headless: true,
            instances: [{ browser: "chromium" }],
            provider: playwright(),
            screenshotFailures: false,
          },
          exclude: ["test/**/*.server.test.tsx"],
          include: ["test/**/*.test.tsx"],
          name: "browser",
        },
      },
    ],
  },
});
