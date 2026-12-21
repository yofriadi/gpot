export type Role = "admin" | "customer";
export type LinkType = "source" | "gp_share";
export type SourceStatus = "backing_up" | "backed_up" | "cancelled";

/** User as resolved from the session — the only identity source of truth. */
export interface SessionUser {
  id: number;
  email: string;
  name: string;
  role: Role;
}

export interface Env {
  DB: D1Database;
  SESSIONS: KVNamespace;
  /** Product usage analytics (Workers Analytics Engine; cloudflare.config.ts
   *  analytics_engine_datasets). Server-side telemetry written by
   *  src/analytics.ts — no cookies, no client-side script. Optional in the
   *  type because unit tests build partial envs; production always provides
   *  it, and every consumer no-ops without it. */
  ANALYTICS?: AnalyticsEngineDataset;
  /** Deployed origin (e.g. https://photos.example.com); used for origin
   *  validation and pinned as the OAuth `redirect_uri` base. Required for
   *  Google sign-in (both endpoints fail closed when it is missing/invalid). */
  APP_ORIGIN?: string;
  // --- Drive inspection OAuth (Worker secrets; never stored in D1) --------
  /** OAuth client id for the admin's Drive access (drive.readonly). */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Long-lived refresh token captured via the runbook consent flow. */
  GOOGLE_REFRESH_TOKEN?: string;
  // --- Google OAuth 2.0 / OIDC sign-in (dedicated sign-in GCP project) -----
  /** Sign-in Web Client id (openid email profile only; NOT the Drive client). */
  GOOGLE_AUTH_CLIENT_ID?: string;
  /** Sign-in Web Client secret (Worker secret; never in cloudflare.config.ts or D1). */
  GOOGLE_AUTH_CLIENT_SECRET?: string;
  // --- SumoPod Managed Payment (Worker secrets / vars; never stored in D1) -
  /** SumoPod API key (`X-Api-Key`). Required to create payment links. */
  SUMOPOD_PAY_API_KEY?: string;
  /** SumoPod API base URL. Defaults to `https://api-pay.sumopod.com`; set to
   *  `https://api-pay-sandbox.sumopod.com` for sandbox testing. */
  SUMOPOD_PAY_API_BASE_URL?: string;
  /** Svix signing secret (`whsec_...`) from SumoPod Managed Payment Settings. */
  SUMOPOD_WEBHOOK_SECRET?: string;
  /** Optional webhook token (`whtok_...`) from SumoPod Managed Payment Settings. */
  SUMOPOD_WEBHOOK_TOKEN?: string;
  /** Optional default `payment_method_type_code` (e.g. `qris` or `QRIS_INSTANT`). */
  SUMOPOD_PAY_METHOD?: string;
  // --- Upload progress webhook (local lumen-cli wrapper) -------------------
  /** Shared bearer token for POST /api/webhooks/upload-progress. */
  UPLOAD_PROGRESS_TOKEN?: string;
  /** LOCAL DEV ONLY: "1" enables the unauthenticated POST
   *  /api/inspection/cron-tick route (vite dev never fires the scheduled
   *  handler). Exists solely in .dev.vars — NEVER set in production. */
  DEV_CRON_TICK?: string;
  /** LOCAL DEV ONLY: "1" mocks Google Drive responses for offline smoke testing. */
  DEV_MOCK_DRIVE?: string;
  // --- Audit alert webhook (Worker secret; never in code) -----------------
  /** Ops webhook — Slack (`hooks.slack.com/...`), Discord
   *  (`discord.com/api/webhooks/...`), or Telegram
   *  (`https://api.telegram.org/bot<TOKEN>/sendMessage?chat_id=<ID>`) — that
   *  receives new critical audit_log rows on each 5-min cron tick (see
   *  src/alerts.ts). Unset disables alerting. */
  ALERT_WEBHOOK_URL?: string;
  /** Optional comma-separated override of the alerted audit actions
   *  (defaults to the money/ops-critical set in src/alerts.ts). */
  ALERT_AUDIT_ACTIONS?: string;
  // --- Sentry error monitoring (Worker secret; never in code) --------------
  /** Project DSN from sentry.io → Settings → Client Keys. Unset disables Sentry. */
  SENTRY_DSN?: string;
  /** Sentry environment label (defaults to "production" in Sentry when unset). */
  SENTRY_ENVIRONMENT?: string;
  /** Cloudflare version metadata binding; Sentry reads `.id` as the release. */
  CF_VERSION_METADATA?: { id: string };
}
