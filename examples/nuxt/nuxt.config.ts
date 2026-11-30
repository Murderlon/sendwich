import tailwindcss from "@tailwindcss/vite";

const source = { compilerOptions: { customConditions: ["@sendwich/source"] } };

export default defineNuxtConfig({
  app: { head: { title: "Account · sendwich Nuxt example" } },
  compatibilityDate: "2026-10-01",
  css: ["~/assets/app.css"],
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
    plugins: [tailwindcss()],
  },
});
