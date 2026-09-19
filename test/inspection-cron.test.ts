import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { advanceInspection, pickCronCandidate, PAUSE_KEY, type CronClaimReason } from "../src/billing/inspection";
import { FakeDrive, T0, DAY, createCustomer, createSource, makeDeps, photo, firstRow } from "./billing-helpers";
import { stamp } from "../src/billing/time";

beforeEach(async () => {
  await env.DB.prepare("UPDATE links SET status='cancelled' WHERE type='source'").run();
  await env.SESSIONS.delete(PAUSE_KEY);
});

interface Case {
  name: string;
  cursorHours?: number | null;
  pending?: boolean;
  billable?: boolean;
  quote?: "issued" | "stale" | "paid" | "draft" | "void";
  issuedHours?: number;
  unsettled?: boolean;
  paid?: boolean;
  cancelled?: boolean;
  running?: boolean;
  leaseHours?: number | null;
  expected: CronClaimReason | null;
}
async function seed(c: Case): Promise<number> {
  const id = await createSource(await createCustomer(), crypto.randomUUID(), c.cancelled ? "cancelled" : "backing_up");
  await env.DB.prepare(`UPDATE links SET last_completed_inspection_at=?, inspection_state=?, lease_owner=?, lease_expires_at=?, billing_ok=?, billing_unsettled=? WHERE id=?`)
    .bind(c.cursorHours === null ? null : stamp(T0 - (c.cursorHours ?? 1) * 3600000), c.running ? "running" : "idle", c.running && c.leaseHours !== null ? "old" : null, c.running && c.leaseHours !== null ? stamp(T0 + (c.leaseHours ?? -1) * 3600000) : null, c.paid ? 1 : 0, c.unsettled ? 1 : 0, id).run();
  for (const pending of [false, true]) {
    if (pending ? !c.pending : c.billable === false) continue;
    await env.DB.prepare(`INSERT INTO ledger_entries (source_link_id,drive_file_id,file_name,mime,bytes,width,height,pending_metadata,drive_modified_time,metered_at)
      VALUES (?, ?, 'p.jpg', 'image/jpeg', 1000, 100, 100, ?, '2026-07-01', '2026-07-01 00:00:00')`).bind(id, pending ? "pending" : "billable", pending ? 1 : 0).run();
  }
  if (c.quote) await env.DB.prepare(`INSERT INTO quotes (source_link_id,rate_card_version,photo_count,video_count,bytes,amount_idr,status,issued_at)
    VALUES (?,4,1,0,1000,13,?,?)`).bind(id, c.quote, c.quote === "draft" ? null : stamp(T0 - (c.issuedHours ?? 25) * 3600000)).run();
  return id;
}

const cases: Case[] = [
  { name: "held inside 24h", pending: true, expected: "held" },
  { name: "held past 24h", pending: true, cursorHours: 25, expected: "held" },
  { name: "issued subset still polls pending", pending: true, cursorHours: 25, quote: "issued", expected: "held" },
  { name: "no pending with current quote", quote: "issued", expected: null },
  { name: "missing price at exact 168h polling cutoff", pending: true, cursorHours: 168, expected: "needs_new_price" },
  { name: "missing price after polling expired", pending: true, cursorHours: 169, expected: "needs_new_price" },
  { name: "issued subset stops polling at cutoff without repricing", pending: true, cursorHours: 168, quote: "issued", expected: null },
  { name: "pending stale still respects cooldown after cutoff", pending: true, cursorHours: 169, quote: "stale", issuedHours: 23, expected: null },
  { name: "pending only stops polling without an empty quote", pending: true, billable: false, cursorHours: 169, expected: null },
  { name: "stale beyond cooldown", quote: "stale", expected: "needs_new_price" },
  { name: "stale at exact cooldown", quote: "stale", issuedHours: 24, expected: "needs_new_price" },
  { name: "stale inside cooldown", quote: "stale", issuedHours: 23, expected: null },
  { name: "paid and unsettled", quote: "paid", unsettled: true, expected: "needs_new_price" },
  { name: "paid and settled", quote: "paid", paid: true, expected: null },
  { name: "active recovery draft", quote: "draft", expected: null },
  { name: "empty source", billable: false, expected: null },
  { name: "completed source awaiting first quote", expected: "needs_new_price" },
  { name: "void recovery needs price", quote: "void", expected: "needs_new_price" },
  { name: "never completed first pass", cursorHours: null, expected: "first_pass" },
  { name: "running lease expired", running: true, leaseHours: -1, expected: "expired_lease" },
  { name: "running lease released at checkpoint", running: true, leaseHours: null, expected: "expired_lease" },
  { name: "running live lease", running: true, leaseHours: 1, expected: null },
  { name: "cancelled never inspected", cursorHours: null, cancelled: true, expected: null },
  { name: "cancelled poll", pending: true, cancelled: true, expected: null },
  { name: "cancelled stale", quote: "stale", cancelled: true, expected: null },
  { name: "cancelled running", running: true, cancelled: true, expected: null },
];

describe("4.8 cron predicate matrix", () => {
  it.each(cases)("$name", async (c) => {
    const id = await seed(c);
    expect(await pickCronCandidate(env.DB, T0)).toEqual(c.expected ? { id, reason: c.expected } : null);
  });

  it("expired/released work wins over first pass, polls, and pricing, regardless of age", async () => {
    const stale = await seed({ name: "stale", quote: "stale", expected: "needs_new_price" });
    const pending = await seed({ name: "pending", pending: true, expected: "held" });
    const first = await seed({ name: "first", cursorHours: null, expected: "first_pass" });
    const expired = await seed({ name: "expired", running: true, expected: "expired_lease" });
    await env.DB.prepare("UPDATE links SET updated_at='2020-01-01' WHERE id=?").bind(stale).run();
    for (const [id, reason] of [[expired, "expired_lease"], [first, "first_pass"], [pending, "held"], [stale, "needs_new_price"]] as const) {
      expect(await pickCronCandidate(env.DB, T0)).toEqual({ id, reason });
      await env.DB.prepare("UPDATE links SET status='cancelled' WHERE id=?").bind(id).run();
    }
  });

  it("9.3 cron resumes a released multi-page checkpoint without restarting its pass", async () => {
    const drive = new FakeDrive();
    drive.pageSize = 1;
    drive.setRoot("checkpoint", Array.from({ length: 6 }, (_, i) => photo(String(i), "p.jpg", 100, 100, "2026-07-01")));
    const id = await createSource(await createCustomer(), "checkpoint");
    const first = await advanceInspection(await makeDeps(drive, T0), id, "cron");
    expect(first.outcome).toBe("checkpointed");
    expect(await pickCronCandidate(env.DB, T0 + DAY)).toEqual({ id, reason: "expired_lease" });
    const second = await advanceInspection(await makeDeps(drive, T0 + DAY), id, "continue");
    expect(second.outcome).toBe("completed");
    expect(second.pages).toBe(1);
    expect(await firstRow("SELECT last_completed_inspection_at FROM links WHERE id=?", id)).toEqual({ last_completed_inspection_at: stamp(T0) });
  });

  it("9.3 a permanently invalid Drive URL is failed and stops blocking first passes", async () => {
    const id = await seed({ name: "bad", cursorHours: null, expected: "first_pass" });
    await env.DB.prepare("UPDATE links SET url='https://drive.google.com/not-a-folder' WHERE id=?").bind(id).run();
    const result = await advanceInspection(await makeDeps(new FakeDrive(), T0), id, "cron");
    expect(result.outcome).toBe("rejected");
    expect(await firstRow("SELECT inspection_state FROM links WHERE id=?", id)).toEqual({ inspection_state: "failed" });
    expect(await pickCronCandidate(env.DB, T0 + DAY)).toBeNull();
  });

  it.each(["folder", "error", "non-folder"])("folder resolution cannot act on a concurrently edited URL (%s)", async (response) => {
    const id = await createSource(await createCustomer(), "old");
    await env.DB.prepare("UPDATE links SET url='https://drive.google.com/open?id=old' WHERE id=?").bind(id).run();
    const drive = new FakeDrive();
    drive.getMimeType = async () => {
      await env.DB.prepare("UPDATE links SET url='https://drive.google.com/drive/folders/new' WHERE id=?").bind(id).run();
      if (response === "error") throw new Error("obsolete Drive failure");
      return response === "folder" ? "application/vnd.google-apps.folder" : "image/jpeg";
    };
    const result = await advanceInspection(await makeDeps(drive, T0), id, "cron");
    expect(result.outcome).toBe("busy");
    expect(await firstRow("SELECT inspection_state,failed_reason FROM links WHERE id=?", id)).toEqual({ inspection_state: "idle", failed_reason: null });
    expect(drive.listCalls).toBe(0);
    expect(await firstRow("SELECT id FROM audit_log WHERE action IN ('inspection.start','inspection.fail') AND entity_id=?", String(id))).toBeNull();
  });
});
