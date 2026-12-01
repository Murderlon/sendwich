import { playwright } from "@vitest/browser-playwright";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { FileChooser } from "playwright";
import { defineConfig } from "vitest/config";
import type { BrowserCommand } from "vitest/node";

import { reactProjects } from "./test/react/projects.js";
import { svelteProject } from "./test/svelte/projects.js";
import { vueProjects } from "./test/vue/projects.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64"
);

class NoChooser extends Data.TaggedError("NoChooser") {}

let held: FileChooser | null = null;

const chooser: BrowserCommand<[timeout: number]> = ({ page }, timeout) =>
  Effect.runPromise(
    Effect.gen(function* awaitChooser() {
      const opened = yield* Effect.tryPromise({
        catch: () => new NoChooser(),
        try: () => page.waitForEvent("filechooser", { timeout }),
      });

      held = opened;

      return {
        accept: yield* Effect.promise(() =>
          opened.element().getAttribute("accept")
        ),
        attached: yield* Effect.promise(() =>
          opened
            .element()
            .evaluate(
              (input: { readonly isConnected: boolean }) => input.isConnected
            )
        ),
        multiple: opened.isMultiple(),
      };
    }).pipe(Effect.option, Effect.map(Option.getOrNull))
  );

const choose: BrowserCommand<[names: string[]]> = (_context, names) =>
  Effect.runPromise(
    Effect.promise(() => {
      const opened = held;

      held = null;

      return (
        opened?.setFiles(
          names.map((name) => ({ buffer: png, mimeType: "image/png", name }))
        ) ?? Promise.reject(new Error("No file chooser is open"))
      );
    })
  );

export default defineConfig({
  define: {
    "process.env.SENDWICH_MINIO": JSON.stringify(
      process.env.SENDWICH_MINIO ?? ""
    ),
  },
  resolve: {
    conditions: [
      "@sendwich/source",
      "module",
      "browser",
      "development|production",
    ],
  },
  ssr: {
    resolve: {
      conditions: [
        "@sendwich/source",
        "module",
        "node",
        "development|production",
      ],
    },
  },
  test: {
    globalSetup: ["test/s3/setup.ts", "test/tus/server.ts"],
    projects: [
      {
        extends: true,
        test: {
          exclude: [
            "test/dom/**",
            "test/image/**",
            "test/react/**",
            "test/s3/browser.test.ts",
            "test/svelte/**",
            "test/tus/**",
            "test/vue/**",
          ],
          include: ["test/**/*.test.ts"],
          name: "node",
          unstubGlobals: true,
        },
      },
      {
        extends: true,
        optimizeDeps: {
          exclude: ["@effect/vitest"],
          include: [
            "effect/Cause",
            "effect/Deferred",
            "fast-check",
            "tus-js-client",
          ],
        },
        test: {
          browser: {
            commands: { choose, chooser },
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
          include: [
            "test/dom/**/*.test.ts",
            "test/image/**/*.test.ts",
            "test/s3/browser.test.ts",
            "test/tus/**/*.test.ts",
          ],
          name: "browser",
        },
      },
      ...reactProjects,
      svelteProject,
      ...vueProjects,
    ],
  },
});
