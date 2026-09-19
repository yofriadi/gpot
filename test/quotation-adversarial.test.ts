import { beforeEach, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { advanceInspection, PAUSE_KEY } from "../src/billing/inspection";
import { DriveApiError } from "../src/billing/drive";
import { autoIssueQuote, createQuote, createRateCardVersion, issueQuote, recordPayment, resolveLedgerEntry, sourceBillingPanel } from "../src/billing/quotes";
import { billingPanelView, normalizeBillingPanel } from "../src/app/billing-panel";
import type { BillingPanel, QuoteRow } from "../src/app/api";
import { FakeDrive, T0, DAY, iso, photo, videoPending, createCustomer, createSource, makeDeps, firstRow, allRows, adminActor } from "./billing-helpers";

beforeEach(async () => {
  await env.SESSIONS.delete(PAUSE_KEY);
  await env.DB.prepare("UPDATE links SET status='cancelled' WHERE type='source'").run();
});

it("Retry resolves and walks an open-id reinspection that failed before claiming, even after a metadata failure", async () => {
  const drive = new FakeDrive();
  const root = crypto.randomUUID();
  drive.setRoot(root, [photo("a", "a.jpg", 100, 100, iso(T0 - DAY))]);
  const id = await createSource(await createCustomer(), root);
  await env.DB.prepare("UPDATE links SET url=? WHERE id=?").bind(`https://drive.google.com/open?id=${root}`, id).run();
  expect((await advanceInspection(await makeDeps(drive, T0), id, "inspect")).outcome).toBe("completed");
  // An older metadata failure must not override the most recent tree failure.
  await env.DB.prepare(`INSERT INTO audit_log (actor_user_id,action,entity_type,entity_id,detail)
    VALUES (?,'inspection.fail','inspection',?,'{"metadataOnly":true}')`).bind((await adminActor()).id, String(id)).run();
  drive.folders.get(root)!.push(photo("growth", "growth.jpg", 100, 100, iso(T0 + DAY)));
  drive.nextError = new DriveApiError("permission", 404, "temporarily unshared");
  expect((await advanceInspection(await makeDeps(drive, T0 + 2 * DAY), id, "inspect")).outcome).toBe("failed");
  const before = { lists: drive.listCalls, gets: drive.getCalls };
  expect((await advanceInspection(await makeDeps(drive, T0 + 3 * DAY), id, "retry")).outcome).toBe("completed");
  expect(drive.listCalls).toBe(before.lists + 1);
  expect(drive.getCalls).toBe(before.gets + 1);
  expect(await allRows("SELECT drive_file_id FROM ledger_entries WHERE source_link_id=? ORDER BY drive_file_id", id))
    .toEqual([{ drive_file_id: "a" }, { drive_file_id: "growth" }]);
});

it("a transient Drive error resolving an open-id source stays claimable instead of failing", async () => {
  const drive = new FakeDrive();
  const root = crypto.randomUUID();
  drive.setRoot(root, [photo("a", "a.jpg", 100, 100, iso(T0 - DAY))]);
  const id = await createSource(await createCustomer(), root);
  await env.DB.prepare("UPDATE links SET url=? WHERE id=?").bind(`https://drive.google.com/open?id=${root}`, id).run();
  // Pre-claim folder resolution hits a 429: nothing was claimed yet, so the
  // source must stay idle/claimable (cron tier 2 retries it) rather than
  // being parked in `failed` outside every cron tier.
  drive.nextError = new DriveApiError("transient", 429, "quota");
  const result = await advanceInspection(await makeDeps(drive, T0), id, "inspect");
  expect(result.outcome).toBe("busy");
  expect(await firstRow("SELECT inspection_state, failed_reason, lease_owner FROM links WHERE id=?", id))
    .toMatchObject({ inspection_state: "idle", failed_reason: null, lease_owner: null });
  expect(await allRows("SELECT id FROM audit_log WHERE action='inspection.fail' AND entity_id=?", String(id))).toEqual([]);
  // The next tick resolves the folder and completes the pass.
  expect((await advanceInspection(await makeDeps(drive, T0 + DAY), id, "inspect")).outcome).toBe("completed");
});

it("cached clients can create, reload and issue a recovery draft while new clients hide it", async () => {
  const drive = new FakeDrive();
  const root = crypto.randomUUID();
  const id = await createSource(await createCustomer(), root);
  drive.setRoot(root, [photo("p", "p.jpg", 100, 100, iso(T0 - DAY)), videoPending("v", "v.mp4", iso(T0 - DAY))]);
  await advanceInspection(await makeDeps(drive, T0), id, "inspect");
  // Removing the pending row models metadata draining before a subsequent cron tick.
  await env.DB.prepare("DELETE FROM ledger_entries WHERE source_link_id=? AND pending_metadata=1").bind(id).run();
  const actor = await adminActor();
  const created = await createQuote(env.DB, id, actor, undefined);
  const panel = await sourceBillingPanel(env.DB, id) as BillingPanel;
  expect(panel.activeQuote).toMatchObject({ id: created.quote.id, status: "draft" });
  const view = billingPanelView(normalizeBillingPanel(panel));
  expect(view.payableQuote).toBeNull();
  expect(view.visibleQuotes).toEqual([]);
  expect(panel.googleReference).toMatchObject({ sourceKind: "ledger", amountIdr: null });
  expect(panel.quotation?.state).toBe("awaiting_quote");
  await issueQuote(env.DB, panel.activeQuote!.id, actor, T0 + DAY);
  expect((await sourceBillingPanel(env.DB, id)).activeQuote?.status).toBe("issued");
});

it.each([false, true])("legacy draft-derived reference uses only published quotes or live ledger (history=%s)", async (withHistory) => {
  const id = await createSource(await createCustomer(), crypto.randomUUID());
  const panel = await sourceBillingPanel(env.DB, id) as BillingPanel;
  const draft: QuoteRow = { id: 2, sourceLinkId: id, rateCardVersion: 4, status: "draft", photoCount: 1, videoCount: 0,
    bytes: 100_000_000_000, amountIdr: 999999, fixedFeeIdr: 0, itemsIdr: 999999, bytesIdr: 0, itemBreakdown: null,
    createdAt: "2026-08-01 00:00:00", issuedAt: null, paidAt: null };
  const published: QuoteRow = { ...draft, id: 1, status: "paid", amountIdr: 123, bytes: 20_000_000_000, issuedAt: "2026-07-01 00:00:00" };
  const normalized = normalizeBillingPanel({ ...panel, quotation: undefined, pinnedRateCards: undefined,
    activeQuote: draft, quotes: withHistory ? [draft, published] : [draft],
    googleReference: { ...panel.googleReference, sourceKind: "quote", amountIdr: draft.amountIdr, breakevenMonths: 40 } });
  expect(normalized.googleReference).toMatchObject(withHistory
    ? { sourceKind: "quote", amountIdr: 123, bytes: published.bytes, breakevenMonths: 1 }
    : { sourceKind: "ledger", amountIdr: null, bytes: panel.ledger.bytes, breakevenMonths: null });
});

it("large pinned-card histories use a bounded number of D1 calls and preserve every version", async () => {
  const id = await createSource(await createCustomer(), crypto.randomUUID());
  const actor = await adminActor();
  for (let v = 5; v < 65; v++) {
    await env.DB.prepare(`INSERT INTO rate_cards (version,photo_bucket_1_idr,photo_bucket_2_idr,photo_bucket_3_idr,video_per_minute_idr,created_by)
      VALUES (?,12,25,50,30,?)`).bind(v, actor.id).run();
    await env.DB.prepare(`INSERT INTO quotes (source_link_id,rate_card_version,photo_count,video_count,bytes,amount_idr,status,issued_at)
      VALUES (?,?,1,0,1000,13,'void','2026-08-01 00:00:00')`).bind(id, v).run();
  }
  let requests = 0;
  const counted = new Proxy(env.DB, { get(target, key) {
    if (key === "prepare") return (sql: string) => { requests++; return target.prepare(sql); };
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const panel = await sourceBillingPanel(counted, id);
  expect(panel.quotes).toHaveLength(60);
  expect(panel.pinnedRateCards).toHaveLength(60);
  expect(requests).toBeLessThanOrEqual(7);
  expect(panel.pinnedRateCards.map((c) => c.version).sort((a, b) => a - b)).toEqual(Array.from({ length: 60 }, (_, i) => i + 5));
});

async function largeDurationSource() {
  const drive = new FakeDrive();
  const root = crypto.randomUUID();
  drive.setRoot(root, [{ id: "v", name: "v.mp4", mimeType: "video/mp4", size: "1000" }]);
  const id = await createSource(await createCustomer(), root);
  const actor = await adminActor();
  await createRateCardVersion(env.DB, {
    photo_bucket_1_idr: 12, photo_bucket_2_idr: 25, photo_bucket_3_idr: 50, video_per_minute_idr: 30,
    fixed_job_fee_idr: 0, video_ceiling_per_gb_idr: 1500, bytes_free_gb: 0,
    bytes_rate_1_idr: 6000, bytes_rate_2_idr: 3000, bytes_rate_3_idr: 2000, bytes_rate_4_idr: 750,
  }, actor);
  await advanceInspection(await makeDeps(drive, T0), id, "inspect");
  const entry = await firstRow<{ id: number }>("SELECT id FROM ledger_entries WHERE source_link_id=?", id);
  await resolveLedgerEntry(env.DB, entry!.id, "backfill", { width: 1080, height: 1920, duration_ms: Number.MAX_SAFE_INTEGER }, actor, T0 + 1000);
  await advanceInspection(await makeDeps(drive, T0 + 2 * DAY), id, "reissue");
  const quoted = await sourceBillingPanel(env.DB, id);
  await createRateCardVersion(env.DB, {
    photo_bucket_1_idr: 12, photo_bucket_2_idr: 25, photo_bucket_3_idr: 50, video_per_minute_idr: 1e9,
    fixed_job_fee_idr: 0, video_ceiling_per_gb_idr: 1500, bytes_free_gb: 0,
    bytes_rate_1_idr: 6000, bytes_rate_2_idr: 3000, bytes_rate_3_idr: 2000, bytes_rate_4_idr: 750,
  }, actor);
  return { id, drive, actor, quote: quoted.activeQuote! };
}

it.each(["issued", "paid"])("unchanged %s inspections never price an unused current card", async (status) => {
  const { id, drive, actor, quote } = await largeDurationSource();
  if (status === "paid") await recordPayment(env.DB, quote.id, quote.amountIdr, null, actor, T0 + 2 * DAY);
  for (const day of [3, 4]) {
    const result = await advanceInspection(await makeDeps(drive, T0 + day * DAY), id, "inspect");
    expect(result.outcome).toBe("completed");
  }
  expect(await allRows("SELECT id,status,amount_idr FROM quotes WHERE source_link_id=?", id))
    .toEqual([{ id: quote.id, status, amount_idr: quote.amountIdr }]);
});

it("an unpriced snapshot that loses its no-op condition retries instead of silently skipping issue", async () => {
  const { id, actor, quote } = await largeDurationSource();
  let raced = false;
  const d1 = new Proxy(env.DB, { get(target, key) {
    if (key === "batch") return async (stmts: D1PreparedStatement[]) => {
      const result = await target.batch(stmts);
      if (!raced) {
        raced = true;
        await target.prepare("UPDATE quotes SET status='void' WHERE id=?").bind(quote.id).run();
      }
      return result;
    };
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  await expect(autoIssueQuote(d1, id, { nowMs: T0 + 3 * DAY, actor, trigger: "auto" })).rejects.toThrow(/safe integer/);
  expect(raced).toBe(true);
  expect(await allRows("SELECT id FROM quotes WHERE source_link_id=? AND status='issued'", id)).toEqual([]);
});
