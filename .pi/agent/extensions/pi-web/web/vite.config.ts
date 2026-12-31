import { resolve } from "node:path";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Dev server: `npm run dev` on :5173 with `/api` proxied to the pi-web daemon.
// Override the daemon target with VITE_PI_WEB_TARGET (e.g. http://127.0.0.1:7717).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const target = env.VITE_PI_WEB_TARGET || "http://127.0.0.1:7717";
  return {
    plugins: [react(), tailwindcss()],
    // shadcn/ui components import through the `@/` alias (`components.json`).
    resolve: {
      alias: {
        "@": resolve(import.meta.dirname, "./src"),
      },
    },
    server: {
      port: 5173,
      strictPort: false,
      proxy: {
        "/api": {
          target,
          changeOrigin: false,
          // SSE streams must not be buffered by the dev proxy.
          configure: (proxy) => {
            proxy.on("proxyReq", (proxyReq) => {
              proxyReq.setHeader("Accept-Encoding", "identity");
            });
          },
        },
      },
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      sourcemap: false,
      target: "es2022",
    },
  };
});
