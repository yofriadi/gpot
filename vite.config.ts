import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src/app", import.meta.url)),
    },
  },
  plugins: [
    tailwindcss(),
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    tanstackStart({
      // The Start app lives under src/app (src/routes is the Hono API).
      srcDirectory: "src/app",
      start: { entry: "./start.ts" },
      router: {
        entry: "./router.tsx",
        routesDirectory: "routes",
        generatedRouteTree: "routeTree.gen.ts",
      },
      // Landing page is prerendered at build time.
      prerender: {
        enabled: true,
        filter: (page) => page.path === "/",
      },
    }),
    viteReact(),
  ],
});
