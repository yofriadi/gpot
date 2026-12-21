import { Hono } from "hono";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import authRoutes from "./routes/auth";
import userRoutes from "./routes/users";
import linkRoutes from "./routes/links";
import meRoutes from "./routes/me";
import auditRoutes from "./routes/audit";
import billingRoutes from "./routes/billing";
import inspectionRoutes, { cronAdvanceOne } from "./routes/inspection";
import healthRoutes from "./routes/health";
import webhookRoutes from "./routes/webhooks";
import { errorHandler, notFoundHandler } from "./middleware/error";
import { sessionMiddleware } from "./middleware/session";
import { originValidation } from "./middleware/origin";
import { track } from "./analytics";
import type { Env, SessionUser } from "./types";

const app = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

app.use(logger());
app.use(secureHeaders());

// Uptime probe (docs/uptime-monitoring.md): GET /api/health verifies the D1
// and KV bindings and reports 200/503 for external monitors. Mounted before
// sessionMiddleware (a probe must never touch session state — a stale cookie
// plus a transient KV failure would 500 the check) and before the telemetry
// middleware (keeps 1-minute probe traffic out of the Analytics Engine
// metrics). GET-only and unauthenticated: it exposes pass/fail per
// dependency, no data, and needs no CSRF origin header.
app.route("/api/health", healthRoutes);

app.use("*", sessionMiddleware());

// API request telemetry (src/analytics.ts): one Analytics Engine data point
// per request — method, normalized route, status, duration, actor. Registered
// after sessionMiddleware so the resolved user is available, and before every
// router so webhook traffic is counted too. Path segments that are ids
// (numeric or UUID) collapse to :id/:uuid to keep the route dimension's
// cardinality low. Writes are synchronous fire-and-forget; failures are
// swallowed inside track().
app.use("*", async (c, next) => {
  const start = Date.now();
  await next();
  const route = c.req.path
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":uuid")
    .replace(/\/\d+(?=\/|$)/g, "/:id");
  track(c.env, {
    event: "api.request",
    userId: c.get("user")?.id ?? null,
    dims: [c.req.method, route, String(c.res.status)],
    value: Date.now() - start,
  });
});

// Google sign-in only: there is no signup/registration form anywhere. Accounts
// are created by the seed script, by the admin (`POST /api/users`), or on first
// verified Google login (customer self-signup). Unmounted paths under /api
// simply 404 via `notFoundHandler`; cross-site mutations are rejected at 403 by
// `originValidation()` below.

// Server-to-server payment webhooks (SumoPod Managed Payment): authenticated
// cryptographically via Svix HMAC-SHA256 signature and/or X-Webhook-Token
// rather than browser CSRF origin headers. Mounted before originValidation().
app.route("/api/webhooks", webhookRoutes);

// Layer 1 against CSRF: every mutating /api request must be same-origin
// (SameSite=Lax cookies are layer 2).
app.use("/api/*", originValidation());

// Sub-routers apply their own auth guards (sign-in is public; /api/auth/me
// answers 401 when unauthenticated; admin routers 403 customers).
app.route("/api/auth", authRoutes);
app.route("/api/users", userRoutes);
app.route("/api/links", linkRoutes);
app.route("/api/me", meRoutes);
app.route("/api/audit", auditRoutes);
app.route("/api/billing", billingRoutes);
// LOCAL-DEV CRON TICK — `vite dev` (Cloudflare vite plugin) serves the
// fetch handler but never invokes the scheduled one, so the automatic
// quotation pipeline (first-pass walks, metadata polls, re-issues) cannot
// run locally without this. Enabled ONLY by DEV_CRON_TICK=1, a var that
// exists solely in .dev.vars (never a production secret). Unauthenticated
// by design: it simulates the cron actor exactly like the production
// trigger — the same one-source-per-tick, priority-ordered advance.
// Registered before the admin-gated mount so it matches first.
app.post("/api/inspection/cron-tick", async (c) => {
  if (c.env.DEV_CRON_TICK !== "1") return c.notFound();
  const advanced = await cronAdvanceOne(c.env);
  return c.json({ ok: true, advanced });
});
// Sentry verification (LOCAL DEV ONLY): guarded by the same .dev.vars-only
// toggle as cron-tick above. Returns 500 → errorHandler → Sentry
// captureException, exercising the handled-error path. Delete after first
// successful verification in the Sentry Issues tab.
app.get("/api/debug-sentry", (c) => {
  if (c.env.DEV_CRON_TICK !== "1") return c.notFound();
  throw new Error("Sentry Test Error (debug-sentry)");
});
app.route("/api/inspection", inspectionRoutes);

app.notFound(notFoundHandler);
app.onError(errorHandler);

export default app;
