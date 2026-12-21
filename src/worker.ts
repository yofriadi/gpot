import { createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import { createServerEntry } from "@tanstack/react-start/server-entry";
import * as Sentry from "@sentry/cloudflare";
import app from "./index";
import { cronAdvanceOne } from "./routes/inspection";
import { alertOnNewAuditEvents } from "./alerts";
import { trackNewAuditEvents } from "./analytics";
import { applySecurityHeaders } from "./security-headers";
import type { Env } from "./types";

// TanStack Start SSR handler: serves the prerendered landing + app routes.
// createStartHandler returns a plain (request, opts) => Response function;
// createServerEntry wraps a { fetch } object — hence the object literal.
const startHandler = createServerEntry({
  fetch: createStartHandler({ handler: defaultStreamHandler }),
});

// NOTE: Sentry instrumentation happens at build time — sentryCloudflareVitePlugin
// (vite.config.ts) wraps this default export with withSentry, sourcing options
// from src/instrument.server.ts. Uncaught errors in SSR, the Hono API, and the
// scheduled cron are reported automatically; errors caught inside the app are
// reported explicitly in errorHandler (src/middleware/error.ts) and the cron
// .catch below.
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);

    // The mounted Hono API: routes, middleware, and origin validation are
    // unchanged; bindings arrive as c.env via app.fetch.
    if (pathname.startsWith("/api/")) {
      return app.fetch(request, env, ctx);
    }

    const response = await startHandler.fetch(request);
    // The asset layer used to add these on every HTML response; now that the
    // Worker serves all document requests, add them here too.
    return applySecurityHeaders(response);
  },

  /**
   * Inspection auto-advance (5-min Cron): advances AT MOST ONE source per
   * tick, claimed by (priority, updated_at ASC): released/expired running
   * work, first-pass walks, metadata polls, then database-only pricing
   * (missing first quotes and cooldown reissues). Each invocation includes
   * selection reads and pricing retries in its subrequest budget.
   */
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      cronAdvanceOne(env).catch((err) => {
        console.error("[cron] inspection:", err);
        // .catch swallows the error, so build-time withSentry never sees it —
        // report here.
        Sentry.captureException(err, { tags: { area: "cron-inspection" } });
      }),
    );
    // Audit alert scan (src/alerts.ts): posts new money/ops-critical audit_log
    // rows (payment.webhook_unapplied, payment.session_failed, …) to the ops
    // webhook. No-op without ALERT_WEBHOOK_URL.
    ctx.waitUntil(
      alertOnNewAuditEvents(env).catch((err) => {
        console.error("[cron] audit alerts:", err);
        Sentry.captureException(err, { tags: { area: "cron-audit-alerts" } });
      }),
    );
    // Audit-event telemetry (src/analytics.ts): one Analytics Engine data
    // point per committed audit_log row since the last tick. No-op without
    // the ANALYTICS binding.
    ctx.waitUntil(
      trackNewAuditEvents(env).catch((err) => {
        console.error("[cron] audit analytics:", err);
        Sentry.captureException(err, { tags: { area: "cron-audit-analytics" } });
      }),
    );
  },
};
