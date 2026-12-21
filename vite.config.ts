import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { sentryCloudflareVitePlugin } from "@sentry/cloudflare/vite";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * LOCAL-DEV CRON TICKER: `vite dev` never invokes the Worker's scheduled
 * handler, so the automatic quotation pipeline (first-pass walks, metadata
 * polls, re-issues) would never run locally. This plugin simulates the
 * production trigger by POSTing the dev-only /api/inspection/cron-tick
 * route (which exists only when DEV_CRON_TICK=1 is set in .dev.vars) every
 * 30 seconds — production cadence is 5 minutes; local runs are shortened
 * for iteration. Silent when the route is absent, and inert in builds
 * (apply: "serve").
 */
function devCronTicker(): Plugin {
  const intervalMs = 30_000;
  return {
    name: "gpot:dev-cron-ticker",
    apply: "serve",
    configureServer(server) {
      const tick = async () => {
        const origin = server.resolvedUrls?.local?.[0] ?? "http://localhost:5173/";
        try {
          const res = await fetch(new URL("api/inspection/cron-tick", origin), {
            method: "POST",
            // originValidation requires a same-origin marker on POSTs.
            headers: { origin: origin.replace(/\/$/, "") },
          });
          if (res.ok) {
            const body = (await res.json()) as { advanced: { id: number; reason: string; outcome: string } | null };
            if (body.advanced) {
              server.config.logger.info(
                `\u001b[36m[cron-tick]\u001b[0m source ${body.advanced.id} (${body.advanced.reason}) \u2192 ${body.advanced.outcome}`,
                { timestamp: true },
              );
            }
          }
        } catch {
          // Dev server restarting or worker not warm yet — the next tick retries.
        }
      };
      const first = setTimeout(tick, 5_000);
      const timer = setInterval(tick, intervalMs);
      server.httpServer?.once("close", () => {
        clearTimeout(first);
        clearInterval(timer);
      });
    },
  };
}

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src/app", import.meta.url)),
    },
  },
  plugins: [
    devCronTicker(),
    tailwindcss(),
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    // Sentry: wraps the Worker entry (src/worker.ts) with withSentry at build
    // time, sourcing options from the co-located src/instrument.server.ts.
    sentryCloudflareVitePlugin(),
    // Sentry source-map upload: only when SENTRY_AUTH_TOKEN is set (e.g. in
    // the deploy shell), so plain local builds don't attempt uploads.
    ...(process.env.SENTRY_AUTH_TOKEN
      ? [
          sentryVitePlugin({
            org: "got-nm",
            project: "gpot",
            authToken: process.env.SENTRY_AUTH_TOKEN,
          }),
        ]
      : []),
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
  build: {
    // Hidden source maps: emitted for Sentry upload, no sourceMappingURL in
    // the public bundles.
    sourcemap: "hidden",
  },
});
