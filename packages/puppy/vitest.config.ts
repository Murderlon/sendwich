import { playwright } from "@vitest/browser-playwright";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { FileChooser } from "playwright";
import { defineConfig } from "vitest/config";
import type { BrowserCommand } from "vitest/node";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64"
);

class NoChooser extends Data.TaggedError("NoChooser") {}

let held: FileChooser | null = null;

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the commands only hand Playwright's Promises to Effect and Effect's to Vitest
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
// oxlint-enable typescript/promise-function-async

export default defineConfig({
  define: {
    "process.env.PUPPY_MINIO": JSON.stringify(process.env.PUPPY_MINIO ?? ""),
  },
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
    globalSetup: ["test/s3/setup.ts"],
    projects: [
      {
        extends: true,
        test: {
          exclude: ["test/dom/**", "test/image/**", "test/s3/browser.test.ts"],
          include: ["test/**/*.test.ts"],
          name: "node",
          unstubGlobals: true,
        },
      },
      {
        extends: true,
        optimizeDeps: {
          exclude: ["@effect/vitest"],
          include: ["effect/Cause", "effect/Deferred", "fast-check"],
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
          ],
          name: "browser",
        },
      },
    ],
  },
});
