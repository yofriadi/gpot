import { createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import { createServerEntry } from "@tanstack/react-start/server-entry";
import app from "./index";
import { cronAdvanceOne } from "./routes/inspection";
import { applySecurityHeaders } from "./security-headers";
import type { Env } from "./types";

// TanStack Start SSR handler: serves the prerendered landing + app routes.
// createStartHandler returns a plain (request, opts) => Response function;
// createServerEntry wraps a { fetch } object — hence the object literal.
const startHandler = createServerEntry({
  fetch: createStartHandler({ handler: defaultStreamHandler }),
});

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
    ctx.waitUntil(cronAdvanceOne(env).catch((err) => console.error("[cron] inspection:", err)));
  },
};
