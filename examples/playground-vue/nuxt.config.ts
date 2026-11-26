const source = { compilerOptions: { customConditions: ["@zoomies/source"] } };

export default defineNuxtConfig({
  app: { head: { title: "zoomies playground" } },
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
    optimizeDeps: { include: ["zoomies/vue", "zoomies/client", "zoomies/dom"] },
  },
});
