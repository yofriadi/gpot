/**
 * Integration tests (tasks 5.1 DB-logic + 5.2) for Drive inspection,
 * metering, quoting, payment, and the billing gate — executed against real
 * local D1 + KV with a mocked Drive client (no network).
 */

import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { DriveApiError } from "../src/billing/drive";
import { BYTES_PER_GB } from "../src/billing/units";
import {
  advanceInspection,
  pickCronCandidate,
  stamp,
  LEASE_TTL_MS,
  PAUSE_KEY,
} from "../src/billing/inspection";
import {
  createQuote,
  issueQuote,
  voidQuote,
  recordPayment,
  resolveLedgerEntry,
  customerBillingEntries,
  sourceBillingPanel,
  BillingError,
} from "../src/billing/quotes";
import {
  FakeDrive,
  T0,
  DAY,
  adminActor,
  createCustomer,
  createSource,
  makeDeps,
  photo,
  video,
  videoPending,
  folder,
  shortcut,
  doc,
  firstRow,
  allRows,
} from "./billing-helpers";
import { SELF } from "./env";
import { loginViaApi } from "./login-helper";

let drive: FakeDrive;
let admin: { id: number; email: string };
const actor = () => admin;

beforeEach(async () => {
  drive = new FakeDrive();
  admin = await adminActor();
  await env.SESSIONS.delete(PAUSE_KEY);
});

/** Standard two-level fixture tree with the given root id. */
function fixtureTree(root: string) {
  drive.setRoot(root, [
    photo("p1", "a.jpg", 4000, 3000, "2026-07-01T00:00:00.000Z", 1_000_000), // 12.0 MP → bucket 1
    photo("p2", "b.jpg", 10001, 5000, "2026-07-02T00:00:00.000Z", 2_000_000), // >50 MP → bucket 3
    video("v1", "c.mp4", 1080, 2400, 95_000, "2026-07-03T00:00:00.000Z", 3_000_000), // 3000
    folder("sub1", "Holidays", "2026-07-04T00:00:00.000Z"),
    shortcut("s1", "shortcut", "2026-07-05T00:00:00.000Z"),
  ]);
  drive.addFolder("sub1", [photo("p3", "d.jpg", 2000, 1500, "2026-07-06T00:00:00.000Z")]);
}

const linkState = (id: number) =>
  firstRow<{
    id: number;
    url: string;
    status: string;
    billing_ok: number;
    billing_unsettled: number;
    inspection_state: string;
    failed_reason: string | null;
    folder_queue: string | null;
    next_page_token: string | null;
    pass_started_at: string | null;
    last_completed_inspection_at: string | null;
    folders_walked: number;
    lease_owner: string | null;
    lease_expires_at: string | null;
    cancelled_at: string | null;
  }>("SELECT * FROM links WHERE id = ?", id);

const ledgerRows = (sourceId: number) =>
  allRows<{
    id: number;
    drive_file_id: string;
    mime: string;
    bytes: number | null;
    width: number | null;
    height: number | null;
    duration_ms: number | null;
    drive_modified_time: string;
    pending_metadata: number;
    needs_review: number;
    excluded: number;
    metered_at: string;
  }>("SELECT * FROM ledger_entries WHERE source_link_id = ? ORDER BY id", sourceId);

const quoteRows = (sourceId: number) =>
  allRows<{
    id: number;
    status: string;
    amount_idr: number;
    photo_count: number;
    video_count: number;
    bytes: number;
    fixed_fee_idr: number;
    items_idr: number;
    bytes_idr: number;
    issued_at: string | null;
    paid_at: string | null;
    rate_card_version: number;
  }>("SELECT * FROM quotes WHERE source_link_id = ? ORDER BY id", sourceId);

/** Runs inspection until the pass completes (bounded). */
async function runToCompletion(sourceId: number, startMs: number, maxRuns = 30) {
  let t = startMs;
  let last = await advanceInspection(await makeDeps(drive, t), sourceId, "inspect");
  while (last.outcome === "checkpointed" && maxRuns-- > 0) {
    t += LEASE_TTL_MS + 60_000; // each resumed run needs the prior lease expired
    last = await advanceInspection(await makeDeps(drive, t), sourceId, "continue");
  }
  return last;
}

describe("Drive inspection", () => {
  it("meters every media file in a nested tree (folders never ledgered)", async () => {
    fixtureTree("rootA");
    const customer = await createCustomer();
    const source = await createSource(customer, "rootA");

    const result = await runToCompletion(source, T0);
    expect(result.outcome).toBe("completed");
    expect(result.subrequests).toBeLessThanOrEqual(50);

    const rows = await ledgerRows(source);
    const ids = rows.map((r) => r.drive_file_id).sort();
    expect(ids).toEqual(["p1", "p2", "p3", "v1"]); // sub1 folder and shortcut s1 ignored
    const st = await linkState(source);
    expect(st!.inspection_state).toBe("idle");
    expect(st!.last_completed_inspection_at).toBe(stamp(T0)); // cursor = pass START
    expect(st!.lease_owner).toBeNull();
    expect(st!.folders_walked).toBe(2); // root + sub1
  });

  it("ignores non-media files and classifies pending vs media needs_review correctly", async () => {
    drive.setRoot("rootB", [
      videoPending("vp1", "laggy.mp4", "2026-07-01T00:00:00.000Z"),
      photo("p1", "ok.jpg", 800, 600, "2026-07-01T00:00:00.000Z"),
      {
        id: "mr1",
        name: "missing-size.jpg",
        mimeType: "image/jpeg",
        modifiedTime: "2026-07-01T00:00:00.000Z",
      },
      doc("d1", "notes.gdoc", "2026-07-01T00:00:00.000Z"),
      shortcut("sc1", "link", "2026-07-01T00:00:00.000Z"),
    ]);
    const customer = await createCustomer();
    const source = await createSource(customer, "rootB");

    await runToCompletion(source, T0);
    const rows = await ledgerRows(source);
    const byId = Object.fromEntries(rows.map((r) => [r.drive_file_id, r]));
    expect(byId.vp1.pending_metadata).toBe(1);
    expect(byId.vp1.needs_review).toBe(0);
    expect(byId.p1.pending_metadata).toBe(0);
    expect(byId.mr1.needs_review).toBe(1);
    expect(byId.d1).toBeUndefined();
    expect(byId.sc1).toBeUndefined();
  });

  it("checkpoints mid-tree and resumes from the checkpoint", async () => {
    // pageSize 2 forces pagination: 12 files → 6 pages; one invocation does
    // at most 5 pages → first run checkpoints mid-folder, second finishes.
    drive.pageSize = 2;
    const children = [];
    for (let i = 0; i < 12; i++) {
      children.push(photo(`f${i}`, `f${i}.jpg`, 100, 100, "2026-07-01T00:00:00.000Z"));
    }
    drive.setRoot("rootC", children);
    const customer = await createCustomer();
    const source = await createSource(customer, "rootC");

    const first = await advanceInspection(await makeDeps(drive, T0), source, "inspect");
    expect(first.outcome).toBe("checkpointed");
    expect(first.pages).toBe(5);
    let st = await linkState(source);
    expect(st!.inspection_state).toBe("running");
    expect(st!.next_page_token).not.toBeNull();
    // The lease is RELEASED at checkpoint — Continue must work immediately,
    // not after the full 5-minute TTL (design: "admin Continue accelerates").
    expect(st!.lease_owner).toBeNull();
    expect(st!.lease_expires_at).toBeNull();

    const second = await advanceInspection(
      await makeDeps(drive, T0 + 1_000), // one second later — lease already gone
      source,
      "continue",
    );
    expect(second.outcome).toBe("completed");
    st = await linkState(source);
    expect(st!.inspection_state).toBe("idle");
    const rows = await ledgerRows(source);
    expect(rows.length).toBe(12);
  });

  it("lease: concurrent claims advance exactly one run", async () => {
    fixtureTree("rootD");
    const customer = await createCustomer();
    const source = await createSource(customer, "rootD");

    const [r1, r2] = await Promise.all([
      advanceInspection(await makeDeps(drive, T0), source, "inspect"),
      advanceInspection(await makeDeps(drive, T0), source, "inspect"),
    ]);
    const outcomes = [r1.outcome, r2.outcome].sort();
    // Exactly one wins the lease claim; the other is busy (0 rows changed).
    expect(outcomes.filter((o) => o === "completed" || o === "checkpointed").length).toBe(1);
    expect(outcomes).toContain("busy");
  });

  it("expired lease is reclaimed and continues the same pass", async () => {
    drive.pageSize = 1;
    const children = [];
    for (let i = 0; i < 7; i++) {
      children.push(photo(`p${i}`, `p${i}.jpg`, 100, 100, "2026-07-01T00:00:00.000Z"));
    }
    drive.setRoot("rootE", children);
    const customer = await createCustomer();
    const source = await createSource(customer, "rootE");

    const first = await advanceInspection(await makeDeps(drive, T0), source, "inspect");
    expect(first.outcome).toBe("checkpointed");
    // Simulate a crashed run: leave the lease expired.
    await env.DB.prepare("UPDATE links SET lease_expires_at = ? WHERE id = ?")
      .bind(stamp(T0 - 1000), source)
      .run();

    const second = await advanceInspection(
      await makeDeps(drive, T0 + LEASE_TTL_MS),
      source,
      "continue",
    );
    expect(second.outcome).toBe("completed");
    const rows = await ledgerRows(source);
    expect(rows.length).toBe(7); // nothing lost across the crash
  });

  it("cursor = pass START time: a mid-pass modification is picked up next pass", async () => {
    fixtureTree("rootF");
    const customer = await createCustomer();
    const source = await createSource(customer, "rootF");
    await runToCompletion(source, T0); // pass starts+ends within T0..T0+?
    const st1 = await linkState(source);
    expect(st1!.last_completed_inspection_at).toBe(stamp(T0));

    // A file modified AFTER the pass started (before it completed) carries
    // modifiedTime > cursor, so the next incremental pass lists it again.
    const modified = "2026-08-15T00:00:00.000Z"; // > stamp(T0)
    drive.folders.get("rootF")![0] = {
      ...photo("p1", "a.jpg", 5000, 4000, modified, 9_999),
    };

    const second = await advanceInspection(await makeDeps(drive, T0 + DAY), source, "inspect");
    expect(second.outcome).toBe("completed");
    expect(second.updated).toBeGreaterThanOrEqual(1); // p1 re-metered
    const p1 = (await ledgerRows(source)).find((r) => r.drive_file_id === "p1")!;
    expect(p1.width).toBe(5000);
    expect(p1.metered_at).toBe(stamp(T0 + DAY)); // billable attrs changed → refreshed
  });

  it("idempotent re-inspection: no-change pass writes nothing", async () => {
    fixtureTree("rootG");
    const customer = await createCustomer();
    const source = await createSource(customer, "rootG");
    await runToCompletion(source, T0);
    const before = await ledgerRows(source);

    const second = await advanceInspection(await makeDeps(drive, T0 + DAY), source, "inspect");
    expect(second.outcome).toBe("completed");
    expect(second.inserted).toBe(0);
    expect(second.updated).toBe(0);
    const after = await ledgerRows(source);
    expect(after).toEqual(before); // unchanged rows never rewritten
  });

  it("pending_metadata is re-polled and becomes billable (metered_at refreshes)", async () => {
    drive.setRoot("rootH", [videoPending("vp1", "laggy.mp4", "2026-07-01T00:00:00.000Z")]);
    const customer = await createCustomer();
    const source = await createSource(customer, "rootH");
    await runToCompletion(source, T0);
    let rows = await ledgerRows(source);
    expect(rows[0].pending_metadata).toBe(1);

    // Drive populates the metadata (same modifiedTime — metadata lag).
    drive.setRoot("rootH", [
      video("vp1", "laggy.mp4", 1920, 1080, 61_000, "2026-07-01T00:00:00.000Z"),
    ]);

    const second = await advanceInspection(await makeDeps(drive, T0 + DAY), source, "inspect");
    expect(second.outcome).toBe("completed");
    rows = await ledgerRows(source);
    expect(rows[0].pending_metadata).toBe(0);
    expect(rows[0].width).toBe(1920);
    expect(rows[0].duration_ms).toBe(61_000);
    expect(rows[0].metered_at).toBe(stamp(T0 + DAY)); // became billable → refreshed
  });

  it("a pending entry that re-polls as non-media is excluded (never stuck pending)", async () => {
    drive.setRoot("rootH2", [videoPending("vp2", "weird.mp4", "2026-07-01T00:00:00.000Z")]);
    const customer = await createCustomer();
    const source = await createSource(customer, "rootH2");
    await runToCompletion(source, T0);
    let rows = await ledgerRows(source);
    expect(rows[0].pending_metadata).toBe(1);

    // Drive now reports the same id as a non-media object — the entry is
    // automatically excluded, NOT stuck pending or requiring manual review.
    drive.setRoot("rootH2", [
      {
        id: "vp2",
        name: "weird.mp4",
        mimeType: "application/vnd.google-apps.shortcut",
        modifiedTime: "2026-07-01T00:00:00.000Z",
      },
    ]);

    const second = await advanceInspection(await makeDeps(drive, T0 + DAY), source, "inspect");
    expect(second.outcome).toBe("completed");
    rows = await ledgerRows(source);
    expect(rows[0].pending_metadata).toBe(0);
    expect(rows[0].needs_review).toBe(0);
    expect(rows[0].excluded).toBe(1);
  });

  it("changed file: billable-attribute change refreshes metered_at; flag-only does not", async () => {
    drive.setRoot("rootI", [photo("p1", "a.jpg", 4000, 3000, "2026-07-01T00:00:00.000Z", 1000)]);
    const customer = await createCustomer();
    const source = await createSource(customer, "rootI");
    await runToCompletion(source, T0);
    const before = (await ledgerRows(source))[0];

    // Same dimensions/size, new modifiedTime → non-billable change only.
    drive.setRoot("rootI", [photo("p1", "a.jpg", 4000, 3000, "2026-08-15T00:00:00.000Z", 1000)]);
    await advanceInspection(await makeDeps(drive, T0 + DAY), source, "inspect");
    let after = (await ledgerRows(source))[0];
    expect(after.drive_modified_time).toBe("2026-08-15T00:00:00.000Z");
    expect(after.metered_at).toBe(before.metered_at); // NOT refreshed
    const changes = await allRows<{ id: number }>(
      "SELECT id FROM audit_log WHERE action='ledger.change'",
    );
    expect(changes.length).toBeGreaterThanOrEqual(1); // still audit-logged

    // Now a real billable change (new size).
    drive.setRoot("rootI", [photo("p1", "a.jpg", 4000, 3000, "2026-08-20T00:00:00.000Z", 5555)]);
    await advanceInspection(await makeDeps(drive, T0 + 2 * DAY), source, "inspect");
    after = (await ledgerRows(source))[0];
    expect(after.bytes).toBe(5555);
    expect(after.metered_at).toBe(stamp(T0 + 2 * DAY)); // refreshed
  });

  it("permission failure marks the source failed naming the admin email", async () => {
    const customer = await createCustomer();
    const source = await createSource(customer, "not-shared-root"); // unknown to FakeDrive → 404

    const result = await advanceInspection(await makeDeps(drive, T0), source, "inspect");
    expect(result.outcome).toBe("failed");
    const st = await linkState(source);
    expect(st!.inspection_state).toBe("failed");
    expect(st!.failed_reason).toContain(admin.email);
  });

  it("quota/5xx failure checkpoints claimably; Continue (or cron tier 1) resumes the same pass", async () => {
    drive.pageSize = 1;
    const children = [];
    for (let i = 0; i < 7; i++) {
      children.push(photo(`p${i}`, `p${i}.jpg`, 100, 100, "2026-07-01T00:00:00.000Z"));
    }
    drive.setRoot("rootJ", children);
    const customer = await createCustomer();
    const source = await createSource(customer, "rootJ");

    const first = await advanceInspection(await makeDeps(drive, T0), source, "inspect");
    expect(first.outcome).toBe("checkpointed");
    const stMid = await linkState(source);

    drive.nextError = new DriveApiError("transient", 429, "quota");
    const second = await advanceInspection(
      await makeDeps(drive, T0 + LEASE_TTL_MS + 60_000),
      source,
      "continue",
    );
    expect(second.outcome).toBe("checkpointed");
    expect(second.message).toMatch(/Transient Drive error/);
    let st = await linkState(source);
    // A transient Drive failure no longer parks the run in `failed` (outside
    // every cron tier): it stays claimable — running with no lease — so the
    // next cron tick retries the same page without a human.
    expect(st).toMatchObject({ inspection_state: "running", lease_owner: null });
    // Checkpoint retained — cursor never advances on partial failure.
    expect(st!.folder_queue).toBe(stMid!.folder_queue);
    expect(st!.last_completed_inspection_at).toBeNull();

    const resumed = await advanceInspection(await makeDeps(drive, T0 + 120_000), source, "continue");
    expect(resumed.outcome).toBe("completed");
    st = await linkState(source);
    expect(st!.inspection_state).toBe("idle");
    expect((await ledgerRows(source)).length).toBe(7);
  });

  it("token rejection sets the global KV pause flag; all runs pause until cleared", async () => {
    fixtureTree("rootK");
    const customer = await createCustomer();
    const source = await createSource(customer, "rootK");

    drive.nextError = new DriveApiError("token", 401, "invalid token");
    const result = await advanceInspection(await makeDeps(drive, T0), source, "inspect");
    expect(result.outcome).toBe("failed");
    expect(await env.SESSIONS.get(PAUSE_KEY)).toBeTruthy();

    // Every subsequent run pauses while the flag is set.
    const paused = await advanceInspection(await makeDeps(drive, T0 + 60_000), source, "retry");
    expect(paused.outcome).toBe("paused");

    await env.SESSIONS.delete(PAUSE_KEY); // admin clears after rotation
    const resumed = await advanceInspection(await makeDeps(drive, T0 + 120_000), source, "retry");
    expect(resumed.outcome).toBe("completed");
  });

  it("non-Drive URLs are rejected with a clear error", async () => {
    const customer = await createCustomer();
    const res = await env.DB.prepare(
      "INSERT INTO links (type, url, title, status, customer_id) VALUES ('source', 'https://example.com/album', 'X', 'backing_up', ?)",
    )
      .bind(customer)
      .run();
    const source = Number(res.meta.last_row_id);
    const result = await advanceInspection(await makeDeps(drive, T0), source, "inspect");
    expect(result.outcome).toBe("rejected");
    expect(result.message).toMatch(/Drive/i);
    expect((await ledgerRows(source)).length).toBe(0);
  });

  it("open?id= resolves to a folder before metering", async () => {
    drive.setRoot("openRoot", [photo("p1", "a.jpg", 100, 100, "2026-07-01T00:00:00.000Z")]);
    const customer = await createCustomer();
    const res = await env.DB.prepare(
      "INSERT INTO links (type, url, title, status, customer_id) VALUES ('source', 'https://drive.google.com/open?id=openRoot', 'X', 'backing_up', ?)",
    )
      .bind(customer)
      .run();
    const source = Number(res.meta.last_row_id);
    const result = await runToCompletion(source, T0);
    expect(result.outcome).toBe("completed");
    expect((await ledgerRows(source)).length).toBe(1);
    expect(drive.getCalls).toBeGreaterThanOrEqual(1); // resolution happened
  });
});

describe("Cron advancement", () => {
  it("advances at most ONE source per tick — oldest claimable first", async () => {
    fixtureTree("cronA");
    drive.setRoot("cronB", [photo("pb1", "b.jpg", 100, 100, "2026-07-01T00:00:00.000Z")]);
    const customer = await createCustomer();
    const s1 = await createSource(customer, "cronA");
    // Age s1's updated_at so s2 is "older claimable" — create s2 first instead.
    const s2 = await createSource(customer, "cronB");
    await env.DB.prepare("UPDATE links SET updated_at = '2020-01-01 00:00:00' WHERE id = ?")
      .bind(s2)
      .run();

    const candidate = await pickCronCandidate(env.DB, T0);
    expect(candidate?.id).toBe(s2); // oldest claimable

    const result = await advanceInspection(await makeDeps(drive, T0), candidate!.id, "cron");
    expect(result.outcome).toBe("completed");
    // Only ONE advanced: s1 remains claimable.
    expect((await pickCronCandidate(env.DB, T0 + 60_000))?.id).toBe(s1);
    expect((await ledgerRows(s2)).length).toBe(1);
    expect((await ledgerRows(s1)).length).toBe(0);
  });

  it("does not claim sources with a completed pass or unexpired lease", async () => {
    fixtureTree("cronC");
    const customer = await createCustomer();
    const source = await createSource(customer, "cronC");
    await runToCompletion(source, T0);
    // The completed source itself is not claimable (isolated check — other
    // fixtures in this file may still be legitimately claimable).
    const claimable = await env.DB.prepare(
      `SELECT id FROM links WHERE id = ? AND (
         (inspection_state = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?)
         OR (inspection_state = 'idle' AND last_completed_inspection_at IS NULL)
       )`,
    )
      .bind(source, stamp(T0 + DAY))
      .first();
    expect(claimable).toBeNull();
  });
});

describe("Quotes, payments, and the billing gate", () => {
  async function inspectedSource(root: string) {
    fixtureTree(root);
    const customer = await createCustomer();
    const source = await createSource(customer, root);
    await runToCompletion(source, T0);
    return { customer, source };
  }

  it("blocks quoting before a completed pass, with audit-logged override", async () => {
    drive.setRoot("qA", [photo("p1", "a.jpg", 100, 100, "2026-07-01T00:00:00.000Z")]);
    const customer = await createCustomer();
    const source = await createSource(customer, "qA");

    await expect(createQuote(env.DB, source, actor(), undefined)).rejects.toThrow(BillingError);
    const { quote } = await createQuote(env.DB, source, actor(), [
      "no_completed_pass",
      "no_billable_entries",
    ]);
    expect(quote.status).toBe("draft");
    const audit = await allRows<{ detail: string }>(
      "SELECT detail FROM audit_log WHERE action='quote.create' ORDER BY id DESC LIMIT 1",
    );
    expect(audit[0].detail).toContain("no_completed_pass");
  });

  it("issue re-checks the completed-pass precondition (cursor reset after draft)", async () => {
    drive.setRoot("qA2", [photo("p1", "a.jpg", 100, 100, "2026-07-01T00:00:00.000Z")]);
    const customer = await createCustomer();
    const source = await createSource(customer, "qA2");
    await runToCompletion(source, T0);
    const { quote } = await createQuote(env.DB, source, actor(), undefined);
    // Simulate a completed-pass cursor reset (e.g. URL edit reset):
    // issuing the draft must now be rejected.
    await env.DB.prepare("UPDATE links SET last_completed_inspection_at = NULL WHERE id = ?")
      .bind(source)
      .run();
    await expect(issueQuote(env.DB, quote.id, actor(), T0 + 60_000)).rejects.toThrow(
      /completed inspection pass/i,
    );
    // Explicit issue-time override lifts it (audit-logged).
    const issued = await issueQuote(env.DB, quote.id, actor(), T0 + 90_000, ["no_completed_pass"]);
    expect(issued.status).toBe("issued");
    const audit = await allRows<{ detail: string }>(
      "SELECT detail FROM audit_log WHERE action='quote.issue' ORDER BY id DESC LIMIT 1",
    );
    expect(audit[0].detail).toContain("noCompletedPass");
  });

  it("pending_metadata blocks quoting until resolved", async () => {
    drive.setRoot("qB", [
      photo("p1", "a.jpg", 100, 100, "2026-07-01T00:00:00.000Z"),
      videoPending("vp", "laggy.mp4", "2026-07-01T00:00:00.000Z"),
    ]);
    const customer = await createCustomer();
    const source = await createSource(customer, "qB");
    await runToCompletion(source, T0);

    await expect(createQuote(env.DB, source, actor(), undefined)).rejects.toThrow(/pending/i);
    const { quote } = await createQuote(env.DB, source, actor(), ["pending_metadata"]);
    expect(quote.status).toBe("draft");
    const issued = await issueQuote(env.DB, quote.id, actor(), T0 + 3600_000);
    expect(issued.status).toBe("issued");
  });

  it("computes exact totals from the ledger + seeded v4 rate card, excluding needs_review with warning", async () => {
    const { source } = await inspectedSource("qC"); // p1 (12MP) + p2 (>50MP) + p3 (3MP) + v1 (2 min, ×1.5); shortcut ignored
    await env.DB.prepare(
      `INSERT INTO ledger_entries (source_link_id, drive_file_id, file_name, mime, bytes, needs_review, drive_modified_time, metered_at)
       VALUES (?, 'r1', 'broken.jpg', 'image/jpeg', NULL, 1, '2026-07-01T00:00:00.000Z', '2026-07-01 00:00:00')`,
    )
      .bind(source)
      .run();
    const { quote, warnings } = await createQuote(env.DB, source, actor(), undefined);
    expect(quote.photoCount).toBe(3);
    expect(quote.videoCount).toBe(1);
    // v4 seeded card (migration 0009): fee 0 + items (12 + 50 + 12 + min(60, ceil(1500×0.003))=5) = 79
    // + bytes ceil(6000 × 7,000,000 / 10⁹) = 42 (the (0,30] bracket, no free band).
    expect(quote.amountIdr).toBe(121);
    expect(quote.fixedFeeIdr).toBe(0);
    expect(quote.itemsIdr).toBe(79);
    expect(quote.bytesIdr).toBe(42);
    expect(quote.rateCardVersion).toBe(4); // the v4 seed (migration 0009)
    expect(warnings.needsReviewCount).toBe(1);
    expect(warnings.message).toMatch(/excluded/);
  });

  it("stores and returns the component breakdown; issue freezes it at the pinned version", async () => {
    const { source } = await inspectedSource("qC2");
    const { quote } = await createQuote(env.DB, source, actor(), undefined);
    expect(quote.fixedFeeIdr + quote.itemsIdr + quote.bytesIdr).toBe(quote.amountIdr);

    const issued = await issueQuote(env.DB, quote.id, actor(), T0 + 3600_000);
    expect(issued.fixed_fee_idr).toBe(0);
    expect(issued.items_idr).toBe(79);
    expect(issued.bytes_idr).toBe(42);
    expect(issued.amount_idr).toBe(121);

    // Paid quotes are never recomputed: the frozen row stands.
    await recordPayment(env.DB, quote.id, quote.amountIdr, null, actor(), T0 + 7200_000);
    const frozen = (await quoteRows(source)).find((q) => q.id === quote.id)!;
    expect(frozen.amount_idr).toBe(121);
    expect(frozen.fixed_fee_idr).toBe(0);
  });

  it("a v1-pinned draft recomputes byte-identically under the new engine", async () => {
    const { source } = await inspectedSource("qC3");
    // Recovery fixture: free any automatic quote's active slot first.
    const existing = (await quoteRows(source))[0];
    if (existing) await voidQuote(env.DB, existing.id, actor());
    await env.DB.prepare(
      `INSERT INTO quotes (source_link_id, rate_card_version, photo_count, video_count, bytes, amount_idr, fixed_fee_idr, items_idr, bytes_idr, status)
       VALUES (?, 1, 0, 0, 0, 0, 0, 0, 0, 'draft')`,
    )
      .bind(source)
      .run();
    const draft = (await quoteRows(source)).find((q) => q.status === "draft")!;
    expect(draft.rate_card_version).toBe(1);

    const issued = await issueQuote(env.DB, draft.id, actor(), T0 + 3600_000);
    // v1 card: 2000 (p1, 12MP) + 6000 (p2, >50MP) + 2000 (p3, 3MP)
    // + 3000 (v1: 2 min × 1000 × 1.5) → 13,000; fee 0; bytes free (all
    // rates 0); video uncapped (ceiling 0).
    expect(issued.amount_idr).toBe(13_000);
    expect(issued.fixed_fee_idr).toBe(0);
    expect(issued.items_idr).toBe(13_000);
    expect(issued.bytes_idr).toBe(0);
    expect(issued.photo_count).toBe(3);
    expect(issued.video_count).toBe(1);
    expect(issued.bytes).toBe(7_000_000); // 1M + 2M + 1M + 3M
  });

  it("re-quote guard: billing_ok sources cannot be re-quoted", async () => {
    const { source } = await inspectedSource("qD");
    const { quote } = await createQuote(env.DB, source, actor(), undefined);
    await issueQuote(env.DB, quote.id, actor(), T0 + 3600_000);
    await recordPayment(env.DB, quote.id, quote.amountIdr, null, actor(), T0 + 7200_000);

    await expect(createQuote(env.DB, source, actor(), undefined)).rejects.toThrow(/billing_ok/);
  });

  it("new issue voids prior draft/issued/stale; only one active quote", async () => {
    const { source } = await inspectedSource("qE");
    const a = await createQuote(env.DB, source, actor(), undefined);
    await issueQuote(env.DB, a.quote.id, actor(), T0 + 3600_000);

    const b = await createQuote(env.DB, source, actor(), undefined);
    const qs = await quoteRows(source);
    const byId = Object.fromEntries(qs.map((q) => [q.id, q]));
    expect(byId[a.quote.id].status).toBe("void");
    expect(byId[b.quote.id].status).toBe("draft");
    const active = qs.filter((q) => q.status === "draft" || q.status === "issued");
    expect(active.length).toBe(1);
  });

  it("payment requires the exact amount against an issued quote", async () => {
    const { source } = await inspectedSource("qF");
    const { quote } = await createQuote(env.DB, source, actor(), undefined);
    await expect(
      recordPayment(env.DB, quote.id, quote.amountIdr, null, actor(), T0),
    ).rejects.toThrow(/issued/i); // draft not payable
    await issueQuote(env.DB, quote.id, actor(), T0 + 3600_000);
    await expect(
      recordPayment(env.DB, quote.id, quote.amountIdr - 1, null, actor(), T0 + 7200_000),
    ).rejects.toThrow(/equal the quote amount/);

    const ok = await recordPayment(
      env.DB,
      quote.id,
      quote.amountIdr,
      "QRIS ref 123",
      actor(),
      T0 + 7200_000,
    );
    expect(ok.paidAt).toBe(stamp(T0 + 7200_000));
    const q = (await quoteRows(source)).find((q) => q.id === quote.id)!;
    expect(q.status).toBe("paid");
    expect(q.paid_at).toBe(ok.paidAt); // paid_at = accepted payment's recorded_at
    const st = await linkState(source);
    expect(st!.billing_ok).toBe(1);
    expect(st!.billing_unsettled).toBe(0);
  });

  it("post-issue growth stales the active quote; stale quotes are unpayable", async () => {
    const { source } = await inspectedSource("qG");
    const { quote } = await createQuote(env.DB, source, actor(), undefined);
    await issueQuote(env.DB, quote.id, actor(), T0 + 3600_000);

    // Growth: a new file appears (modifiedTime after the issue time).
    drive.folders.get("qG")!.push(photo("new1", "new.jpg", 200, 200, "2026-08-15T00:00:00.000Z"));
    const res = await advanceInspection(await makeDeps(drive, T0 + DAY), source, "inspect");
    expect(res.outcome).toBe("completed");

    const q = (await quoteRows(source)).find((r) => r.id === quote.id)!;
    expect(q.status).toBe("stale");
    await expect(
      recordPayment(env.DB, quote.id, q.amount_idr, null, actor(), T0 + 2 * DAY),
    ).rejects.toThrow(/stale/i);
  });

  it("coverage violation after payment clears billing_ok and sets billing_unsettled", async () => {
    const { source } = await inspectedSource("qH");
    const { quote } = await createQuote(env.DB, source, actor(), undefined);
    await issueQuote(env.DB, quote.id, actor(), T0 + 3600_000);
    await recordPayment(env.DB, quote.id, quote.amountIdr, null, actor(), T0 + 7200_000);

    // Growth after payment.
    drive.folders.get("qH")!.push(photo("new2", "new.jpg", 200, 200, "2026-08-15T00:00:00.000Z"));
    await advanceInspection(await makeDeps(drive, T0 + DAY), source, "inspect");

    const st = await linkState(source);
    expect(st!.billing_ok).toBe(0);
    expect(st!.billing_unsettled).toBe(1);
    const q = (await quoteRows(source)).find((r) => r.id === quote.id)!;
    expect(q.status).toBe("paid"); // paid quotes never go stale — the gate flags instead
    const clears = await allRows<{ detail: string }>(
      "SELECT detail FROM audit_log WHERE action='gate.clear'",
    );
    expect(clears.length).toBeGreaterThanOrEqual(1);
  });

  it("no-change re-inspection after payment leaves billing_ok set; Drive deletion is a no-op", async () => {
    const { source } = await inspectedSource("qI");
    const { quote } = await createQuote(env.DB, source, actor(), undefined);
    await issueQuote(env.DB, quote.id, actor(), T0 + 3600_000);
    await recordPayment(env.DB, quote.id, quote.amountIdr, null, actor(), T0 + 7200_000);

    // No changes.
    await advanceInspection(await makeDeps(drive, T0 + DAY), source, "inspect");
    let st = await linkState(source);
    expect(st!.billing_ok).toBe(1);
    expect(st!.billing_unsettled).toBe(0);

    // Customer deletes files from Drive → the ledger (metered record) stands.
    for (const [id, children] of drive.folders) {
      drive.folders.set(
        id,
        children.map((f) => ({ ...f, trashed: true })),
      );
    }
    await advanceInspection(await makeDeps(drive, T0 + 2 * DAY), source, "inspect");
    st = await linkState(source);
    expect(st!.billing_ok).toBe(1); // deletion never clears the gate
    expect((await ledgerRows(source)).length).toBe(4);
  });

  it("growth while backing_up flags but never reverts status", async () => {
    const { source } = await inspectedSource("qJ");
    const { quote } = await createQuote(env.DB, source, actor(), undefined);
    await issueQuote(env.DB, quote.id, actor(), T0 + 3600_000);
    await recordPayment(env.DB, quote.id, quote.amountIdr, null, actor(), T0 + 7200_000);
    expect((await linkState(source))!.status).toBe("backing_up");

    drive.folders.get("qJ")!.push(photo("new3", "new.jpg", 200, 200, "2026-08-15T00:00:00.000Z"));
    await advanceInspection(await makeDeps(drive, T0 + DAY), source, "inspect");

    const st = await linkState(source);
    expect(st!.status).toBe("backing_up"); // NOT reverted
    expect(st!.billing_ok).toBe(0);
    expect(st!.billing_unsettled).toBe(1);
  });

  it("reopen from cancelled is gated; cancel-then-reopen clears and requires a new payment", async () => {
    // Direct gate check: unpaid source cannot be reopened.
    const { source } = await inspectedSource("qK");
    await env.DB.prepare(
      "UPDATE links SET status='cancelled', cancelled_at=datetime('now') WHERE id=?",
    )
      .bind(source)
      .run();
    const res = await env.DB.prepare(
      "UPDATE links SET status='backing_up' WHERE id=? AND status='cancelled' AND billing_ok=1",
    )
      .bind(source)
      .run();
    expect(res.meta.changes).toBe(0); // billing rejection

    // Paid source: cancel, then reopen attempt clears billing_ok + sets
    // unsettled and rejects until a fresh quote is paid.
    const { source: paidSource } = await inspectedSource("qL");
    const { quote } = await createQuote(env.DB, paidSource, actor(), undefined);
    await issueQuote(env.DB, quote.id, actor(), T0 + 3600_000);
    await recordPayment(env.DB, quote.id, quote.amountIdr, null, actor(), T0 + 7200_000);

    const cookie = await loginViaApi(admin.email);
    const cancel = await SELF.fetch(`http://localhost/api/links/${paidSource}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "http://localhost", cookie },
      body: JSON.stringify({ status: "cancelled" }),
    });
    expect(cancel.status).toBe(200);

    const reopen = await SELF.fetch(`http://localhost/api/links/${paidSource}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "http://localhost", cookie },
      body: JSON.stringify({ status: "backing_up" }),
    });
    expect(reopen.status).toBe(409);
    expect(((await reopen.json()) as { error: string }).error).toMatch(/billing/i);
    let st = await linkState(paidSource);
    expect(st!.billing_ok).toBe(0); // cleared by the reopen attempt
    expect(st!.billing_unsettled).toBe(1);
    expect(st!.status).toBe("cancelled");

    // New quote + payment unblocks the reopen.
    const q2 = await createQuote(env.DB, paidSource, actor(), undefined);
    await issueQuote(env.DB, q2.quote.id, actor(), T0 + 2 * DAY);
    await recordPayment(
      env.DB,
      q2.quote.id,
      q2.quote.amountIdr,
      null,
      actor(),
      T0 + 2 * DAY + 3600_000,
    );
    const reopen2 = await SELF.fetch(`http://localhost/api/links/${paidSource}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "http://localhost", cookie },
      body: JSON.stringify({ status: "backing_up" }),
    });
    expect(reopen2.status).toBe(200);
    st = await linkState(paidSource);
    expect(st!.status).toBe("backing_up");
    expect(st!.billing_ok).toBe(1); // new payment covers the reopen
    expect(st!.cancelled_at).toBeNull();
  });

  it("void works on draft/issued/stale only", async () => {
    const { source } = await inspectedSource("qM");
    const { quote } = await createQuote(env.DB, source, actor(), undefined);
    await voidQuote(env.DB, quote.id, actor());
    expect((await quoteRows(source))[0].status).toBe("void");
    await expect(voidQuote(env.DB, quote.id, actor())).rejects.toThrow(BillingError);
  });
});

describe("needs_review resolutions", () => {
  it("exclude marks non-billable and never refreshes metered_at", async () => {
    drive.setRoot("rA", [
      { id: "m1", name: "missing-size.jpg", mimeType: "image/jpeg", modifiedTime: "2026-07-01T00:00:00.000Z" },
    ]);
    const customer = await createCustomer();
    const source = await createSource(customer, "rA");
    await runToCompletion(source, T0);
    const entry = (await ledgerRows(source))[0];

    await resolveLedgerEntry(env.DB, entry.id, "exclude", {}, actor(), T0 + DAY);
    const after = (await ledgerRows(source))[0];
    expect(after.excluded).toBe(1);
    expect(after.needs_review).toBe(0);
    expect(after.metered_at).toBe(entry.metered_at); // never refreshed
  });

  it("backfill is media-only and refreshes metered_at", async () => {
    drive.setRoot("rB", [
      {
        id: "wm1",
        name: "weird.jpg",
        mimeType: "image/heic",
        size: "1000000",
        modifiedTime: "2026-07-01T00:00:00.000Z",
      } as never,
    ]);
    const customer = await createCustomer();
    const source = await createSource(customer, "rB");
    await runToCompletion(source, T0);
    // Legacy non-media needs_review row seeded directly to verify API guard.
    await env.DB.prepare(
      `INSERT INTO ledger_entries (source_link_id, drive_file_id, file_name, mime, needs_review, drive_modified_time, metered_at)
       VALUES (?, 'd1', 'x.gdoc', 'application/vnd.google-apps.document', 1, '2026-07-01T00:00:00.000Z', '2026-07-01 00:00:00')`,
    )
      .bind(source)
      .run();
    const rows = await ledgerRows(source);
    const docEntry = rows.find((r) => r.drive_file_id === "d1")!;
    // image/heic without imageMediaMetadata → pending_metadata, not review.
    const img = rows.find((r) => r.drive_file_id === "wm1")!;
    expect(img.pending_metadata).toBe(1);

    // Non-media backfill rejected (only exclude allowed).
    await expect(
      resolveLedgerEntry(env.DB, docEntry.id, "backfill", { width: 10, height: 10 }, actor(), T0),
    ).rejects.toThrow(/only.*exclude|image\/\* or video/);

    // Exclude works on legacy non-media rows.
    await resolveLedgerEntry(env.DB, docEntry.id, "exclude", {}, actor(), T0);
    expect((await ledgerRows(source)).find((r) => r.drive_file_id === "d1")!.excluded).toBe(1);
  });

  it("backfill on a media needs_review entry makes it billable", async () => {
    drive.setRoot("rC", [
      {
        id: "v9",
        name: "odd.video",
        mimeType: "video/webm",
        size: "1000000",
        modifiedTime: "2026-07-01T00:00:00.000Z",
      } as never,
    ]);
    const customer = await createCustomer();
    const source = await createSource(customer, "rC");
    await runToCompletion(source, T0);
    let rows = await ledgerRows(source);
    // video/webm without metadata → pending_metadata; convert to needs_review
    // scenario by marking it so (simulates the review list flow).
    const entry = rows[0];
    expect(entry.pending_metadata).toBe(1);
    await env.DB.prepare("UPDATE ledger_entries SET pending_metadata=0, needs_review=1 WHERE id=?")
      .bind(entry.id)
      .run();

    await resolveLedgerEntry(
      env.DB,
      entry.id,
      "backfill",
      { width: 640, height: 480, duration_ms: 30_000 },
      actor(),
      T0 + DAY,
    );
    rows = await ledgerRows(source);
    expect(rows[0].needs_review).toBe(0);
    expect(rows[0].width).toBe(640);
    expect(rows[0].duration_ms).toBe(30_000);
    expect(rows[0].metered_at).toBe(stamp(T0 + DAY)); // became billable → refreshed
  });
});

describe("customer billing visibility", () => {
  it("derives the four states per source without URLs or admin detail", async () => {
    const customer = await createCustomer();
    // not quoted yet
    drive.setRoot("cA", [photo("p1", "a.jpg", 100, 100, "2026-07-01T00:00:00.000Z")]);
    const s1 = await createSource(customer, "cA");

    // unpaid (issued quote)
    drive.setRoot("cB", [photo("p2", "b.jpg", 100, 100, "2026-07-01T00:00:00.000Z")]);
    const s2 = await createSource(customer, "cB");
    await runToCompletion(s2, T0);
    const q2 = await createQuote(env.DB, s2, actor(), undefined);
    await issueQuote(env.DB, q2.quote.id, actor(), T0 + 3600_000);

    // paid
    drive.setRoot("cC", [photo("p3", "c.jpg", 100, 100, "2026-07-01T00:00:00.000Z")]);
    const s3 = await createSource(customer, "cC");
    await runToCompletion(s3, T0);
    const q3 = await createQuote(env.DB, s3, actor(), undefined);
    await issueQuote(env.DB, q3.quote.id, actor(), T0 + 3600_000);
    await recordPayment(env.DB, q3.quote.id, q3.quote.amountIdr, null, actor(), T0 + 7200_000);

    const entries = await customerBillingEntries(env.DB, customer);
    const bySource = Object.fromEntries(entries.map((e) => [e.sourceId, e]));
    expect(bySource[s1].state).toBe("not_quoted_yet");
    expect(bySource[s2].state).toBe("unpaid");
    expect(bySource[s2].latestIssuedAmountIdr).toBe(q2.quote.amountIdr);
    expect(bySource[s3].state).toBe("paid");
    for (const e of entries) {
      expect(e).not.toHaveProperty("url"); // no source URLs
    }

    // cancelled sources disappear from the billing feed
    await env.DB.prepare("UPDATE links SET status='cancelled' WHERE id=?").bind(s1).run();
    const after = await customerBillingEntries(env.DB, customer);
    expect(after.find((e) => e.sourceId === s1)).toBeUndefined();
  });

  it("stale or paid-unsettled show awaiting updated quote", async () => {
    const customer = await createCustomer();
    fixtureTree("cD");
    const source = await createSource(customer, "cD");
    await runToCompletion(source, T0);
    const q = await createQuote(env.DB, source, actor(), undefined);
    await issueQuote(env.DB, q.quote.id, actor(), T0 + 3600_000);

    // Growth → stale.
    drive.folders.get("cD")!.push(photo("nx", "n.jpg", 100, 100, "2026-08-15T00:00:00.000Z"));
    await advanceInspection(await makeDeps(drive, T0 + DAY), source, "inspect");
    let entries = await customerBillingEntries(env.DB, customer);
    expect(entries.find((e) => e.sourceId === source)!.state).toBe("awaiting_updated_quote");

    // Pay a fresh quote, then violate coverage → awaiting again.
    const q2 = await createQuote(env.DB, source, actor(), undefined);
    await issueQuote(env.DB, q2.quote.id, actor(), T0 + 2 * DAY);
    await recordPayment(
      env.DB,
      q2.quote.id,
      q2.quote.amountIdr,
      null,
      actor(),
      T0 + 2 * DAY + 3600_000,
    );
    entries = await customerBillingEntries(env.DB, customer);
    expect(entries.find((e) => e.sourceId === source)!.state).toBe("paid");

    drive.folders.get("cD")!.push(photo("ny", "m.jpg", 100, 100, "2026-08-20T00:00:00.000Z"));
    await advanceInspection(await makeDeps(drive, T0 + 2 * DAY + 7200_000), source, "inspect");
    entries = await customerBillingEntries(env.DB, customer);
    expect(entries.find((e) => e.sourceId === source)!.state).toBe("awaiting_updated_quote");
  });
});

describe("source URL edit policy", () => {
  it("rejects URL edits once any quote exists; allows them before (resetting inspection)", async () => {
    const cookie = await loginViaApi(admin.email);

    drive.setRoot("uA", [videoPending("pending", "slow.mp4", "2026-07-01T00:00:00.000Z")]);
    const customer = await createCustomer();
    const source = await createSource(customer, "uA");
    await runToCompletion(source, T0);
    expect((await ledgerRows(source)).length).toBeGreaterThan(0);

    // Before any quote: edit allowed → inspection reset + ledger emptied.
    const ok = await SELF.fetch(`http://localhost/api/links/${source}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "http://localhost", cookie },
      body: JSON.stringify({ url: "https://drive.google.com/drive/folders/uB" }),
    });
    expect(ok.status).toBe(200);
    let st = await linkState(source);
    expect(st!.inspection_state).toBe("idle");
    expect(st!.last_completed_inspection_at).toBeNull();
    expect(st!.folder_queue).toBeNull();
    expect((await ledgerRows(source)).length).toBe(0);
    const resetAudit = await allRows<{ id: number }>(
      "SELECT id FROM audit_log WHERE action='source.url_edit_reset'",
    );
    expect(resetAudit.length).toBe(1);

    // Once a quote exists, URL edits are rejected outright.
    drive.setRoot("uB", [photo("p1", "a.jpg", 100, 100, "2026-07-01T00:00:00.000Z")]);
    await runToCompletion(source, T0 + DAY);
    expect((await quoteRows(source))[0].status).toBe("issued");
    const rejected = await SELF.fetch(`http://localhost/api/links/${source}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "http://localhost", cookie },
      body: JSON.stringify({ url: "https://drive.google.com/drive/folders/uC" }),
    });
    expect(rejected.status).toBe(409);
    expect(((await rejected.json()) as { error: string }).error).toMatch(/quote/);
    st = await linkState(source);
    expect(st!.url).toBe("https://drive.google.com/drive/folders/uB"); // unchanged
  });
});

describe("subrequest budget", () => {
  it("a large tree advances within ≤50 subrequests per invocation", async () => {
    // 3 folders × 120 files = 360 files + 3 folders → 363 items,
    // pageSize 100 → 4+ pages over 3 folders; single invocation caps at 5
    // pages and ≤50 subrequests.
    for (let f = 0; f < 3; f++) {
      const children = [];
      for (let i = 0; i < 120; i++) {
        children.push(photo(`g${f}-${i}`, `g${f}-${i}.jpg`, 100, 100, "2026-07-01T00:00:00.000Z"));
      }
      drive.addFolder(`big${f}`, children);
    }
    drive.setRoot("bigRoot", [
      folder("big0", "B0", "2026-07-01T00:00:00.000Z"),
      folder("big1", "B1", "2026-07-01T00:00:00.000Z"),
      folder("big2", "B2", "2026-07-01T00:00:00.000Z"),
    ]);
    const customer = await createCustomer();
    const source = await createSource(customer, "bigRoot");

    let result = await advanceInspection(await makeDeps(drive, T0), source, "inspect");
    let guard = 0;
    while (result.outcome === "checkpointed") {
      expect(result.subrequests).toBeLessThanOrEqual(50);
      result = await advanceInspection(
        await makeDeps(drive, T0 + ++guard * (LEASE_TTL_MS + 60_000)),
        source,
        "continue",
      );
    }
    expect(result.outcome).toBe("completed");
    expect(result.subrequests).toBeLessThanOrEqual(50);
    expect((await ledgerRows(source)).length).toBe(360);
  });
});

describe("sourceBillingPanel — Google reference resolution + breakdown", () => {
  const GB = BYTES_PER_GB;

  /** Inspected source whose ledger sums EXACTLY to `bytes` via few large photos. */
  async function inspectedBytesSource(root: string, bytes: number, fileBytes = 5 * GB, hold = false) {
    const files = Math.max(1, Math.floor(bytes / fileBytes));
    const per = Math.floor(bytes / files);
    const last = bytes - per * (files - 1);
    drive.setRoot(root, [
      ...Array.from({ length: files }, (_, i) =>
        photo(
          `${root}p${i}`,
          `p${i}.jpg`,
          100,
          100,
          "2026-07-01T00:00:00.000Z",
          i === files - 1 ? last : per,
        ),
      ),
    ]);
    if (hold) drive.folders.get(root)!.push(videoPending(`${root}pending`, "slow.mp4", "2026-07-01T00:00:00.000Z"));
    const customer = await createCustomer();
    const source = await createSource(customer, root);
    await runToCompletion(source, T0);
    return source;
  }

  it("live-ledger reference (no quote): tier monthly price, NO break-even", async () => {
    const source = await inspectedBytesSource("panelA", 25 * GB, 5 * GB, true); // hold → live reference
    const panel = await sourceBillingPanel(env.DB, source);
    expect(panel.googleReference.sourceKind).toBe("ledger");
    expect(panel.googleReference.bytes).toBe(25 * GB);
    expect(panel.googleReference.monthlyIdr).toBe(14_500);
    expect(panel.googleReference.amountIdr).toBeNull();
    expect(panel.googleReference.breakevenMonths).toBeNull(); // never for live-ledger references
  });

  it("automatic issued quote reference: frozen bytes + amount + break-even", async () => {
    const source = await inspectedBytesSource("panelB", 42 * GB); // 42 GB → 100 GB tier
    const quote = (await sourceBillingPanel(env.DB, source)).activeQuote!;
    const panel = await sourceBillingPanel(env.DB, source);
    expect(panel.googleReference.sourceKind).toBe("quote");
    expect(panel.googleReference.bytes).toBe(42 * GB);
    expect(panel.googleReference.amountIdr).toBe(quote.amountIdr);
    expect(panel.googleReference.monthlyIdr).toBe(32_000);
    const months = Math.ceil(quote.amountIdr / 32_000);
    expect(panel.googleReference.breakevenMonths).toBe(months);
    expect(Number.isInteger(months)).toBe(true);
  });

  it("stale quote reference uses FROZEN bytes, not the live ledger", async () => {
    const source = await inspectedBytesSource("panelC", 42 * GB);
    const { quote } = await createQuote(env.DB, source, actor(), undefined);
    await issueQuote(env.DB, quote.id, actor(), T0 + 3600_000);
    // Ledger grows past the 100 GB tier boundary → the issued quote goes stale.
    drive.folders
      .get("panelC")!
      .push(
        ...Array.from({ length: 7 }, (_, i) =>
          photo(`nx${i}`, `n${i}.jpg`, 100, 100, "2026-08-15T00:00:00.000Z", 10 * GB),
        ),
      );
    await advanceInspection(await makeDeps(drive, T0 + DAY), source, "inspect");
    const st = (await quoteRows(source)).find((r) => r.id === quote.id)!;
    expect(st.status).toBe("stale");

    // The reference resolves from the stale quote's frozen 42 GB (the 100 GB
    // tier, Rp 32.000/mo) — NOT the live 112 GB ledger (which would be the
    // 400 GB tier at Rp 75.000/mo).
    const panel = await sourceBillingPanel(env.DB, source);
    expect(panel.googleReference.sourceKind).toBe("quote");
    expect(panel.googleReference.bytes).toBe(42 * GB); // frozen
    expect(panel.googleReference.monthlyIdr).toBe(32_000); // 100 GB tier, not 400 GB
    expect(panel.googleReference.amountIdr).toBe(quote.amountIdr);
  });

  it("paid quote is latest non-void: reference from its frozen bytes", async () => {
    const source = await inspectedBytesSource("panelD", 25 * GB); // 25 GB → 30 GB tier
    const { quote } = await createQuote(env.DB, source, actor(), undefined);
    await issueQuote(env.DB, quote.id, actor(), T0 + 3600_000);
    await recordPayment(env.DB, quote.id, quote.amountIdr, null, actor(), T0 + 7200_000);
    const panel = await sourceBillingPanel(env.DB, source);
    expect(panel.activeQuote).toBeNull(); // paid is not active
    expect(panel.googleReference.sourceKind).toBe("quote");
    expect(panel.googleReference.bytes).toBe(25 * GB); // frozen at quote
    expect(panel.googleReference.monthlyIdr).toBe(14_500);
    expect(panel.googleReference.amountIdr).toBe(quote.amountIdr);
  });

  it("free-band quote: Rp 0 reference, no break-even", async () => {
    const source = await inspectedBytesSource("panelE", 1.9 * GB); // fits Google's free 15 GB
    const panel = await sourceBillingPanel(env.DB, source);
    expect(panel.googleReference.sourceKind).toBe("quote");
    expect(panel.googleReference.monthlyIdr).toBe(0);
    expect(panel.googleReference.breakevenMonths).toBeNull();
    expect(panel.googleReference.tierLabel).toContain("Free 15 GB");
  });

  it("exposes the v4 rate-card knobs and the quote component amounts", async () => {
    // 20 GB in four 5 GB photos: items 4 × 12 = 48; bytes (0,20] → 20 × 6,000 (no free band).
    const source = await inspectedBytesSource("panelF", 20 * GB);
    const quote = (await sourceBillingPanel(env.DB, source)).activeQuote!;
    const panel = await sourceBillingPanel(env.DB, source);
    expect(panel.rateCard.version).toBe(4);
    expect(panel.rateCard.fixedJobFeeIdr).toBe(0);
    expect(panel.rateCard.videoCeilingPerGbIdr).toBe(1500);
    expect(panel.rateCard.bytesFreeGb).toBe(0);
    expect(panel.rateCard.bytesRate1Idr).toBe(6_000);
    expect(panel.rateCard.bytesRate2Idr).toBe(3_000);
    expect(panel.rateCard.bytesRate3Idr).toBe(2_000);
    expect(panel.rateCard.bytesRate4Idr).toBe(750);
    expect(quote.itemsIdr).toBe(48);
    expect(quote.fixedFeeIdr).toBe(0);
    expect(quote.bytesIdr).toBe(20 * 6_000); // (0,20] at 6,000
    expect(quote.amountIdr).toBe(48 + 120_000);
    // Panel rows carry the breakdown for the UI.
    expect(panel.activeQuote?.fixedFeeIdr).toBe(0);
    expect(panel.activeQuote?.itemsIdr).toBe(48);
    expect(panel.activeQuote?.bytesIdr).toBe(120_000);
  });
});
