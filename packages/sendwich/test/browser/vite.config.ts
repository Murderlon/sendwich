import { defineConfig } from "vite";

export default defineConfig({
  server: {
    proxy: {
      "/api": {
        changeOrigin: false,
        target: process.env.SENDWICH_LIVE_SERVER ?? "http://127.0.0.1:3000",
      },
    },
  },
});
