/**
 * Hermetic OAuth env for the test worker (vitest.config.ts merges this).
 *
 * The pool reads `wrangler.test.toml` from the repo root, and wrangler's
 * dev-vars loader auto-loads `.dev.vars` from the config's directory —
 * that's the developer's REAL local secrets file. Without this pin, any
 * developer who has run scripts/capture-refresh-token.mjs leaks live
 * GOOGLE_* credentials into the test env and the suite's
 * "inspection is not configured → 503" expectation flips to 400.
 *
 * Explicit bindings win over the wrangler config merge, so pinning the
 * trio to empty strings keeps oauthConfigured(env) false in every test,
 * independent of any local files.
 */
export const oauthUnset: Record<string, string> = {
  GOOGLE_CLIENT_ID: "",
  GOOGLE_CLIENT_SECRET: "",
  GOOGLE_REFRESH_TOKEN: "",
  DEV_MOCK_DRIVE: "",
};
