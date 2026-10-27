const source = { compilerOptions: { customConditions: ["@puppy/source"] } };

export default defineNuxtConfig({
  app: { head: { title: "puppy playground" } },
  compatibilityDate: "2026-10-01",
  devtools: { enabled: false },
  telemetry: false,
  typescript: {
    nodeTsConfig: source,
    serverTsConfig: source,
    sharedTsConfig: source,
    tsConfig: source,
  },
  vite: {
    optimizeDeps: { include: ["@puppy/vue", "puppy/client", "puppy/dom"] },
  },
});
