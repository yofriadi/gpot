/**
 * Hermetic OAuth env for the test worker (vitest.config.ts merges this).
 *
 * The pool reads `cloudflare.config.test.ts` from the repo root, and the
 * pool's dev-vars loader auto-loads `.dev.vars` from the config's directory —
 * that's the developer's REAL local secrets file. Without this pin, any
 * developer who has run scripts/capture-refresh-token.mjs leaks live
 * GOOGLE_* credentials into the test env and the suite's
 * "inspection is not configured → 503" expectation flips to 400.
 *
 * Explicit bindings win over the cf config merge, so pinning the
 * trio to empty strings keeps oauthConfigured(env) false in every test,
 * independent of any local files.
 *
 * The Google sign-in credentials are pinned empty too: they live in a
 * dedicated sign-in-only GCP project, and the OAuth integration tests supply
 * their own values through the per-test env object. APP_ORIGIN is pinned
 * empty so `originValidation()` keeps falling back to the request origin
 * while `parseValidatedOAuthOrigin("")` fails closed for Google sign-in.
 */
export const oauthUnset: Record<string, string> = {
  GOOGLE_CLIENT_ID: "",
  GOOGLE_CLIENT_SECRET: "",
  GOOGLE_REFRESH_TOKEN: "",
  GOOGLE_AUTH_CLIENT_ID: "",
  GOOGLE_AUTH_CLIENT_SECRET: "",
  APP_ORIGIN: "",
  DEV_MOCK_DRIVE: "",
  SUMOPOD_PAY_API_KEY: "",
  SUMOPOD_PAY_API_BASE_URL: "",
  SUMOPOD_WEBHOOK_SECRET: "",
  SUMOPOD_WEBHOOK_TOKEN: "",
  SUMOPOD_PAY_METHOD: "",
  UPLOAD_PROGRESS_TOKEN: "",
};
