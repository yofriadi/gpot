import { defineCloudflareOptions } from "@sentry/cloudflare";
import type { Env } from "./types";

/**
 * Sentry options for the Worker — picked up at build time by
 * sentryCloudflareVitePlugin (which wraps src/worker.ts with withSentry).
 *
 * The DSN arrives as a secret binding (cf secret put SENTRY_DSN) rather than
 * inline, so local dev (unset) keeps the SDK disabled — dev errors never
 * reach Sentry unless you explicitly add the DSN to .dev.vars.
 */
export default defineCloudflareOptions<Env>((env) => ({
  dsn: env.SENTRY_DSN,
  environment: env.SENTRY_ENVIRONMENT,
  // Release is auto-detected from the CF_VERSION_METADATA binding (see
  // cloudflare.config.ts) — no need to set it here.
  // Lower if trace volume gets costly; errors are always captured at 100%.
  tracesSampleRate: 0.2,
}));
