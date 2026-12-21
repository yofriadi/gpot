import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { AUDIT_CURSOR_KEY, trackNewAuditEvents } from "../src/analytics";
import type { Env } from "../src/types";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM audit_log").run();
  await env.SESSIONS.delete(AUDIT_CURSOR_KEY);
});

async function insertAudit(action: string): Promise<number> {
  const res = await env.DB.prepare(
    `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail)
     VALUES (1, ?, 'link', '1', NULL)`,
  )
    .bind(action)
    .run();
  return res.meta.last_row_id;
}

describe("trackNewAuditEvents", () => {
  it("no-ops without the ANALYTICS binding and leaves the cursor untouched", async () => {
    await insertAudit("link.create");
    const envNoAnalytics = { ...env, ANALYTICS: undefined } as unknown as Env;
    expect(await trackNewAuditEvents(envNoAnalytics)).toBe(0);
    expect(await env.SESSIONS.get(AUDIT_CURSOR_KEY)).toBeNull();
  });

  it("baselines at head on first run without emitting history", async () => {
    const id = await insertAudit("link.create");
    expect(await trackNewAuditEvents(env)).toBe(0);
    expect(await env.SESSIONS.get(AUDIT_CURSOR_KEY)).toBe(String(id));
  });

  it("emits one data point per new row and advances the cursor", async () => {
    await insertAudit("link.create");
    expect(await trackNewAuditEvents(env)).toBe(0); // baseline pass

    await insertAudit("payment.record");
    const last = await insertAudit("inspection.complete");
    expect(await trackNewAuditEvents(env)).toBe(2);
    expect(await env.SESSIONS.get(AUDIT_CURSOR_KEY)).toBe(String(last));

    // Nothing new since the last tick: the next scan emits nothing.
    expect(await trackNewAuditEvents(env)).toBe(0);
  });
});
