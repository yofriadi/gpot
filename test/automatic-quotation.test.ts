import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { advanceInspection, pickCronCandidate, PAUSE_KEY, MAX_SUBREQUESTS, type CronClaimReason } from "../src/billing/inspection";
import { autoIssueQuote, createQuote, createRateCardVersion, recordPayment, resolveLedgerEntry, sourceBillingPanel, MAX_PRICING_ATTEMPTS } from "../src/billing/quotes";
import { parseItemBreakdown, priceBytes } from "../src/billing/pricing";
import { DriveApiError, type DriveClient } from "../src/billing/drive";
import { OAuthTokenRejected } from "../src/billing/oauth";
import { stamp } from "../src/billing/time";
import { FakeDrive, T0, DAY, iso, photo, photoPending, video, videoPending, doc, createCustomer, createSource, makeDeps, adminActor, firstRow, allRows } from "./billing-helpers";

const HOUR = DAY / 24;
const modified = "2026-07-01T00:00:00.000Z";
type Quote = { id: number; status: string; amount_idr: number; fixed_fee_idr: number; items_idr: number; bytes_idr: number; photo_count: number; video_count: number; bytes: number; rate_card_version: number; ledger_revision: number | null; item_breakdown_json: string | null; issued_at: string | null };
const quotes = (id: number) => allRows<Quote>("SELECT * FROM quotes WHERE source_link_id=? ORDER BY id", id);
const sourceRow = (id: number) => firstRow<{ inspection_state: string; billing_ok: number; billing_unsettled: number; ledger_revision: number; last_completed_inspection_at: string | null; pass_started_at: string | null; folder_queue: string | null; next_page_token: string | null; folders_walked: number; lease_owner: string | null; updated_at: string }>("SELECT * FROM links WHERE id=?", id);
const entries = (id: number) => allRows<{ id: number; drive_file_id: string; pending_metadata: number; needs_review: number; excluded: number; metered_at: string; metadata_polled_at: string | null; revision: number }>("SELECT * FROM ledger_entries WHERE source_link_id=? ORDER BY id", id);
const audits = (id: number, action: string) => allRows<{ detail: string }>("SELECT detail FROM audit_log WHERE action=? AND (json_extract(detail, '$.sourceId')=? OR (entity_type='link' AND entity_id=?)) ORDER BY id", action, id, String(id));
let drive: FakeDrive;
let actor: Awaited<ReturnType<typeof adminActor>>;

beforeEach(async () => {
  drive = new FakeDrive();
  actor = await adminActor();
  await env.SESSIONS.delete(PAUSE_KEY);
  // D1 persists within a file; stop older fixtures competing in cron assertions.
  await env.DB.prepare("UPDATE links SET status='cancelled' WHERE type='source'").run();
});

async function source(files = [photo("photo", "one.jpg", 4000, 3000, modified)], complete = true) {
  const root = crypto.randomUUID();
  drive.setRoot(root, files);
  const id = await createSource(await createCustomer(), root);
  if (complete) expect((await advanceInspection(await makeDeps(drive, T0), id, "inspect")).outcome).toBe("completed");
  return { id, root };
}
async function tick(id: number, now: number, reason: CronClaimReason) {
  expect(await pickCronCandidate(env.DB, now)).toEqual({ id, reason });
  const mode = reason === "held" ? "poll" : reason === "needs_new_price" ? "reissue" : reason === "first_pass" ? "cron" : "continue";
  const result = await advanceInspection(await makeDeps(drive, now), id, mode);
  expect(result.subrequests).toBeLessThanOrEqual(MAX_SUBREQUESTS);
  expect(result.outcome).toBe("completed");
  return result;
}

// Delegate real SQL to D1 and inject a mutation at a transaction boundary.
// D1 remains atomic; the hook runs before/after a batch, never between its statements.
function interceptBatches(hook: (phase: "before" | "after", call: number) => Promise<void>): D1Database {
  let calls = 0;
  return new Proxy(env.DB, {
    get(target, key) {
      if (key === "batch") return async (statements: D1PreparedStatement[]) => {
        const call = ++calls;
        await hook("before", call);
        const result = await target.batch(statements);
        await hook("after", call);
        return result;
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
async function insertPhoto(id: number, file = crypto.randomUUID()) {
  await env.DB.prepare(`INSERT INTO ledger_entries (source_link_id,drive_file_id,file_name,mime,bytes,width,height,drive_modified_time,metered_at)
    VALUES (?, ?, 'new.jpg', 'image/jpeg', 1000000, 100, 100, ?, ?)`)
    .bind(id, file, iso(T0), stamp(T0)).run();
}

describe("automatic quotation lifecycle", () => {
  it("8.1 freezes the current card, components, quantities, and per-video charges at completion", async () => {
    const { id } = await source([
      photo("p1", "a.jpg", 4000, 3000, modified, 1_000_000),
      photo("p2", "b.jpg", 10001, 5000, modified, 2_000_000),
      photo("p3", "c.jpg", 2000, 1500, modified, 1_000_000),
      video("v1", "v.mp4", 1080, 2400, 95_000, modified, 3_000_000),
      // OS junk and non-media files are ignored and do not block all-or-nothing auto-issue.
      { id: "junk", name: ".DS_Store", mimeType: "application/octet-stream", size: "6148", modifiedTime: modified },
      doc("doc", "notes.gdoc", modified),
    ]);
    const [q] = await quotes(id);
    // Single flat per-GB v1 seed:
    //   total bytes: 7,000,000 B × 5,000/GB = 35 → bytes_idr = 35, items_idr = 0, total = 35.
    expect(q).toMatchObject({ status: "issued", photo_count: 3, video_count: 1, bytes: 7_000_000, amount_idr: 35, fixed_fee_idr: 0, items_idr: 0, bytes_idr: 35, rate_card_version: 1, issued_at: stamp(T0) });
    expect(await quotes(id)).toHaveLength(1);
    const b = parseItemBreakdown(q.item_breakdown_json);
    expect(b).toMatchObject({
      v: 4,
      photoCount: 3,
      videoCount: 1,
      photoBytes: 4_000_000,
      videoBytes: 3_000_000,
      totalBytes: 7_000_000,
      bytesIdr: 35,
    });
    if (b?.v !== 4) throw new Error("missing frozen v4 detail");
    expect(b.photoBytes + b.videoBytes).toBe(b.totalBytes);
    expect(b.bytesIdr).toBe(q.bytes_idr);
    expect(q.fixed_fee_idr + q.items_idr + q.bytes_idr).toBe(q.amount_idr);
    expect(q.ledger_revision).toBe((await sourceRow(id))!.ledger_revision);
    expect(JSON.parse((await audits(id, "quote.issue"))[0].detail).trigger).toBe("auto");
  });

  it("8.2 empty and never-inspected automatic attempts make no writes", async () => {
    for (const neverInspected of [false, true]) {
      const { id } = await source([doc("doc", "doc", modified)], !neverInspected);
      if (neverInspected) await insertPhoto(id);
      const before = await sourceRow(id);
      const auditBefore = await allRows("SELECT * FROM audit_log");
      const result = await autoIssueQuote(env.DB, id, { nowMs: T0, actor, trigger: "auto" });
      expect(result.result).toBe(neverInspected ? "noop:not_inspected" : "noop:empty");
      expect(await quotes(id)).toEqual([]);
      expect(await sourceRow(id)).toEqual(before);
      expect(await allRows("SELECT * FROM audit_log")).toEqual(auditBefore);
    }
  });

  it("2.10 paid coverage growth issues immediately; paid unchanged remains a zero-write billing no-op", async () => {
    const { id, root } = await source();
    const [paid] = await quotes(id);
    await recordPayment(env.DB, paid.id, paid.amount_idr, null, actor, T0);
    const before = await sourceRow(id);
    const auditBefore = await allRows("SELECT * FROM audit_log");
    expect((await autoIssueQuote(env.DB, id, { nowMs: T0 + DAY, actor, trigger: "auto" })).result).toBe("noop:billing_ok");
    expect(await sourceRow(id)).toEqual(before);
    expect(await allRows("SELECT * FROM audit_log")).toEqual(auditBefore);
    await advanceInspection(await makeDeps(drive, T0 + DAY), id, "inspect");
    expect(await quotes(id)).toHaveLength(1);
    expect((await sourceRow(id))!.billing_ok).toBe(1);
    drive.folders.get(root)!.push(photo("new", "new.jpg", 100, 100, iso(T0 + DAY)));
    const result = await advanceInspection(await makeDeps(drive, T0 + 2 * DAY), id, "inspect");
    expect(result.outcome).toBe("completed");
    expect((await quotes(id)).map((q) => q.status)).toEqual(["paid", "issued"]);
    expect(await sourceRow(id)).toMatchObject({ billing_ok: 0, billing_unsettled: 1 });
    expect((await quotes(id))[1].photo_count).toBe(2);
  });

  it("8.3 hold expiry promotes unresolved videos to needs_review instead of issuing a partial quote", async () => {
    const { id } = await source([photo("p", "p.jpg", 100, 100, modified), videoPending("v", "slow.mp4", modified)]);
    expect(await quotes(id)).toEqual([]);
    expect((await sourceBillingPanel(env.DB, id)).quotation).toMatchObject({ state: "holding", holdBound: iso(T0 + DAY) });
    await tick(id, T0 + DAY, "held");
    // All-or-nothing: no partial quote issued; unresolved video moves to admin review.
    expect(await quotes(id)).toEqual([]);
    expect((await entries(id)).find((e) => e.drive_file_id === "v")).toMatchObject({
      pending_metadata: 0, needs_review: 1, metered_at: stamp(T0),
    });
    expect((await sourceBillingPanel(env.DB, id)).quotation).toMatchObject({ state: "awaiting_review", holdBound: null });
    expect(await pickCronCandidate(env.DB, T0 + 2 * DAY)).toBeNull();
  });

  it("8.4 two consecutive no-change passes never reprice a payable quote", async () => {
    const { id } = await source();
    const frozen = await quotes(id);
    for (const now of [T0 + 2 * DAY, T0 + 3 * DAY]) {
      expect((await advanceInspection(await makeDeps(drive, now), id, "inspect")).outcome).toBe("completed");
      expect(await quotes(id)).toEqual(frozen);
    }
    expect(await audits(id, "quote.issue")).toHaveLength(1);
    expect(await audits(id, "quote.stale")).toHaveLength(0);
  });

  it.each([false, true])("8.5/8.6 coalesces and self-clears after cooldown (paid=%s) with zero Drive calls", async (paid) => {
    const { id, root } = await source();
    const [old] = await quotes(id);
    if (paid) await recordPayment(env.DB, old.id, old.amount_idr, null, actor, T0);
    drive.folders.get(root)!.push(photo("new", "new.jpg", 100, 100, iso(T0 + HOUR)));
    await advanceInspection(await makeDeps(drive, T0 + 2 * HOUR), id, "inspect");
    expect(await quotes(id)).toHaveLength(1);
    expect((await quotes(id))[0].status).toBe(paid ? "paid" : "stale");
    expect((await sourceBillingPanel(env.DB, id)).quotation.state).toBe("awaiting_updated_quote");
    await expect(recordPayment(env.DB, old.id, old.amount_idr, null, actor, T0 + 3 * HOUR)).rejects.toThrow();
    expect(await pickCronCandidate(env.DB, T0 + DAY - 1000)).toBeNull();
    const calls = [drive.listCalls, drive.getCalls];
    await tick(id, T0 + DAY, "needs_new_price"); // exact boundary, not a wasted tick
    expect([drive.listCalls, drive.getCalls]).toEqual(calls);
    expect((await quotes(id)).map((q) => q.status)).toEqual([paid ? "paid" : "void", "issued"]);
    expect((await quotes(id))[0].amount_idr).toBe(old.amount_idr);
  });

  it("8.7 pending videos hold until ALL resolve, then issue ONE complete quote in 1 go", async () => {
    const { id, root } = await source([photo("p", "p.jpg", 100, 100, modified), ...["a", "b", "c"].map((v) => videoPending(v, `${v}.mp4`, modified))]);
    const resolve = (name: string) => {
      const files = drive.folders.get(root)!;
      files[files.findIndex((f) => f.id === name)] = video(name, `${name}.mp4`, 720, 480, 60_000, modified);
    };
    resolve("a");
    await tick(id, T0 + HOUR, "held");
    expect(await quotes(id)).toEqual([]); // still waiting on b and c
    resolve("b"); resolve("c");
    await tick(id, T0 + 2 * HOUR, "held");
    expect((await entries(id)).every((e) => !e.pending_metadata)).toBe(true);
    expect(await quotes(id)).toHaveLength(1);
    expect((await quotes(id))[0]).toMatchObject({ status: "issued", photo_count: 1, video_count: 3 });
    expect(JSON.parse((await audits(id, "quote.issue"))[0].detail).trigger).toBe("pending_drain");
    expect(await pickCronCandidate(env.DB, T0 + 3 * HOUR)).toBeNull();
  });

  it("8.16 inspect invalidates and replaces an old issued amount in one invocation", async () => {
    const { id, root } = await source();
    const [old] = await quotes(id);
    const now = T0 + 3 * DAY;
    drive.folders.get(root)!.push(photo("new", "new.jpg", 100, 100, iso(now)));
    expect((await advanceInspection(await makeDeps(drive, now), id, "inspect")).outcome).toBe("completed");
    // Superseding voids the stale row, but its same-invocation stale audit remains.
    expect((await quotes(id)).map((q) => q.status)).toEqual(["void", "issued"]);
    expect(await audits(id, "quote.stale")).toHaveLength(1);
    expect((await quotes(id))[0].amount_idr).toBe(old.amount_idr);
  });

  it("8.13 an open recovery draft cannot roll back the completion cursor", async () => {
    const { id } = await source(undefined, false);
    const draft = await createQuote(env.DB, id, actor, ["no_completed_pass", "no_billable_entries"]);
    expect((await advanceInspection(await makeDeps(drive, T0), id, "inspect")).outcome).toBe("completed");
    expect((await quotes(id)).find((q) => q.id === draft.quote.id)!.status).toBe("void");
    expect((await quotes(id)).filter((q) => q.status === "issued")).toHaveLength(1);
    expect((await sourceRow(id))!.last_completed_inspection_at).toBe(stamp(T0));
  });
});

describe("review invalidation and pinned rendering", () => {
  it.each(["backfill", "exclude", "no_quote"])("3.5 review %s has exactly the expected quote side effects", async (mode) => {
    const review = { id: "review", name: "review.jpg", mimeType: "image/jpeg", modifiedTime: iso(T0 + 1000) };
    // For backfill/exclude on an already-quoted source, start with a clean quoted
    // source and then add the needs_review row (new passes with needs_review hold).
    const { id, root } = await source(mode === "no_quote" ? [review] : [photo("p", "p.jpg", 100, 100, modified)]);
    if (mode !== "no_quote") {
      drive.folders.get(root)!.push(review);
      await advanceInspection(await makeDeps(drive, T0 + 1000), id, "inspect");
    }
    const entry = (await entries(id)).find((e) => e.drive_file_id === "review")!;
    const [old] = await quotes(id);
    // Same second as issue: timestamp comparison alone would miss the backfill.
    await resolveLedgerEntry(env.DB, entry.id, mode === "exclude" ? "exclude" : "backfill", { width: 100, height: 100 }, actor, T0);
    if (mode === "backfill") {
      expect((await quotes(id))[0].status).toBe("stale");
      await expect(recordPayment(env.DB, old.id, old.amount_idr, null, actor, T0)).rejects.toThrow(/stale/);
      expect(await audits(id, "quote.stale")).toHaveLength(1);
    } else {
      expect((await quotes(id))[0]?.status).toBe(mode === "exclude" ? "issued" : undefined);
      expect(await audits(id, "quote.stale")).toEqual([]);
      if (mode === "no_quote") await tick(id, T0 + HOUR, "needs_new_price");
    }
  });

  it("5.3 a historical pinned quote renders its pinned unit prices; never-quoted sources use the latest card", async () => {
    const actor = await adminActor();
    // Create a legacy 3-tier historical card (v2) and then a newer 4-tier current card (v3).
    const pinnedCard = await createRateCardVersion(
      env.DB,
      {
        per_gb_idr: 6_000,
        min_order_idr: 20_000,
      },
      actor,
    );
    const latestCard = await createRateCardVersion(
      env.DB,
      {
        per_gb_idr: 5_000,
        min_order_idr: 10_000,
      },
      actor,
    );
    const { id } = await source(undefined, false);
    await env.DB.prepare(`UPDATE links SET last_completed_inspection_at=? WHERE id=?`).bind(stamp(T0), id).run();
    await env.DB.prepare(`INSERT INTO quotes (source_link_id,rate_card_version,photo_count,video_count,bytes,amount_idr,fixed_fee_idr,items_idr,bytes_idr,status,issued_at)
      VALUES (?,?,1,0,42000000000,252000,0,0,252000,'issued',?)`).bind(id, pinnedCard.version, stamp(T0)).run();
    const panel = await sourceBillingPanel(env.DB, id);
    expect(panel.rateCard.version).toBe(pinnedCard.version);
    expect(panel.rateCard.perGbIdr).toBe(6_000);
    expect(priceBytes(panel.activeQuote!.bytes, panel.rateCard.perGbIdr)).toBe(panel.activeQuote!.bytesIdr);
    expect(panel.activeQuote!.itemBreakdown).toBeNull();
    expect(panel.pinnedRateCards.some((c) => c.version === pinnedCard.version)).toBe(true);
    const never = await source(undefined, false);
    expect((await sourceBillingPanel(env.DB, never.id)).rateCard.version).toBe(latestCard.version);
  });
});

describe("lease and snapshot consistency", () => {
  it.each(["ledger", "card"])("9.2 retries when the %s changes between snapshot and commit", async (kind) => {
    const { id } = await source(undefined, false);
    await env.DB.prepare("UPDATE links SET last_completed_inspection_at=? WHERE id=?").bind(stamp(T0), id).run();
    await insertPhoto(id);
    const current = await firstRow<Record<string, number>>("SELECT * FROM rate_cards ORDER BY version DESC LIMIT 1");
    const d1 = interceptBatches(async (phase, call) => {
      if (phase !== "after" || call !== 1) return;
      if (kind === "ledger") await insertPhoto(id);
      else {
        const cols = Object.keys(current!).filter((k) => k !== "created_at");
        await env.DB.prepare(`INSERT INTO rate_cards (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
          .bind(...cols.map((k) => k === "version" ? current!.version + 1 : current![k])).run();
      }
    });
    const result = await autoIssueQuote(d1, id, { nowMs: T0, actor, trigger: "auto" });
    expect(result.result).toBe("issued");
    expect(await quotes(id)).toHaveLength(1);
    const [q] = await quotes(id);
    expect(q.photo_count).toBe(kind === "ledger" ? 2 : 1);
    expect(q.rate_card_version).toBe(current!.version + (kind === "card" ? 1 : 0));
    expect(await audits(id, "quote.issue")).toHaveLength(1);
  });

  it("9.2 bounded conflicts leave no half-voided recovery draft or orphan audit", async () => {
    const { id } = await source(undefined, false);
    await insertPhoto(id);
    const draft = await createQuote(env.DB, id, actor, ["no_completed_pass"]);
    await env.DB.prepare("UPDATE links SET last_completed_inspection_at=? WHERE id=?").bind(stamp(T0), id).run();
    let snapshots = 0;
    let subrequests = 0;
    const d1 = interceptBatches(async (phase, call) => {
      if (phase === "after" && call % 2 === 1) { snapshots++; await insertPhoto(id); }
    });
    expect((await autoIssueQuote(d1, id, { nowMs: T0, actor, trigger: "auto", onSubrequests: (n) => { subrequests += n; } })).result).toBe("retry:concurrent_change");
    expect(snapshots).toBe(MAX_PRICING_ATTEMPTS);
    expect(subrequests).toBe(2 * MAX_PRICING_ATTEMPTS);
    expect((await quotes(id)).find((q) => q.id === draft.quote.id)!.status).toBe("draft");
    expect(await audits(id, "quote.issue")).toHaveLength(0);
  });

  it("the label diagnostic read is counted exactly once on the noop path", async () => {
    const { id } = await source([]);
    let subrequests = 0;
    const result = await autoIssueQuote(env.DB, id, {
      nowMs: T0, actor, trigger: "auto",
      onSubrequests: (n) => { subrequests += n; },
    });
    expect(result.result).toBe("noop:empty");
    // planAutoIssue's inputs read + the label diagnostic read +
    // autoIssueQuote's own batch count — one count per real subrequest,
    // no double count for the label read and none lost when it throws.
    expect(subrequests).toBe(3);
  });

  it("9.2 payment rechecks coverage at commit, even when pre-read saw issued", async () => {
    const { id } = await source();
    const [q] = await quotes(id);
    const d1 = interceptBatches(async (phase, call) => {
      if (phase === "before" && call === 1) await insertPhoto(id);
    });
    await expect(recordPayment(d1, q.id, q.amount_idr, null, actor, T0)).rejects.toThrow(/concurrently/);
    expect(await firstRow("SELECT id FROM payments WHERE quote_id=?", q.id)).toBeNull();
    expect((await sourceRow(id))!.billing_ok).toBe(0);
  });

  it("9.2 concurrent automatic issuers create one price and one issue audit", async () => {
    const { id } = await source(undefined, false);
    await insertPhoto(id);
    await env.DB.prepare("UPDATE links SET last_completed_inspection_at=? WHERE id=?").bind(stamp(T0), id).run();
    const results = await Promise.all([1, 2].map(() => autoIssueQuote(env.DB, id, { nowMs: T0, actor, trigger: "auto" })));
    expect(results.map((r) => r.result).sort()).toEqual(["issued", "noop:active_quote"]);
    expect(await quotes(id)).toHaveLength(1);
    expect(await audits(id, "quote.issue")).toHaveLength(1);
  });

  it.each(["inspect", "poll"] as const)("9.2 a lost %s lease cannot persist its late Drive response", async (mode) => {
    const { id } = await source(mode === "poll" ? [videoPending("v", "v.mp4", modified)] : undefined, mode === "poll");
    const before = await entries(id);
    const loseLease = async () => {
      await env.DB.prepare("UPDATE links SET lease_owner='replacement', lease_expires_at=? WHERE id=?").bind(stamp(T0 + DAY), id).run();
    };
    const client: DriveClient = {
      getMimeType: (file) => drive.getMimeType(file),
      listFiles: async () => { await loseLease(); return { files: [photo("late", "late.jpg", 100, 100, modified)] }; },
      getFileMeta: async () => { await loseLease(); return video("v", "v.mp4", 720, 480, 60000, modified); },
    };
    const result = await advanceInspection({ ...await makeDeps(drive, T0 + HOUR), drive: client }, id, mode);
    expect(result.outcome).toBe("busy");
    expect(await entries(id)).toEqual(before);
    expect(await quotes(id)).toEqual([]);
    expect((await sourceRow(id))!.lease_owner).toBe("replacement");
    expect(await audits(id, "quote.stale")).toEqual([]);
  });

  it("9.2 listing invalidates paid coverage before another page or completion", async () => {
    const { id, root } = await source();
    const [q] = await quotes(id);
    await recordPayment(env.DB, q.id, q.amount_idr, null, actor, T0);
    drive.pageSize = 1;
    drive.folders.set(root, Array.from({ length: 3 }, (_, i) => photo(`new${i}`, "new.jpg", 100, 100, iso(T0 + DAY))));
    const original = drive.listFiles.bind(drive);
    let pages = 0;
    drive.listFiles = async (...args) => {
      if (++pages === 2) {
        expect(await sourceRow(id)).toMatchObject({ billing_ok: 0, billing_unsettled: 1 });
        throw new DriveApiError("transient", 503, "stop before completion");
      }
      return original(...args);
    };
    expect((await advanceInspection(await makeDeps(drive, T0 + 2 * DAY), id, "inspect")).outcome).toBe("checkpointed");
    // The transient 503 no longer fails the source: it stays claimable
    // (running, lease released) so cron retries the interrupted walk.
    expect(await sourceRow(id)).toMatchObject({ inspection_state: "running", lease_owner: null, billing_ok: 0 });
    expect((await quotes(id))[0].status).toBe("paid");
    expect(await audits(id, "gate.clear")).toHaveLength(1);
  });
});

describe("poll invariants, fairness, and budget", () => {
  it("8.8 rotates unresolved rows, commits bounded polls, and preserves every pass checkpoint", async () => {
    const files = Array.from({ length: 45 }, (_, i) => videoPending(`v${i}`, `v${i}.mp4`, modified));
    const { id, root } = await source(files);
    await env.DB.prepare("UPDATE links SET updated_at='2020-01-01 00:00:00', folders_walked=7 WHERE id=?").bind(id).run();
    const before = (await sourceRow(id))!;
    const listingCalls = drive.listCalls;
    const gets = drive.getCalls;
    await tick(id, T0 + HOUR, "held");
    const attempted = (await entries(id)).filter((e) => e.metadata_polled_at !== null);
    expect(attempted.length).toBeGreaterThanOrEqual(30);
    expect(attempted.length).toBeLessThanOrEqual(35);
    expect(drive.getCalls - gets).toBe(attempted.length);
    const rows = await entries(id);
    const notAttempted = rows.filter((e) => e.metadata_polled_at === null);
    drive.folders.set(root, files.map((f) => video(f.id, f.name!, 720, 480, 60000, modified)));
    // One pending→needs_review transition (e.g. media losing required size) must retain its original metered_at.
    drive.folders.get(root)![44] = { ...files[44], size: undefined };
    const result = await tick(id, T0 + 2 * HOUR, "held");
    expect(result.updated).toBeGreaterThan(0);
    const afterRows = await entries(id);
    expect(notAttempted.every((e) => afterRows.find((r) => r.id === e.id)!.pending_metadata === 0)).toBe(true);
    expect(afterRows.find((e) => e.drive_file_id === "v44")).toMatchObject({ needs_review: 1, metered_at: stamp(T0) });
    expect(drive.listCalls).toBe(listingCalls);
    const after = (await sourceRow(id))!;
    for (const key of ["last_completed_inspection_at", "pass_started_at", "next_page_token", "folder_queue", "folders_walked"] as const) expect(after[key]).toEqual(before[key]);
    expect(after.lease_owner).toBeNull();
    expect(after.inspection_state).toBe("idle");
    expect(after.updated_at).not.toBe(before.updated_at);
  });

  it.each(["oauth", "token"])("9.3 pending polling propagates %s rejection and pauses all work", async (kind) => {
    const { id } = await source([videoPending("v", "v.mp4", modified)]);
    drive.getFileMeta = async () => { throw kind === "oauth" ? new OAuthTokenRejected("invalid_grant") : new DriveApiError("token", 401, "expired"); };
    const result = await advanceInspection(await makeDeps(drive, T0 + HOUR), id, "poll");
    expect(result.outcome).toBe("paused");
    expect(await sourceRow(id)).toMatchObject({ inspection_state: "idle", lease_owner: null });
    expect(await env.SESSIONS.get(PAUSE_KEY)).not.toBeNull();
    expect((await sourceRow(id))!.last_completed_inspection_at).toBe(stamp(T0));
    expect((await entries(id))[0].metadata_polled_at).toBe(stamp(T0 + HOUR));
  });

  it("8.9 a selected reissue that becomes a no-op yields its place at claim time", async () => {
    const a = await source();
    const b = await source();
    await env.DB.prepare("UPDATE quotes SET status='stale' WHERE source_link_id IN (?,?)").bind(a.id, b.id).run();
    await env.DB.prepare("UPDATE links SET updated_at=? WHERE id=?").bind("2020-01-01 00:00:00", a.id).run();
    await env.DB.prepare("UPDATE links SET updated_at=? WHERE id=?").bind("2020-01-02 00:00:00", b.id).run();
    expect(await pickCronCandidate(env.DB, T0 + 2 * DAY)).toEqual({ id: a.id, reason: "needs_new_price" });
    const frozen = await quotes(a.id);
    const changed = async () => { await env.DB.prepare("UPDATE quotes SET issued_at=? WHERE source_link_id=?").bind(stamp(T0 + 2 * DAY), a.id).run(); };
    await changed(); // selected candidate now falls inside cooldown
    const result = await advanceInspection(await makeDeps(drive, T0 + 2 * DAY), a.id, "reissue");
    expect(result.message).toContain("suppressed:cooldown");
    expect((await quotes(a.id))[0].amount_idr).toBe(frozen[0].amount_idr);
    await env.DB.prepare("UPDATE quotes SET issued_at=? WHERE source_link_id=?").bind(stamp(T0), a.id).run();
    expect(await pickCronCandidate(env.DB, T0 + 2 * DAY)).toEqual({ id: b.id, reason: "needs_new_price" });
  });

  it("8.12 worst-case paid growth completion counts token minting and stays within 50", async () => {
    const { id, root } = await source();
    const [q] = await quotes(id);
    await recordPayment(env.DB, q.id, q.amount_idr, null, actor, T0);
    drive.folders.set(root, Array.from({ length: 350 }, (_, i) => photo(`grow${i}`, "growth.jpg", 100, 100, iso(T0 + DAY))));
    let http = 0;
    let minted = false;
    const client: DriveClient = {
      get subrequests() { return http; },
      listFiles: async (...args) => { http += minted ? 1 : 2; minted = true; return drive.listFiles(...args); },
      getFileMeta: (id) => drive.getFileMeta(id),
      getMimeType: (id) => drive.getMimeType(id),
    };
    const result = await advanceInspection({ ...await makeDeps(drive, T0 + 2 * DAY), drive: client, initialSubrequests: 2 }, id, "inspect");
    expect(result.outcome).toBe("completed");
    expect(result.pages).toBe(4);
    expect(result.inserted).toBe(350);
    expect(result.subrequests).toBeLessThanOrEqual(50);
    expect(http).toBe(5);
    expect((await quotes(id))[1]).toMatchObject({ status: "issued", photo_count: 351 });
    expect(await sourceRow(id)).toMatchObject({ billing_ok: 0, billing_unsettled: 1 });
  });
});

describe("additional commit-boundary regressions", () => {
  it("completion conflicts keep a resumable cursor/checkpoint and succeed on the next cron tick", async () => {
    const { id } = await source(undefined, false);
    // Claim, listing snapshot, ledger flush, then pricing snapshot/commit.
    // Mutate only the three pricing snapshots, not the new listing snapshot.
    let conflicts = 0;
    const d1 = interceptBatches(async (phase, call) => {
      if (phase === "after" && [4, 6, 8].includes(call)) {
        conflicts++;
        await insertPhoto(id);
      }
    });
    const result = await advanceInspection({ ...await makeDeps(drive, T0), d1, initialSubrequests: 2 }, id, "inspect");
    expect(conflicts).toBe(3);
    expect(result.outcome).toBe("checkpointed");
    expect(result.subrequests).toBeLessThanOrEqual(50);
    expect(await sourceRow(id)).toMatchObject({ last_completed_inspection_at: null, pass_started_at: stamp(T0), folder_queue: "[]", lease_owner: null });
    expect(await quotes(id)).toEqual([]);
    expect(await firstRow("SELECT id FROM audit_log WHERE action='inspection.complete' AND entity_id=?", String(id))).toBeNull();
    const calls = drive.listCalls;
    await tick(id, T0 + HOUR, "expired_lease");
    expect(drive.listCalls).toBe(calls);
    expect((await quotes(id))[0].photo_count).toBe(4);
    expect((await sourceRow(id))!.last_completed_inspection_at).toBe(stamp(T0));
  });

  it("concurrent pending resolution to excluded retries and issues cleanly", async () => {
    const { id } = await source([photo("p", "p.jpg", 100, 100, modified), videoPending("v", "v.mp4", modified)]);
    const d1 = interceptBatches(async (phase, call) => {
      if (phase === "after" && call === 1) await env.DB.prepare("UPDATE ledger_entries SET pending_metadata=0,excluded=1 WHERE source_link_id=? AND pending_metadata=1").bind(id).run();
    });
    const result = await autoIssueQuote(d1, id, { nowMs: T0 + DAY, actor, trigger: "pending_drain" });
    expect(result).toMatchObject({ result: "issued", unresolvedCount: 0 });
    expect((await sourceBillingPanel(env.DB, id)).quotation.unresolvedAtIssue).toBe(0);
  });

  it("a concurrent Review resolution is not overwritten by a stale polling response", async () => {
    const { id } = await source([videoPending("v", "v.mp4", modified)]);
    const [entry] = await entries(id);
    drive.getFileMeta = async () => {
      await env.DB.prepare("UPDATE ledger_entries SET pending_metadata=0,needs_review=1 WHERE id=?").bind(entry.id).run();
      await resolveLedgerEntry(env.DB, entry.id, "exclude", {}, actor, T0 + HOUR);
      return video("v", "v.mp4", 720, 480, 60000, modified);
    };
    const result = await advanceInspection(await makeDeps(drive, T0 + HOUR), id, "poll");
    expect(result.updated).toBe(0);
    expect((await entries(id))[0]).toMatchObject({ excluded: 1, pending_metadata: 0, metered_at: stamp(T0) });
    expect(await quotes(id)).toEqual([]);
  });

  it("a live issued quote cannot survive removal from the billable subset", async () => {
    const { id, root } = await source();
    const [old] = await quotes(id);
    drive.folders.set(root, [videoPending("photo", "replaced.mp4", iso(T0 + HOUR))]);
    await advanceInspection(await makeDeps(drive, T0 + 2 * HOUR), id, "inspect");
    expect((await quotes(id))[0].status).toBe("stale");
    expect((await quotes(id))[0].amount_idr).toBe(old.amount_idr);
    await expect(recordPayment(env.DB, old.id, old.amount_idr, null, actor, T0 + 2 * HOUR)).rejects.toThrow(/stale/);
  });

  it("cancelled automatic attempts are clean no-ops", async () => {
    const { id } = await source();
    await env.DB.prepare("UPDATE links SET status='cancelled' WHERE id=?").bind(id).run();
    const before = await sourceRow(id);
    const auditBefore = await allRows("SELECT * FROM audit_log");
    expect((await autoIssueQuote(env.DB, id, { nowMs: T0 + DAY, actor, trigger: "auto" })).result).toBe("noop:cancelled");
    expect(await sourceRow(id)).toEqual(before);
    expect(await allRows("SELECT * FROM audit_log")).toEqual(auditBefore);
  });

  it("mixed insert/update pages keep the 50-call cap, including completion retries", async () => {
    const initial = Array.from({ length: 450 }, (_, i) => photo(`p${i}`, "before.jpg", 100, 100, modified));
    const { id, root } = await source(initial);
    const [paid] = await quotes(id);
    await recordPayment(env.DB, paid.id, paid.amount_idr, null, actor, T0);
    drive.folders.set(root, Array.from({ length: 500 }, (_, i) => i % 10 === 0
      ? photo(`new${i}`, "new.jpg", 100, 100, iso(T0 + DAY))
      : photo(`p${i - Math.floor(i / 10) - 1}`, "changed.jpg", 200, 200, iso(T0 + DAY), 2000000)));
    let mode: "inspect" | "continue" = "inspect";
    let completed = false;
    for (let i = 0; i < 10; i++) {
      const result = await advanceInspection({ ...await makeDeps(drive, T0 + 2 * DAY + i * HOUR), initialSubrequests: 2 }, id, mode);
      expect(result.subrequests).toBeLessThanOrEqual(50);
      expect(["completed", "checkpointed"]).toContain(result.outcome);
      if (result.outcome === "completed") { completed = true; break; }
      mode = "continue";
    }
    expect(completed).toBe(true);
    expect((await quotes(id)).map((q) => q.status)).toEqual(["paid", "issued"]);
    expect((await quotes(id))[1].photo_count).toBe(500);
  });

  it("poll budget exhaustion commits resolutions even with repeated token minting and pricing conflicts", async () => {
    const files = Array.from({ length: 50 }, (_, i) => videoPending(`v${i}`, `v${i}.mp4`, modified));
    const { id } = await source(files);
    let gets = 0;
    const client: DriveClient = {
      get subrequests() { return gets * 2; },
      getFileMeta: async (file) => { gets++; return video(file, `${file}.mp4`, 720, 480, 60000, modified); },
      getMimeType: async () => { throw new Error("no folder resolution in poll"); },
      listFiles: async () => { throw new Error("no listing in poll"); },
    };
    let conflicts = 0;
    const d1 = interceptBatches(async (phase, call) => {
      if (phase === "after" && [3, 5, 7].includes(call)) { conflicts++; await insertPhoto(id); }
    });
    const result = await advanceInspection({ ...await makeDeps(drive, T0 + HOUR), d1, drive: client, initialSubrequests: 2 }, id, "poll");
    expect(result.outcome).toBe("completed");
    expect(conflicts).toBe(3);
    expect(result.subrequests).toBeLessThanOrEqual(50);
    expect(gets).toBeGreaterThan(0);
    expect(gets).toBeLessThan(35);
    expect(result.updated).toBe(gets);
    expect((await entries(id)).filter((e) => e.pending_metadata === 1)).toHaveLength(50 - gets);
    expect((await sourceRow(id))!.last_completed_inspection_at).toBe(stamp(T0));
    expect((await sourceRow(id))!.lease_owner).toBeNull();
  });

  it.each(["during Drive", "after snapshot"])("listing cannot overwrite a Review backfill %s and retries the same page", async (timing) => {
    const review = { id: "review", name: "review.jpg", mimeType: "image/jpeg", size: "1000" };
    const { id } = await source([photo("p", "p.jpg", 100, 100, modified), review]);
    const entry = (await entries(id)).find((e) => e.drive_file_id === "review")!;
    const before = (await sourceRow(id))!;
    const backfill = () => resolveLedgerEntry(env.DB, entry.id, "backfill", { width: 640, height: 480 }, actor, T0 + HOUR);
    const staleResponse = { ...review, size: undefined, modifiedTime: iso(T0 + HOUR) };
    const requests: (string | null | undefined)[] = [];
    drive.listFiles = async (_folder, opts) => {
      requests.push(opts.pageToken);
      if (timing === "during Drive") await backfill();
      // If reconciled against the post-backfill revision, this obsolete
      // needs_review response would erase the dimensions the admin supplied.
      return { files: [staleResponse], nextPageToken: "next-page" };
    };
    const d1 = timing === "after snapshot" ? interceptBatches(async (phase, call) => {
      if (phase === "after" && call === 2) await backfill();
    }) : env.DB;
    const result = await advanceInspection({ ...await makeDeps(drive, T0 + HOUR), d1 }, id, "inspect");
    expect(result.outcome).toBe("checkpointed");
    expect(result.message).toMatch(/retry the page/);
    expect(result.updated).toBe(0);
    expect(result.subrequests).toBeLessThanOrEqual(50);
    expect(await firstRow("SELECT width,height,needs_review FROM ledger_entries WHERE id=?", entry.id)).toEqual({ width: 640, height: 480, needs_review: 0 });
    expect(await sourceRow(id)).toMatchObject({ last_completed_inspection_at: before.last_completed_inspection_at, pass_started_at: stamp(T0 + HOUR), next_page_token: null, folders_walked: 0, lease_owner: null });
    expect(await firstRow("SELECT id FROM audit_log WHERE action='ledger.change' AND entity_id=?", String(entry.id))).toBeNull();
    // The next claim re-fetches the SAME page and can then progress normally.
    drive.listFiles = async (_folder, opts) => {
      requests.push(opts.pageToken);
      return { files: [photo("review", "review.jpg", 640, 480, iso(T0 + HOUR), 1000)] };
    };
    await tick(id, T0 + 2 * HOUR, "expired_lease");
    expect(requests).toEqual([null, null]);
    expect(await firstRow("SELECT width,height,needs_review FROM ledger_entries WHERE id=?", entry.id)).toEqual({ width: 640, height: 480, needs_review: 0 });
  });
});

describe("image header probe, trashed/404 handling, and all-or-nothing quoting", () => {
  function minimalJpeg(width: number, height: number): Uint8Array {
    return new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08,
      (height >> 8) & 0xff, height & 0xff,
      (width >> 8) & 0xff, width & 0xff,
      0x03, 0x01, 0x11, 0x00, 0xff, 0xd9,
    ]);
  }

  it("resolves pending image/RAW dimensions via Range header probe and issues ONE complete quote", async () => {
    const { id } = await source([
      photo("p1", "ok.jpg", 4512, 3008, modified, 1_000_000),
      photoPending("raw1", "DSC_5176.NEF", modified, {
        mimeType: "image/x-nikon-nef",
        bytes: 29_000_000,
        headerBytes: minimalJpeg(6016, 4016),
      }),
    ]);
    // First pass sees missing Drive imageMediaMetadata → holds without issuing partial quote.
    expect(await quotes(id)).toEqual([]);
    await tick(id, T0 + HOUR, "held");
    // Poll probes the header, flips raw1 to billable with exact dimensions, and auto-issues 1 complete quote.
    const row = await firstRow<{ width: number; height: number; pending_metadata: number; needs_review: number }>(
      "SELECT width, height, pending_metadata, needs_review FROM ledger_entries WHERE source_link_id=? AND drive_file_id='raw1'",
      id,
    );
    expect(row).toEqual({ width: 6016, height: 4016, pending_metadata: 0, needs_review: 0 });
    expect(await quotes(id)).toHaveLength(1);
    expect((await quotes(id))[0]).toMatchObject({ status: "issued", photo_count: 2 });
    expect(await pickCronCandidate(env.DB, T0 + 2 * HOUR)).toBeNull();
  });

  it("promotes unreadable/corrupt pending images and missing (404) files to needs_review; excludes trashed files", async () => {
    const { id, root } = await source([
      photo("ok", "ok.jpg", 4512, 3008, modified),
      photoPending("corrupt", "RON_5258.JPG", modified, { headerBytes: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) }),
      photoPending("gone", "deleted.jpg", modified),
      photoPending("trashed", "trashed.jpg", modified),
    ]);
    expect(await quotes(id)).toEqual([]);
    // Simulate: `gone` removed from Drive (404), `trashed` marked trashed=true.
    drive.folders.set(
      root,
      drive.folders.get(root)!
        .filter((f) => f.id !== "gone")
        .map((f) => (f.id === "trashed" ? { ...f, trashed: true } : f)),
    );
    await tick(id, T0 + HOUR, "held");
    expect(await quotes(id)).toEqual([]); // blocked on needs_review (corrupt + gone)
    const rows = await allRows<{ drive_file_id: string; pending_metadata: number; needs_review: number; excluded: number }>(
      "SELECT drive_file_id, pending_metadata, needs_review, excluded FROM ledger_entries WHERE source_link_id=? ORDER BY drive_file_id",
      id,
    );
    expect(rows).toEqual([
      { drive_file_id: "corrupt", pending_metadata: 0, needs_review: 1, excluded: 0 },
      { drive_file_id: "gone", pending_metadata: 0, needs_review: 1, excluded: 0 },
      { drive_file_id: "ok", pending_metadata: 0, needs_review: 0, excluded: 0 },
      { drive_file_id: "trashed", pending_metadata: 0, needs_review: 0, excluded: 1 },
    ]);
    expect((await sourceBillingPanel(env.DB, id)).quotation).toMatchObject({ state: "awaiting_review", holdBound: null });
    expect(await pickCronCandidate(env.DB, T0 + 2 * HOUR)).toBeNull();
  });

  it("blocks automatic quote while needs_review entries exist, then issues once resolved", async () => {
    const { id } = await source([
      photo("ok", "ok.jpg", 4512, 3008, modified),
      { id: "bad", name: "missing-size.jpg", mimeType: "image/jpeg", modifiedTime: modified },
    ]);
    expect(await quotes(id)).toEqual([]);
    expect((await sourceBillingPanel(env.DB, id)).quotation.state).toBe("awaiting_review");
    expect(await pickCronCandidate(env.DB, T0 + HOUR)).toBeNull();
    const review = (await entries(id)).find((e) => e.drive_file_id === "bad")!;
    await resolveLedgerEntry(env.DB, review.id, "exclude", {}, actor, T0 + HOUR);
    await tick(id, T0 + 2 * HOUR, "needs_new_price");
    expect(await quotes(id)).toHaveLength(1);
    expect((await quotes(id))[0]).toMatchObject({ status: "issued", photo_count: 1 });
  });
});
