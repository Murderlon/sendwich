import { defineConfig } from "vitest/config";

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
    include: ["test/**/*.test.ts"],
    unstubGlobals: true,
  },
});
