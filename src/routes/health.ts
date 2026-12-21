/**
 * Uptime/health probe for external monitors (Better Stack, UptimeRobot, ...).
 *
 * Mounted before `sessionMiddleware()` in `src/index.ts` so a probe never
 * touches session state (a stale cookie plus a transient KV failure would
 * turn a health check into a 500), and before the API telemetry middleware
 * so 1-minute probe traffic stays out of the Analytics Engine API metrics.
 *
 * Unauthenticated by design: it exposes only pass/fail per dependency, no
 * data. A monitor should alert on non-200; the body is for humans debugging
 * WHICH dependency failed. Each check is raced against a timeout so a hung
 * D1/KV call degrades to a fast 503 instead of holding the probe open.
 */

import { Hono } from "hono";
import type { Env, SessionUser } from "../types";

const healthRoutes = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

/** Per-check budget; must stay well under typical monitor timeouts (5-10s). */
const CHECK_TIMEOUT_MS = 3_000;

type CheckStatus = "ok" | "timeout" | `error: ${string}`;

/** Race a dependency check against the timeout; never throws. */
async function check(label: string, run: () => Promise<void>): Promise<CheckStatus> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<CheckStatus>((resolve) => {
    timer = setTimeout(() => resolve("timeout"), CHECK_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([
      run().then(
        () => "ok" as const,
        (err: unknown) => `error: ${label}: ${err instanceof Error ? err.message : String(err)}` as const,
      ),
      timeout,
    ]);
    return result;
  } finally {
    clearTimeout(timer);
  }
}

healthRoutes.get("/", async (c) => {
  const started = Date.now();

  // D1: a trivial query proves the binding, the connection, and (because the
  // table exists via migrations) that the schema is deployed.
  const db = await check("d1", async () => {
    const row = await c.env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    if (row?.ok !== 1) throw new Error("unexpected result");
  });

  // KV: a read on a dedicated probe key (normally absent — the read itself is
  // the test; sessions are never written here). Exercises the same namespace
  // the session middleware depends on.
  const kv = await check("kv", async () => {
    await c.env.SESSIONS.get("health:probe");
  });

  // Deployed version (version metadata binding) so the monitor's incident
  // timeline shows which release was live when degradation started.
  const version = c.env.CF_VERSION_METADATA?.id ?? null;

  const ok = db === "ok" && kv === "ok";
  return c.json(
    { ok, checks: { db, kv }, version, latency_ms: Date.now() - started },
    ok ? 200 : 503,
  );
});

export default healthRoutes;
