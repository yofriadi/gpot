import { beforeEach, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { advanceInspection, LEASE_TTL_MS, MAX_SUBREQUESTS, PAUSE_KEY, pickCronCandidate } from "../src/billing/inspection";
import { autoIssueQuote, createQuote, createRateCardVersion, recordPayment, resolveLedgerEntry } from "../src/billing/quotes";
import { DriveApiError } from "../src/billing/drive";
import { OAuthTokenRejected } from "../src/billing/oauth";
import { stamp } from "../src/billing/time";
import { FakeDrive, T0, DAY, iso, photo, video, videoPending, folder, createCustomer, createSource, makeDeps, adminActor, firstRow, allRows } from "./billing-helpers";

const HOUR = DAY / 24;
const modified = iso(T0 - DAY);
let drive: FakeDrive;
let actor: Awaited<ReturnType<typeof adminActor>>;
const sourceRow = (id: number) => firstRow<{
  inspection_state: string; failed_reason: string | null; lease_owner: string | null;
  lease_expires_at: string | null; last_completed_inspection_at: string | null;
  pass_started_at: string | null; folder_queue: string | null; next_page_token: string | null; folders_walked: number;
}>("SELECT * FROM links WHERE id=?", id);
const quotes = (id: number) => allRows<{ id: number; status: string; amount_idr: number; video_count: number }>(
  "SELECT * FROM quotes WHERE source_link_id=? ORDER BY id", id,
);

beforeEach(async () => {
  drive = new FakeDrive();
  actor = await adminActor();
  await env.SESSIONS.delete(PAUSE_KEY);
  await env.DB.prepare("UPDATE links SET status='cancelled' WHERE type='source'").run();
});

async function source(files = [photo("p", "p.jpg", 100, 100, modified)], inspect = true) {
  const root = crypto.randomUUID();
  const id = await createSource(await createCustomer(), root);
  drive.setRoot(root, files);
  if (inspect) expect((await advanceInspection(await makeDeps(drive, T0), id, "inspect")).outcome).toBe("completed");
  return { id, root };
}

it.each(["stale", "paid-unsettled"])("finishes a %s replacement once all pending and review entries are cleared, without Drive", async (kind) => {
  const { id, root } = await source([photo("p", "p.jpg", 100, 100, modified)]);
  const latest = (await quotes(id))[0];
  if (kind === "paid-unsettled") await recordPayment(env.DB, latest.id, latest.amount_idr, null, actor, T0);
  // Growth with a pending video invalidates the old quote and holds until resolved.
  drive.folders.get(root)!.push(videoPending("a", "a.mp4", iso(T0 + HOUR)));
  await advanceInspection(await makeDeps(drive, T0 + 2 * HOUR), id, "inspect");
  expect(await pickCronCandidate(env.DB, T0 + 3 * HOUR)).toEqual({ id, reason: "held" });
  drive.folders.get(root)![1] = video("a", "a.mp4", 720, 480, 60_000, iso(T0 + HOUR));
  await advanceInspection(await makeDeps(drive, T0 + 3 * HOUR), id, "poll");
  // Inside 24h cooldown from T0 → waits until exact cooldown boundary, then reissues with zero Drive calls.
  expect(await pickCronCandidate(env.DB, T0 + DAY - 1000)).toBeNull();
  expect(await pickCronCandidate(env.DB, T0 + DAY)).toEqual({ id, reason: "needs_new_price" });
  const calls = [drive.listCalls, drive.getCalls];
  const result = await advanceInspection(await makeDeps(drive, T0 + DAY), id, "reissue");
  expect(result.outcome).toBe("completed");
  expect([drive.listCalls, drive.getCalls]).toEqual(calls);
  expect((await quotes(id)).at(-1)).toMatchObject({ status: "issued", video_count: 1 });
  expect((await quotes(id)).find((q) => q.id === latest.id)).toMatchObject({
    status: kind === "stale" ? "void" : "paid", amount_idr: latest.amount_idr,
  });
  expect(await pickCronCandidate(env.DB, T0 + DAY + HOUR)).toBeNull();
});

it("graduates an unresolved video past hold expiry to needs_review without issuing a partial quote", async () => {
  const { id } = await source([photo("p", "p.jpg", 100, 100, modified), videoPending("v", "v.mp4", modified)]);
  expect(await quotes(id)).toEqual([]);
  expect(await pickCronCandidate(env.DB, T0 + 8 * DAY)).toEqual({ id, reason: "held" });
  await advanceInspection(await makeDeps(drive, T0 + 8 * DAY), id, "poll");
  expect(await quotes(id)).toEqual([]);
  expect(await firstRow("SELECT pending_metadata, needs_review FROM ledger_entries WHERE source_link_id=? AND drive_file_id='v'", id))
    .toEqual({ pending_metadata: 0, needs_review: 1 });
  expect(await pickCronCandidate(env.DB, T0 + 9 * DAY)).toBeNull();
});

it.each(["error", "non-folder", "oauth", "folder"])("a late same-URL resolution %s cannot overwrite a completed lease winner", async (response) => {
  const { id, root } = await source([], false);
  await env.DB.prepare("UPDATE links SET url=? WHERE id=?").bind(`https://drive.google.com/open?id=${root}`, id).run();
  const winnerDrive = new FakeDrive();
  winnerDrive.setRoot(root, [videoPending("v", "v.mp4", modified)]);
  let winner: Awaited<ReturnType<typeof sourceRow>>;
  drive.getMimeType = async () => {
    const result = await advanceInspection(await makeDeps(winnerDrive, T0 + LEASE_TTL_MS + 1000), id, "cron");
    expect(result.outcome).toBe("completed");
    winner = await sourceRow(id);
    if (response === "oauth") throw new OAuthTokenRejected("obsolete rejection");
    if (response === "error") throw new Error("obsolete failure");
    return response === "folder" ? "application/vnd.google-apps.folder" : "image/jpeg";
  };
  const result = await advanceInspection(await makeDeps(drive, T0), id, "cron");
  expect(result.outcome).toBe("busy");
  expect(await sourceRow(id)).toEqual(winner!);
  expect(await env.SESSIONS.get(PAUSE_KEY)).toBeNull();
  expect(await allRows("SELECT id FROM audit_log WHERE action IN ('inspection.fail','inspection.paused') AND entity_id=?", String(id))).toEqual([]);
  expect(await pickCronCandidate(env.DB, T0 + HOUR)).toEqual({ id, reason: "held" });
});

it.each(["oauth", "token"])("an %s-failed metadata poll resumes after pause-clear without another tree or hold", async (kind) => {
  const { id, root } = await source([photo("p", "p.jpg", 100, 100, modified), videoPending("v", "v.mp4", modified)]);
  const before = (await sourceRow(id))!;
  const listCalls = drive.listCalls;
  const get = drive.getFileMeta.bind(drive);
  drive.getFileMeta = async () => { throw kind === "oauth" ? new OAuthTokenRejected("invalid_grant") : new DriveApiError("token", 401, "expired"); };
  const result = await advanceInspection(await makeDeps(drive, T0 + 23 * HOUR), id, "poll");
  expect(result.outcome).toBe("paused");
  expect(await sourceRow(id)).toMatchObject({ inspection_state: "idle", lease_owner: null });
  expect(await env.SESSIONS.get(PAUSE_KEY)).not.toBeNull();
  await env.SESSIONS.delete(PAUSE_KEY);
  drive.getFileMeta = get;
  drive.folders.get(root)![1] = video("v", "v.mp4", 720, 480, 60_000, modified);
  expect(await pickCronCandidate(env.DB, T0 + 25 * HOUR)).toEqual({ id, reason: "held" });
  await advanceInspection(await makeDeps(drive, T0 + 25 * HOUR), id, "poll");
  const after = (await sourceRow(id))!;
  for (const key of ["last_completed_inspection_at", "pass_started_at", "next_page_token", "folder_queue", "folders_walked"] as const) expect(after[key]).toEqual(before[key]);
  expect(drive.listCalls).toBe(listCalls);
  expect((await quotes(id))[0]).toMatchObject({ status: "issued", video_count: 1 });
});

it("Retry of a legacy failed metadata-only invocation does not invent a tree pass", async () => {
  const { id, root } = await source([photo("p", "p.jpg", 100, 100, modified), videoPending("v", "v.mp4", modified)]);
  await env.DB.prepare("UPDATE links SET inspection_state='failed',failed_reason='old OAuth poll failure' WHERE id=?").bind(id).run();
  await env.DB.prepare(`INSERT INTO audit_log (actor_user_id,action,entity_type,entity_id,detail)
    VALUES (?,'inspection.fail','inspection',?,'{"metadataOnly":true}')`).bind(actor.id, String(id)).run();
  const listCalls = drive.listCalls;
  drive.folders.get(root)![1] = video("v", "v.mp4", 720, 480, 60_000, modified);
  expect((await advanceInspection(await makeDeps(drive, T0 + 25 * HOUR), id, "retry")).outcome).toBe("completed");
  expect(drive.listCalls).toBe(listCalls);
  expect((await sourceRow(id))!.last_completed_inspection_at).toBe(stamp(T0));
  expect((await quotes(id))[0]).toMatchObject({ status: "issued", video_count: 1 });
});

it("review-to-pending classification clears review and keeps the row non-billable", async () => {
  const { id, root } = await source([{ id: "v", name: "v.mp4", mimeType: "video/mp4", size: "1000" }]);
  drive.folders.set(root, [videoPending("v", "v.mp4", iso(T0 + HOUR))]);
  await advanceInspection(await makeDeps(drive, T0 + 2 * HOUR), id, "inspect");
  expect(await firstRow("SELECT pending_metadata,needs_review,excluded,metered_at FROM ledger_entries WHERE source_link_id=?", id))
    .toEqual({ pending_metadata: 1, needs_review: 0, excluded: 0, metered_at: stamp(T0) });
});

it("excluding an existing conflicting review row clears pending and cannot be polled or block recovery", async () => {
  const { id } = await source([photo("p", "p.jpg", 100, 100, modified), { id: "v", name: "v.mp4", mimeType: "video/mp4", size: "1000" }]);
  const entry = await firstRow<{ id: number }>("SELECT id FROM ledger_entries WHERE source_link_id=? AND drive_file_id='v'", id);
  await env.DB.prepare("UPDATE ledger_entries SET pending_metadata=1 WHERE id=?").bind(entry!.id).run();
  await resolveLedgerEntry(env.DB, entry!.id, "exclude", {}, actor, T0 + HOUR);
  expect(await firstRow("SELECT pending_metadata,needs_review,excluded FROM ledger_entries WHERE id=?", entry!.id))
    .toEqual({ pending_metadata: 0, needs_review: 0, excluded: 1 });
  const gets = drive.getCalls;
  await advanceInspection(await makeDeps(drive, T0 + DAY), id, "poll");
  expect(drive.getCalls).toBe(gets);
  await expect(createQuote(env.DB, id, actor, undefined)).resolves.toHaveProperty("quote.status", "draft");
});

it.each(["automatic", "recovery"])("%s replacement audits the quote actually voided, not a pre-commit snapshot", async (kind) => {
  const { id } = await source();
  const a = (await createQuote(env.DB, id, actor, undefined)).quote;
  let bId = 0;
  let calls = 0;
  const db = new Proxy(env.DB, {
    get(target, key) {
      if (key === "batch") return async (statements: D1PreparedStatement[]) => {
        const result = await target.batch(statements);
        if (++calls === 1) bId = (await createQuote(env.DB, id, actor, undefined)).quote.id;
        return result;
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  if (kind === "automatic") await autoIssueQuote(db, id, { nowMs: T0 + 2 * DAY, actor, trigger: "auto" });
  else await createQuote(db, id, actor, undefined);
  expect(bId).toBeGreaterThan(a.id);
  const audit = await allRows<{ action: string; detail: string }>(
    "SELECT action,detail FROM audit_log WHERE action IN ('quote.void','quote.issue','quote.create') AND json_extract(detail,'$.sourceId')=? ORDER BY id DESC LIMIT 2", id,
  );
  expect(audit).toHaveLength(2);
  for (const event of audit) expect(JSON.parse(event.detail).voidedIds).toEqual([bId]);
  expect((await quotes(id)).find((q) => q.id === bId)!.status).toBe("void");
});

it("a pricing overflow records a failure and completed-tree checkpoint instead of consuming cron forever", async () => {
  const { id } = await source([
    photo("a", "a.jpg", 100, 100, modified, Number.MAX_SAFE_INTEGER),
    photo("b", "b.jpg", 100, 100, modified, 1),
  ], false);
  const result = await advanceInspection({ ...await makeDeps(drive, T0), initialSubrequests: 2 }, id, "inspect");
  expect(result.outcome).toBe("failed");
  expect(result.message).toMatch(/pricing.*billable bytes.*Retry/i);
  expect(result.subrequests).toBeLessThanOrEqual(MAX_SUBREQUESTS);
  expect(await sourceRow(id)).toMatchObject({
    inspection_state: "failed", lease_owner: null, lease_expires_at: null,
    last_completed_inspection_at: null, pass_started_at: stamp(T0), folder_queue: "[]", next_page_token: null, folders_walked: 1,
  });
  expect(await quotes(id)).toEqual([]);
  expect(await pickCronCandidate(env.DB, T0 + DAY)).toBeNull();
  // Operator correction of already-stored invalid data; Retry must not redo Drive pages.
  await env.DB.prepare("UPDATE ledger_entries SET bytes=1000 WHERE source_link_id=?").bind(id).run();
  const calls = drive.listCalls;
  expect((await advanceInspection(await makeDeps(drive, T0 + DAY), id, "retry")).outcome).toBe("completed");
  expect(drive.listCalls).toBe(calls);
  expect((await sourceRow(id))!.last_completed_inspection_at).toBe(stamp(T0));
});

it.each(["poll", "reissue"] as const)("a %s pricing error releases the lease and Retry retains the original cursor", async (mode) => {
  const { id } = await source();
  await env.DB.prepare("UPDATE ledger_entries SET bytes=? WHERE source_link_id=?").bind(Number.MAX_SAFE_INTEGER, id).run();
  await env.DB.prepare(`INSERT INTO ledger_entries (source_link_id,drive_file_id,file_name,mime,bytes,width,height,drive_modified_time,metered_at)
    VALUES (?, 'extra', 'extra.jpg', 'image/jpeg', 1, 100, 100, ?, ?)`)
    .bind(id, modified, stamp(T0)).run();
  const result = await advanceInspection(await makeDeps(drive, T0 + 2 * DAY), id, mode);
  expect(result.outcome).toBe("failed");
  expect(await sourceRow(id)).toMatchObject({ inspection_state: "failed", lease_owner: null, last_completed_inspection_at: stamp(T0), pass_started_at: null, folder_queue: null });
  expect(await pickCronCandidate(env.DB, T0 + 3 * DAY)).toBeNull();
  await env.DB.prepare("UPDATE ledger_entries SET bytes=1000 WHERE source_link_id=?").bind(id).run();
  const calls = drive.listCalls;
  expect((await advanceInspection(await makeDeps(drive, T0 + 3 * DAY), id, "retry")).outcome).toBe("completed");
  expect(drive.listCalls).toBe(calls);
  expect((await sourceRow(id))!.last_completed_inspection_at).toBe(stamp(T0));
});

it("rejects an unrepresentable Review backfill before changing flags, metering, or quote coverage", async () => {
  const { id } = await source([photo("p", "p.jpg", 100, 100, modified), { id: "v", name: "v.mp4", mimeType: "video/mp4", size: "1000" }]);
  await createRateCardVersion(env.DB, {
    photo_bucket_1_idr: 12, photo_bucket_2_idr: 25, photo_bucket_3_idr: 50,
    video_per_minute_idr: 1e9, fixed_job_fee_idr: 0, video_ceiling_per_gb_idr: 1500,
    bytes_free_gb: 0, bytes_rate_1_idr: 6000, bytes_rate_2_idr: 3000, bytes_rate_3_idr: 2000, bytes_rate_4_idr: 750,
  }, actor);
  const entry = (await firstRow<{ id: number }>("SELECT * FROM ledger_entries WHERE source_link_id=? AND drive_file_id='v'", id))!;
  const beforeQuotes = await quotes(id);
  await expect(resolveLedgerEntry(env.DB, entry.id, "backfill", { width: 1080, height: 1920, duration_ms: Number.MAX_SAFE_INTEGER }, actor, T0 + HOUR))
    .rejects.toMatchObject({ status: 400, message: expect.stringMatching(/backfill.*video duration charge/i) });
  expect(await firstRow("SELECT * FROM ledger_entries WHERE id=?", entry.id)).toEqual(entry);
  expect(await quotes(id)).toEqual(beforeQuotes);
  expect(await allRows("SELECT id FROM audit_log WHERE action='review.resolve' AND entity_id=?", String(entry.id))).toEqual([]);
});

it("a later-page failure persists the current token, discovered folders, and completed-folder count", async () => {
  const { id, root } = await source([folder("child", "child", modified)], false);
  drive.addFolder("child", [photo("a", "a.jpg", 100, 100, modified), photo("b", "b.jpg", 100, 100, modified)]);
  drive.pageSize = 1;
  const list = drive.listFiles.bind(drive);
  const requests: { folder: string; token: string | null | undefined }[] = [];
  drive.listFiles = async (folderId, opts) => {
    requests.push({ folder: folderId, token: opts.pageToken });
    if (requests.length === 3) throw new DriveApiError("transient", 503, "second child page failed");
    return list(folderId, opts);
  };
  const failure = await advanceInspection(await makeDeps(drive, T0), id, "inspect");
  // Transient Drive errors checkpoint claimably instead of failing the
  // source: the run stays `running` with no lease, so cron tier 1 or
  // Continue retries the same page without a human.
  expect(failure.outcome).toBe("checkpointed");
  expect(failure.pages).toBe(2);
  expect(await sourceRow(id)).toMatchObject({ inspection_state: "running", next_page_token: "1", folder_queue: '["child"]', folders_walked: 1, last_completed_inspection_at: null, pass_started_at: stamp(T0), lease_owner: null });
  expect((await advanceInspection(await makeDeps(drive, T0 + HOUR), id, "continue")).outcome).toBe("completed");
  expect(requests).toEqual([
    { folder: root, token: null }, { folder: "child", token: null },
    { folder: "child", token: "1" }, { folder: "child", token: "1" },
  ]);
  expect((await sourceRow(id))!.last_completed_inspection_at).toBe(stamp(T0));
});

it("the pre-claim audit fence detects a same-second empty reinspection with identical checkpoint state", async () => {
  const { id, root } = await source([]);
  await env.DB.prepare("UPDATE links SET url=? WHERE id=?").bind(`https://drive.google.com/open?id=${root}`, id).run();
  const winnerDrive = new FakeDrive();
  winnerDrive.setRoot(root, []);
  let winner: Awaited<ReturnType<typeof sourceRow>>;
  drive.getMimeType = async () => {
    expect((await advanceInspection(await makeDeps(winnerDrive, T0), id, "inspect")).outcome).toBe("completed");
    winner = await sourceRow(id);
    throw new Error("late same-second failure");
  };
  expect((await advanceInspection(await makeDeps(drive, T0), id, "inspect")).outcome).toBe("busy");
  expect(await sourceRow(id)).toEqual(winner!);
});

it.each(["card", "ledger"])("Review backfill validation is fenced against a concurrent %s change", async (race) => {
  const { id } = await source([{ id: "v", name: "v.mp4", mimeType: "video/mp4", size: "1000" }]);
  const entry = (await firstRow<{ id: number }>("SELECT * FROM ledger_entries WHERE source_link_id=?", id))!;
  let calls = 0;
  const db = new Proxy(env.DB, {
    get(target, key) {
      if (key === "batch") return async (statements: D1PreparedStatement[]) => {
        const result = await target.batch(statements);
        if (++calls === 1) {
          if (race === "card") await createRateCardVersion(env.DB, {
            photo_bucket_1_idr: 12, photo_bucket_2_idr: 25, photo_bucket_3_idr: 50, video_per_minute_idr: 20,
            fixed_job_fee_idr: 0, video_ceiling_per_gb_idr: 1500, bytes_free_gb: 0,
            bytes_rate_1_idr: 6000, bytes_rate_2_idr: 3000, bytes_rate_3_idr: 2000, bytes_rate_4_idr: 750,
          }, actor);
          else await env.DB.prepare(`INSERT INTO ledger_entries (source_link_id,drive_file_id,file_name,mime,bytes,width,height,drive_modified_time,metered_at)
            VALUES (?, 'race-photo', 'p.jpg', 'image/jpeg', 1000, 100, 100, ?, ?)`)
            .bind(id, modified, stamp(T0)).run();
        }
        return result;
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  await expect(resolveLedgerEntry(db, entry.id, "backfill", { width: 720, height: 480, duration_ms: 60_000 }, actor, T0 + HOUR))
    .rejects.toMatchObject({ status: 409 });
  expect(await firstRow("SELECT * FROM ledger_entries WHERE id=?", entry.id)).toEqual(entry);
  expect(await allRows("SELECT id FROM audit_log WHERE action='review.resolve' AND entity_id=?", String(entry.id))).toEqual([]);
});
