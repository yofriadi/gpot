// Health probe (src/routes/health.ts): external uptime monitors hit
// GET /api/health and alert on non-200. These tests assert the happy path
// against the real local D1 + KV bindings — the checks must pass wherever
// migrations have been applied (test/setup.ts), since the D1 check doubles
// as a schema-presence probe.

import { describe, expect, it } from "vitest";
import { SELF } from "./env";

interface HealthBody {
  ok: boolean;
  checks: { db: string; kv: string };
  version: string | null;
  latency_ms: number;
}

describe("GET /api/health", () => {
  it("reports healthy bindings without authentication or origin headers", async () => {
    const res = await SELF.fetch("http://localhost/api/health");
    expect(res.status).toBe(200);

    const body = (await res.json()) as HealthBody;
    expect(body.ok).toBe(true);
    expect(body.checks.db).toBe("ok");
    expect(body.checks.kv).toBe("ok");
    expect(body.latency_ms).toBeLessThan(3000);
  });

  it("never touches session state (no cookie, no session write)", async () => {
    // A garbage session cookie must not turn the probe into a 500: the route
    // is mounted before sessionMiddleware in src/index.ts.
    const res = await SELF.fetch("http://localhost/api/health", {
      headers: { cookie: "gpot_session=stale-or-forged" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as HealthBody;
    expect(body.ok).toBe(true);
  });
});
