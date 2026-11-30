const source = { compilerOptions: { customConditions: ["@sendwich/source"] } };

export default defineNuxtConfig({
  app: { head: { title: "sendwich playground" } },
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
    optimizeDeps: {
      include: ["sendwich/vue", "sendwich/client", "sendwich/dom"],
    },
  },
});
