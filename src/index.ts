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
import { errorHandler, notFoundHandler } from "./middleware/error";
import { sessionMiddleware } from "./middleware/session";
import { originValidation } from "./middleware/origin";
import type { Env, SessionUser } from "./types";

const app = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

app.use(logger());
app.use(secureHeaders());
app.use("*", sessionMiddleware());

// Spec: no signup/registration exists anywhere. Any path under /api whose
// segments include signup/register/registration gets a plain 404 — before
// origin validation, so even cross-site probes see 404 (not 403).
const RESERVED_SEGMENTS = new Set(["signup", "register", "registration"]);
app.use("/api/*", async (c, next) => {
  const segments = new URL(c.req.url).pathname.split("/").filter(Boolean);
  // ["api", ...rest]: check every segment after the /api prefix.
  const rest = segments.slice(segments.indexOf("api") + 1);
  if (rest.some((seg) => RESERVED_SEGMENTS.has(seg.toLowerCase()))) {
    return c.json({ error: "Not found" }, 404);
  }
  await next();
});

// Layer 1 against CSRF: every mutating /api request must be same-origin
// (SameSite=Lax cookies are layer 2).
app.use("/api/*", originValidation());

// Sub-routers apply their own auth guards (login is public; /api/auth/me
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
app.route("/api/inspection", inspectionRoutes);

app.notFound(notFoundHandler);
app.onError(errorHandler);

export default app;
