import { bindings, defineConfig } from "cf/config";

// Test-only cf config: vitest imports the Hono API worker directly
// (src/index.ts). The Start SSR worker (src/worker.ts) needs the Vite-built
// router entry, which does not exist under the vitest pool.
export default defineConfig({
  worker: {
    name: "gpot",
    entrypoint: "./src/index.ts",
    compatibilityDate: "2026-08-01",
    compatibilityFlags: ["nodejs_compat"],
    env: {
      // Placeholder ids: local-only resources created by the vitest pool.
      DB: bindings.d1({
        name: "gpot",
        id: "REPLACE_WITH_D1_DATABASE_ID",
      }),
      SESSIONS: bindings.kv({ id: "REPLACE_WITH_KV_NAMESPACE_ID" }),
      // Product usage analytics (Workers Analytics Engine) — mirrors
      // cloudflare.config.ts so the Hono API's analytics writes
      // (src/analytics.ts) have a local dataset under the vitest pool;
      // data points are write-only.
      ANALYTICS: bindings.analyticsEngineDataset(),
      // No secret bindings: the hermetic test env lives in vitest.config.ts
      // (test/oauth-unset.ts pins GOOGLE_*/APP_ORIGIN to empty strings).
    },
  },
});
