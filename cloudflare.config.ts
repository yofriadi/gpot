import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "gpot",
    entrypoint: "./src/worker.ts",
    compatibilityDate: "2026-08-01",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: false,
    domains: ["gpot.web.id"],
    assets: {
      notFoundHandling: "none",
      runWorkerFirst: ["/api/*"],
    },
    observability: {
      enabled: true,
    },
    triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })],
    env: {
      DB: bindings.d1({
        name: "gpot",
        id: "93ba45de-ded8-469c-9fd4-98ada48932a4",
      }),
      SESSIONS: bindings.kv({
        id: "054533420b6247189febfd19628bcd30",
      }),
      // Product usage analytics (Workers Analytics Engine) — server-side
      // telemetry written by src/analytics.ts: per-request API metrics (Hono
      // middleware in src/index.ts) and one data point per committed
      // audit_log row (5-min cron scan, trackNewAuditEvents). No cookies and
      // no client-side script. Query via the Analytics Engine SQL API.
      ANALYTICS: bindings.analyticsEngineDataset(),
      // Worker secrets (production via `cf workers secrets update <name>
      // --type secret_text --text <value>`; local via `.dev.vars`).
      // The plugin only injects `.dev.vars` values into bindings declared here
      // as secrets, so every env key read from `Env` must be listed.
      APP_ORIGIN: bindings.secret(),
      GOOGLE_CLIENT_ID: bindings.secret(),
      GOOGLE_CLIENT_SECRET: bindings.secret(),
      GOOGLE_REFRESH_TOKEN: bindings.secret(),
      GOOGLE_AUTH_CLIENT_ID: bindings.secret(),
      GOOGLE_AUTH_CLIENT_SECRET: bindings.secret(),
      SUMOPOD_PAY_API_KEY: bindings.secret(),
      SUMOPOD_PAY_API_BASE_URL: bindings.secret(),
      SUMOPOD_WEBHOOK_SECRET: bindings.secret(),
      SUMOPOD_WEBHOOK_TOKEN: bindings.secret(),
      SUMOPOD_PAY_METHOD: bindings.secret(),
      UPLOAD_PROGRESS_TOKEN: bindings.secret(),
      // Sentry error monitoring (dsn from sentry.io project; unset = disabled,
      // which is the local-dev default so dev noise doesn't reach Sentry).
      SENTRY_DSN: bindings.secret(),
      SENTRY_ENVIRONMENT: bindings.secret(),
      // Cloudflare version metadata — the Sentry SDK reads `.id` from this
      // binding to tag every event with the deployed release automatically.
      CF_VERSION_METADATA: bindings.versionMetadata(),
      // Local-dev-only toggles; unset in production.
      DEV_CRON_TICK: bindings.secret(),
      DEV_MOCK_DRIVE: bindings.secret(),
    },
  },
});
