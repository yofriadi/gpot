/**
 * Drive inspection engine: leased, resumable, chunked state machine over
 * Drive API v3 metadata listings (billing spec: "Leased inspection
 * advancement", "Resumable chunked inspection", "Sharing and authentication
 * failure modes", "Metering ledger with billable-attribute change
 * detection").
 *
 * Design D1 (openspec add-billing-and-metering):
 *  - Lease claim is a SINGLE conditional UPDATE; win = exactly 1 row changed.
 *  - Every checkpoint write carries `WHERE lease_owner = ?` — a run that
 *    lost its lease writes no checkpoint state.
 *  - ≤5 Drive pages (pageSize 100) per invocation; total subrequests ≤50.
 *  - A pass is COMPLETE only when the tree walk finishes; completion sets
 *    the cursor to the pass START time, never the completion time.
 *  - Failures checkpoint and never advance the completed-pass cursor.
 */

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { BatchItem } from "drizzle-orm/batch";
import { ledgerEntries, links } from "../db/schema";
import { DriveApiError, classifyFile, type DriveClient } from "./drive";
import { OAuthTokenRejected } from "./oauth";
import { DriveUrlError, parseDriveFolderUrl } from "./drive-url";

export const MAX_PAGES_PER_INVOCATION = 5;
export const DRIVE_PAGE_SIZE = 100;
export const MAX_SUBREQUESTS = 50;
export const LEASE_TTL_MS = 5 * 60_000;
export const PAUSE_KEY = "inspection:paused";
const PENDING_POLLS_PER_INVOCATION = 3;
// Bound-parameter-safe chunk sizes. This runtime's D1 caps a prepared
// statement at 100 bound params, so every statement stays well under it;
// many statements still share one D1 batch (a single subrequest).
const INSERT_ROWS_PER_STMT = 7; // 13 columns × 7 = 91 params
const IN_CHUNK_IDS = 90; // 90 ids + 1 source param = 91 params
const STMTS_PER_BATCH = 50; // statements grouped per D1 batch (1 subrequest)
const UPDATE_BATCH_STATEMENTS = 40; // update+audit statements per batch
// Subrequests held back from page fetching so the invocation can always
// finish the pass (completion batch) within the 50 cap.
const RESERVE_FINISH = 5;
// Worst-case reconcile of ONE page's ≤100 staged files: 1–2 chunked dedupe
// reads + up to 4 ledger batches (chunked inserts/updates) + 1 buffer. The
// per-iteration guard reserves this PLUS the finish budget, so the 50-cap
// is enforced per page rather than assumed by arithmetic luck.
const RESERVE_PER_PAGE_RECONCILE = 7;

/** "YYYY-MM-DD HH:MM:SS" UTC — the same shape as SQLite datetime('now'),
 * so lexicographic comparison is chronological across all stored stamps. */
export function stamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

export interface InspectionDeps {
  d1: D1Database;
  kv: KVNamespace;
  drive: DriveClient;
  /** Audit actor (the admin user). */
  actorId: number;
  /** Admin email named in permission-failure messages. */
  actorEmail: string;
  /** Injectable clock (tests). */
  nowMs?: number;
}

export type AdvanceMode = "inspect" | "continue" | "retry" | "cron";

export interface AdvanceResult {
  outcome:
    | "completed" // pass finished: cursor advanced to pass start, lease released
    | "checkpointed" // made progress, exited at the invocation budget
    | "failed" // marked failed (permission/token/quota/5xx); checkpoint retained
    | "paused" // global KV pause flag is set
    | "busy" // another run holds an unexpired lease, or the claim was lost
    | "rejected"; // wrong mode/state, non-Drive URL, not a folder, …
  message: string;
  pages: number;
  inserted: number;
  updated: number;
  /** Total external calls made (Drive + D1 + KV). Tests assert ≤50. */
  subrequests: number;
}

interface LinkState {
  id: number;
  type: string;
  url: string;
  status: string | null;
  billingOk: number;
  inspectionState: "idle" | "running" | "failed";
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  passStartedAt: string | null;
  nextPageToken: string | null;
  folderQueue: string | null;
  foldersWalked: number;
  lastCompletedInspectionAt: string | null;
  failedReason: string | null;
}

type DB = ReturnType<typeof drizzle>;

class Budget {
  used = 0;
  constructor(private readonly max: number = MAX_SUBREQUESTS) {}
  spend(n = 1): void {
    this.used += n;
  }
  /** True when `n` more calls plus the reserved finish budget still fit. */
  canSpend(n = 1, reserve = RESERVE_FINISH): boolean {
    return this.used + n + reserve <= this.max;
  }
}

function batchChanges(results: unknown[], index: number): number {
  const r = results[index] as { meta?: { changes?: number } } | undefined;
  return r?.meta?.changes ?? 0;
}

function esc(value: string): string {
  return value.replace(/'/g, "''");
}

/** One append-only audit INSERT as a drizzle batch item. */
function auditInsert(
  d: DB,
  actorId: number,
  action: string,
  entityType: string,
  entityId: string | number,
  detail: Record<string, unknown>,
  onlyWhenChanged = false,
): BatchItem<"sqlite"> {
  const detailJson = esc(JSON.stringify(detail));
  const entity = esc(String(entityId));
  const body = onlyWhenChanged
    ? `SELECT ${actorId}, '${action}', '${entityType}', '${entity}', '${detailJson}' WHERE changes() > 0`
    : `VALUES (${actorId}, '${action}', '${entityType}', '${entity}', '${detailJson}')`;
  return d.run(
    sql.raw(`INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail) ${body}`),
  ) as unknown as BatchItem<"sqlite">;
}

async function runBatch(d: DB, items: BatchItem<"sqlite">[]): Promise<unknown[]> {
  return [...(await d.batch(items as unknown as Parameters<typeof d.batch>[0]))];
}

export async function advanceInspection(
  deps: InspectionDeps,
  linkId: number,
  mode: AdvanceMode,
): Promise<AdvanceResult> {
  const d = drizzle(deps.d1);
  const nowMs = deps.nowMs ?? Date.now();
  const budget = new Budget();
  let pages = 0;
  let inserted = 0;
  let updated = 0;
  const finish = (outcome: AdvanceResult["outcome"], message: string): AdvanceResult => ({
    outcome,
    message,
    pages,
    inserted,
    updated,
    subrequests: budget.used,
  });

  // ------------------------------------------------------------------ load
  const row = (await d.select().from(links).where(sql`${links.id} = ${linkId}`).get()) as
    | LinkState
    | undefined;
  budget.spend();
  if (!row || row.type !== "source") return finish("rejected", "Source link not found");

  let ref;
  try {
    ref = parseDriveFolderUrl(row.url);
  } catch (err) {
    return finish(
      "rejected",
      err instanceof DriveUrlError
        ? `Inspection unavailable: ${err.message}`
        : "Inspection unavailable: not a Drive folder URL",
    );
  }

  // ------------------------------------------------------------- pause flag
  const paused = await deps.kv.get(PAUSE_KEY);
  budget.spend();
  if (paused !== null) {
    return finish(
      "paused",
      "Inspection is paused (admin OAuth token rejected). Rotate the refresh token, then clear the pause flag.",
    );
  }

  // ------------------------------------------------------------- pre-checks
  const nowIso = stamp(nowMs);
  const leaseExpired = row.leaseExpiresAt !== null && row.leaseExpiresAt < nowIso;
  if (mode === "inspect") {
    if (row.inspectionState === "running")
      return finish(
        "busy",
        leaseExpired
          ? "A previous run stalled — use Continue to resume it."
          : "Inspection already running",
      );
    if (row.inspectionState === "failed")
      return finish("rejected", row.failedReason ?? "Inspection failed — use Retry");
  } else if (mode === "continue") {
    if (row.inspectionState !== "running")
      return finish("rejected", "Nothing to continue — use Inspect to start a pass");
    // A live lease (another invocation is mid-run) blocks; a checkpointed
    // run has NO lease (released at checkpoint) and can be continued at once.
    if (row.leaseOwner !== null && !leaseExpired) return finish("busy", "Inspection already running");
  } else if (mode === "retry") {
    if (row.inspectionState !== "failed")
      return finish("rejected", "Nothing to retry — the run has not failed");
  } else {
    // cron: expired-lease resume or idle source with no completed pass.
    const claimable =
      (row.inspectionState === "running" && leaseExpired) ||
      (row.inspectionState === "idle" && row.lastCompletedInspectionAt === null);
    if (!claimable) return finish("busy", "Not claimable");
  }

  // ------------------------------------------------- new-pass folder id
  const newPass = row.inspectionState !== "running" && row.inspectionState !== "failed";
  let folderId: string | null = null;
  if (newPass) {
    if (ref.kind === "folder") {
      folderId = ref.folderId;
    } else {
      // open?id=<id>: resolve once before claiming (first pass only).
      if (!budget.canSpend(1)) return finish("busy", "Subrequest budget exhausted");
      try {
        const mime = await deps.drive.getMimeType(ref.fileId);
        budget.spend();
        if (mime !== "application/vnd.google-apps.folder") {
          return finish("rejected", "The shared link does not point at a Drive folder");
        }
        folderId = ref.fileId;
      } catch (err) {
        budget.spend();
        return failSource(deps, d, budget, row.id, null, err);
      }
    }
  }

  // ------------------------------------------------------------- lease claim
  const leaseOwner = crypto.randomUUID();
  const leaseExpires = stamp(nowMs + LEASE_TTL_MS);
  const claimSql = newPass
    ? `UPDATE links SET inspection_state='running', lease_owner='${leaseOwner}', lease_expires_at='${leaseExpires}',
         pass_started_at='${nowIso}', folder_queue='${esc(JSON.stringify([folderId]))}',
         next_page_token=NULL, failed_reason=NULL, folders_walked=0, updated_at=datetime('now')
       WHERE id=${row.id} AND type='source' AND inspection_state='idle'`
    : `UPDATE links SET inspection_state='running', lease_owner='${leaseOwner}', lease_expires_at='${leaseExpires}',
         updated_at=datetime('now')
       WHERE id=${row.id} AND type='source' AND (
         (inspection_state='running' AND (lease_expires_at IS NULL OR lease_expires_at < '${nowIso}')) OR inspection_state='failed'
       )`;
  const claimResults = await runBatch(d, [
    d.run(sql.raw(claimSql)) as unknown as BatchItem<"sqlite">,
    auditInsert(d, deps.actorId, "inspection.start", "inspection", row.id, { mode, newPass }, true),
  ]);
  budget.spend();
  if (batchChanges(claimResults, 0) !== 1) {
    return finish("busy", "Another run claimed the lease first");
  }

  // Read back the claimed checkpoint (authoritative even after a reclaim).
  const claimed = (await d
    .select()
    .from(links)
    .where(sql`${links.id} = ${row.id} AND ${links.leaseOwner} = ${leaseOwner}`)
    .get()) as LinkState | undefined;
  budget.spend();
  if (!claimed) return finish("busy", "Lease lost after claim");

  const passStartedAt = claimed.passStartedAt ?? nowIso;
  const cursor = claimed.lastCompletedInspectionAt; // null → full pass
  let queue: string[] = [];
  try {
    queue = claimed.folderQueue ? (JSON.parse(claimed.folderQueue) as string[]) : [];
  } catch {
    queue = [];
  }
  let token = claimed.nextPageToken;
  let foldersWalked = claimed.foldersWalked;

  // ------------------------------------------- pending_metadata re-poll
  // Drive populates video metadata lazily; re-poll a bounded number of
  // pending rows each invocation and update them in place once complete.
  const pendingRows = await d
    .select()
    .from(ledgerEntries)
    .where(sql`${ledgerEntries.sourceLinkId} = ${row.id} AND ${ledgerEntries.pendingMetadata} = 1`)
    .orderBy(ledgerEntries.id)
    .limit(PENDING_POLLS_PER_INVOCATION);
  budget.spend();
  const pendingUpdates: BatchItem<"sqlite">[] = [];
  for (const entry of pendingRows) {
    if (!budget.canSpend(1)) break;
    let meta;
    try {
      meta = await deps.drive.getFileMeta(entry.driveFileId);
      budget.spend();
    } catch {
      budget.spend();
      continue; // transient — try again next invocation
    }
    const cls = classifyFile(meta);
    if (!cls || cls.kind === "folder") continue;
    // A pending entry that now classifies as needs_review (e.g. its mime
    // changed to a Google-native type, or Drive now reports a non-media
    // object) MUST transition — otherwise it stays pending forever and
    // permanently blocks quoting. It never becomes billable this way, so
    // metered_at is never refreshed.
    if (cls.kind === "needs_review") {
      pendingUpdates.push(
        d.run(
          sql.raw(`
            UPDATE ledger_entries SET
              file_name='${esc(cls.name)}', mime='${esc(cls.mime)}',
              bytes=${cls.bytes ?? "NULL"}, width=NULL, height=NULL, duration_ms=NULL,
              drive_modified_time='${esc(cls.modifiedTime)}',
              pending_metadata=0, needs_review=1
            WHERE id=${entry.id}
          `),
        ) as unknown as BatchItem<"sqlite">,
        auditInsert(d, deps.actorId, "ledger.change", "ledger_entry", entry.id, {
          driveFileId: entry.driveFileId,
          pendingToNeedsReview: true,
        }),
      );
      updated += 1;
      continue;
    }
    const nowBillable = cls.kind === "billable";
    const changed =
      cls.modifiedTime !== entry.driveModifiedTime ||
      cls.width !== entry.width ||
      cls.height !== entry.height ||
      cls.durationMs !== entry.durationMs ||
      (cls.bytes ?? null) !== entry.bytes;
    if (nowBillable || changed) {
      pendingUpdates.push(
        d.run(
          sql.raw(`
            UPDATE ledger_entries SET
              file_name='${esc(cls.name)}', mime='${esc(cls.mime)}',
              bytes=${cls.bytes ?? "NULL"}, width=${cls.width ?? "NULL"}, height=${cls.height ?? "NULL"},
              duration_ms=${cls.durationMs ?? "NULL"}, drive_modified_time='${esc(cls.modifiedTime)}',
              pending_metadata=${nowBillable ? 0 : 1},
              metered_at='${nowBillable ? nowIso : entry.meteredAt}'
            WHERE id=${entry.id}
          `),
        ) as unknown as BatchItem<"sqlite">,
      );
      if (nowBillable) {
        pendingUpdates.push(
          auditInsert(d, deps.actorId, "ledger.change", "ledger_entry", entry.id, {
            driveFileId: entry.driveFileId,
            becameBillable: true,
            meteredAtRefreshed: true,
          }),
        );
      }
      updated += 1;
    }
  }
  if (pendingUpdates.length > 0) {
    await runBatch(d, pendingUpdates);
    budget.spend();
  }

  let exitedOnBudget = false;
  while (pages < MAX_PAGES_PER_INVOCATION) {
    if (!token && queue.length === 0) break; // tree walk finished
    // Reserve enough room for this page's reconcile (dedupe read + ledger
    // batches) plus the finish budget — constant per iteration so the
    // 50-cap is enforced, not assumed by arithmetic.
    const reserve = RESERVE_FINISH + RESERVE_PER_PAGE_RECONCILE;
    if (!budget.canSpend(1, reserve)) {
      exitedOnBudget = true;
      break;
    }
    const folder = queue[0];
    let page;
    try {
      page = await deps.drive.listFiles(folder, { pageToken: token, incrementalCursor: cursor });
      budget.spend();
    } catch (err) {
      budget.spend();
      return failSource(deps, d, budget, row.id, leaseOwner, err);
    }
    pages += 1;
    const pageStaged: { id: string; cls: NonNullable<ReturnType<typeof classifyFile>> }[] = [];
    for (const file of page.files) {
      const cls = classifyFile(file);
      if (!cls) continue;
      if (cls.kind === "folder") {
        if (!queue.includes(cls.folderId)) queue.push(cls.folderId);
        continue;
      }
      pageStaged.push({ id: file.id, cls });
    }
    token = page.nextPageToken ?? null;
    if (!token) {
      queue.shift();
      foldersWalked += 1;
    }
    // Reconcile THIS page before fetching the next (subrequest-budget
    // friendly: ≤100 files → 1–2 dedupe reads + ≤4 ledger batches).
    if (pageStaged.length > 0) {
      const rec = await reconcileLedger(deps, d, budget, row.id, pageStaged, nowIso);
      inserted += rec.inserted;
      updated += rec.updated;
    }
  }


  // -------------------------------------------------------- finish the run
  if (!token && queue.length === 0) {
    // Pass COMPLETE: cursor = pass START time; release the lease; apply the
    // completion-time billing effects (stale active quote on growth, clear
    // billing_ok on coverage violation) — each a single conditional UPDATE,
    // audited only when it actually changed a row.
    const finishBatch: BatchItem<"sqlite">[] = [
      d.run(
        sql.raw(`
          UPDATE quotes SET status='stale'
          WHERE source_link_id=${row.id} AND status IN ('draft','issued') AND EXISTS (
            SELECT 1 FROM ledger_entries le
            WHERE le.source_link_id = ${row.id}
              AND le.pending_metadata = 0 AND le.needs_review = 0 AND le.excluded = 0
              AND le.metered_at > COALESCE(quotes.issued_at, quotes.created_at)
          )
        `),
      ) as unknown as BatchItem<"sqlite">,
      auditInsert(d, deps.actorId, "quote.stale", "quote", row.id, { reason: "ledger growth" }, true),
      d.run(
        sql.raw(`
          UPDATE links SET billing_ok=0, billing_unsettled=1, updated_at=datetime('now')
          WHERE id=${row.id} AND billing_ok=1 AND EXISTS (
            SELECT 1 FROM ledger_entries le
            WHERE le.source_link_id = ${row.id}
              AND le.pending_metadata = 0 AND le.needs_review = 0 AND le.excluded = 0
              AND le.metered_at > (
                SELECT COALESCE(MAX(p.recorded_at), '') FROM payments p
                JOIN quotes q ON q.id = p.quote_id
                WHERE q.source_link_id = ${row.id} AND q.status = 'paid'
              )
          )
        `),
      ) as unknown as BatchItem<"sqlite">,
      auditInsert(d, deps.actorId, "gate.clear", "link", row.id, { reason: "coverage violation" }, true),
      d.run(
        sql.raw(`
          UPDATE links SET inspection_state='idle', lease_owner=NULL, lease_expires_at=NULL,
            pass_started_at=NULL, next_page_token=NULL, folder_queue=NULL,
            folders_walked=${foldersWalked},
            last_completed_inspection_at='${esc(passStartedAt)}', updated_at=datetime('now')
          WHERE id=${row.id} AND lease_owner='${leaseOwner}'
        `),
      ) as unknown as BatchItem<"sqlite">,
      auditInsert(d, deps.actorId, "inspection.complete", "inspection", row.id, {
        pages,
        inserted,
        updated,
        passStartedAt,
        cursorSetTo: passStartedAt,
      }, true),
    ];
    const finishResults = await runBatch(d, finishBatch);
    budget.spend();
    if (batchChanges(finishResults, 4) !== 1) {
      return finish("busy", "Lease expired mid-run; pass completed concurrently");
    }
    return finish("completed", "Inspection pass complete");
  }

  // Checkpoint and exit. The lease is RELEASED here (design D1: "expired
  // leases are reclaimable" — but nothing is running anymore, so holding it
  // would block admin Continue for the full 5-minute TTL and throttle large
  // trees to one chunk per cron tick). The checkpoint write stays lease-
  // scoped so a run that lost its lease writes no checkpoint state.
  const checkpoint = await runBatch(d, [
    d.run(
      sql.raw(`
        UPDATE links SET next_page_token=${token === null ? "NULL" : "'" + esc(token) + "'"},
          folder_queue='${esc(JSON.stringify(queue))}', folders_walked=${foldersWalked},
          lease_owner=NULL, lease_expires_at=NULL, updated_at=datetime('now')
        WHERE id=${row.id} AND lease_owner='${leaseOwner}'
      `),
    ) as unknown as BatchItem<"sqlite">,
  ]);
  budget.spend();
  if (batchChanges(checkpoint, 0) !== 1) {
    return finish("busy", "Lease expired mid-run; progress was already ledgered");
  }
  return finish(
    "checkpointed",
    exitedOnBudget
      ? "Subrequest budget reached — continue to resume"
      : "Invocation page budget reached — continue to resume",
  );
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** Failure taxonomy → source state + pause flag + audit. Checkpoint retained. */
async function failSource(
  deps: InspectionDeps,
  d: DB,
  budget: Budget,
  linkId: number,
  leaseOwner: string | null,
  err: unknown,
): Promise<AdvanceResult> {
  let reason: string;
  let pauseAll = false;
  if (err instanceof OAuthTokenRejected) {
    reason = `Admin OAuth token rejected: ${err.detail}`;
    pauseAll = true;
  } else if (err instanceof DriveApiError) {
    if (err.kind === "token") {
      reason = "Admin OAuth token rejected by the Drive API";
      pauseAll = true;
    } else if (err.kind === "permission") {
      reason = `The Drive folder is not shared with the service account. Ask the customer to share it (viewer) with ${deps.actorEmail}.`;
    } else {
      reason = `Drive API error (retryable): ${err.message}`;
    }
  } else {
    reason = `Inspection error: ${err instanceof Error ? err.message : String(err)}`;
  }

  const batch: BatchItem<"sqlite">[] = [];
  if (pauseAll) {
    await deps.kv.put(PAUSE_KEY, reason);
    budget.spend();
    batch.push(auditInsert(d, deps.actorId, "inspection.paused", "inspection", linkId, { reason }));
  }
  // Release the lease but KEEP the checkpoint (queue/token/pass_started_at):
  // Retry re-claims and continues the same pass. The cursor never advances.
  batch.push(
    d.run(
      sql.raw(`
        UPDATE links SET inspection_state='failed', lease_owner=NULL, lease_expires_at=NULL,
          failed_reason='${esc(reason.slice(0, 500))}', updated_at=datetime('now')
        WHERE id=${linkId}${leaseOwner ? ` AND lease_owner='${esc(leaseOwner)}'` : " AND lease_owner IS NULL"}
      `),
    ) as unknown as BatchItem<"sqlite">,
    auditInsert(d, deps.actorId, "inspection.fail", "inspection", linkId, { reason }),
  );
  await runBatch(d, batch);
  budget.spend();
  return {
    outcome: "failed",
    message: reason,
    pages: 0,
    inserted: 0,
    updated: 0,
    subrequests: budget.used,
  };
}

/**
 * Dedupes staged listings against the ledger and applies the insert-only
 * rule with its named update exceptions + the metered_at refresh rule.
 */
async function reconcileLedger(
  deps: InspectionDeps,
  d: DB,
  budget: Budget,
  sourceId: number,
  staged: { id: string; cls: NonNullable<ReturnType<typeof classifyFile>> }[],
  nowIso: string,
): Promise<{ inserted: number; updated: number }> {
  if (staged.length === 0) return { inserted: 0, updated: 0 };

  // Deduplicate staged items by id in case pagination returned duplicates.
  const uniqueStagedMap = new Map<string, { id: string; cls: NonNullable<ReturnType<typeof classifyFile>> }>();
  for (const item of staged) {
    uniqueStagedMap.set(item.id, item);
  }
  const uniqueStaged = Array.from(uniqueStagedMap.values());

  // Dedupe reads, chunked IN-lists.
  const existing = new Map<string, typeof ledgerEntries.$inferSelect>();
  for (let i = 0; i < uniqueStaged.length; i += IN_CHUNK_IDS) {
    const ids = uniqueStaged.slice(i, i + IN_CHUNK_IDS).map((s) => s.id);
    const rows = await d
      .select()
      .from(ledgerEntries)
      .where(
        sql`${ledgerEntries.sourceLinkId} = ${sourceId} AND ${ledgerEntries.driveFileId} IN (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      );
    budget.spend();
    for (const row of rows) existing.set(row.driveFileId, row);
  }

  const inserts: (typeof ledgerEntries.$inferInsert)[] = [];
  const updates: BatchItem<"sqlite">[] = [];
  let inserted = 0;
  let updated = 0;

  for (const { id, cls } of uniqueStaged) {
    if (cls.kind === "folder") continue;
    const prev = existing.get(id);

    if (!prev) {
      inserts.push({
        sourceLinkId: sourceId,
        driveFileId: id,
        fileName: cls.name,
        mime: cls.mime,
        bytes: cls.bytes ?? null,
        width: cls.kind === "needs_review" ? null : cls.width,
        height: cls.kind === "needs_review" ? null : cls.height,
        durationMs: cls.kind === "billable" ? cls.durationMs : null,
        driveModifiedTime: cls.modifiedTime,
        pendingMetadata: cls.kind === "pending_metadata" ? 1 : 0,
        needsReview: cls.kind === "needs_review" ? 1 : 0,
        excluded: 0,
        meteredAt: nowIso,
      });
      inserted += 1;
      continue;
    }

    // Excluded rows are never billed and never rewritten by inspection.
    if (prev.excluded === 1) continue;

    if (cls.kind === "pending_metadata" && prev.pendingMetadata !== 1 && prev.needsReview !== 1) {
      // A previously complete file listed without metadata now (defensive);
      // flag it but never refresh metered_at (it did not become billable).
      if (cls.modifiedTime === prev.driveModifiedTime) continue;
      updates.push(
        d.run(
          sql.raw(`
            UPDATE ledger_entries SET drive_modified_time='${esc(cls.modifiedTime)}', pending_metadata=1
            WHERE id=${prev.id}
          `),
        ) as unknown as BatchItem<"sqlite">,
      );
      updated += 1;
      continue;
    }

    const becameBillable =
      cls.kind === "billable" && (prev.pendingMetadata === 1 || prev.needsReview === 1);
    const modifiedTimeChanged = cls.modifiedTime !== prev.driveModifiedTime;

    // Unchanged rows MUST NOT be rewritten.
    if (!modifiedTimeChanged && !becameBillable) {
      // pending_metadata rows with unchanged modifiedTime: re-poll handles them.
      continue;
    }

    if (cls.kind === "billable") {
      const billableChanged =
        (cls.bytes ?? null) !== prev.bytes ||
        cls.width !== prev.width ||
        cls.height !== prev.height ||
        cls.durationMs !== prev.durationMs ||
        cls.mime !== prev.mime;
      const refreshMetered = becameBillable || billableChanged;
      updates.push(
        d.run(
          sql.raw(`
            UPDATE ledger_entries SET
              file_name='${esc(cls.name)}', mime='${esc(cls.mime)}',
              bytes=${cls.bytes ?? "NULL"}, width=${cls.width}, height=${cls.height},
              duration_ms=${cls.durationMs ?? "NULL"}, drive_modified_time='${esc(cls.modifiedTime)}',
              pending_metadata=0, needs_review=0,
              metered_at='${refreshMetered ? nowIso : prev.meteredAt}'
            WHERE id=${prev.id}
          `),
        ) as unknown as BatchItem<"sqlite">,
        auditInsert(d, deps.actorId, "ledger.change", "ledger_entry", prev.id, {
          driveFileId: id,
          becameBillable,
          billableChanged,
          meteredAtRefreshed: refreshMetered,
        }),
      );
      updated += 1;
      continue;
    }

    if (cls.kind === "pending_metadata") {
      // Changed but incomplete metadata: store what we have; no metered_at
      // refresh (the entry is not billable).
      updates.push(
        d.run(
          sql.raw(`
            UPDATE ledger_entries SET
              file_name='${esc(cls.name)}', mime='${esc(cls.mime)}',
              bytes=${cls.bytes ?? "NULL"}, width=${cls.width ?? "NULL"}, height=${cls.height ?? "NULL"},
              duration_ms=${cls.durationMs ?? "NULL"}, drive_modified_time='${esc(cls.modifiedTime)}',
              pending_metadata=1
            WHERE id=${prev.id}
          `),
        ) as unknown as BatchItem<"sqlite">,
        auditInsert(d, deps.actorId, "ledger.change", "ledger_entry", prev.id, {
          driveFileId: id,
          pendingMetadata: true,
        }),
      );
      updated += 1;
      continue;
    }

    // needs_review (Google-native, unknown mime, …)
    updates.push(
      d.run(
        sql.raw(`
          UPDATE ledger_entries SET
            file_name='${esc(cls.name)}', mime='${esc(cls.mime)}',
            bytes=${cls.bytes ?? "NULL"}, width=NULL, height=NULL, duration_ms=NULL,
            drive_modified_time='${esc(cls.modifiedTime)}', pending_metadata=0, needs_review=1
          WHERE id=${prev.id}
        `),
      ) as unknown as BatchItem<"sqlite">,
      auditInsert(d, deps.actorId, "ledger.change", "ledger_entry", prev.id, {
        driveFileId: id,
        needsReview: true,
      }),
    );
    updated += 1;
  }

  // Batched ledger inserts: each statement stays under the bound-parameter
  // limit (≤7 rows), and many statements share one D1 batch (one subrequest).
  const insertStmts: BatchItem<"sqlite">[] = [];
  for (let i = 0; i < inserts.length; i += INSERT_ROWS_PER_STMT) {
    insertStmts.push(
      d.insert(ledgerEntries).values(
        inserts.slice(i, i + INSERT_ROWS_PER_STMT),
      ) as unknown as BatchItem<"sqlite">,
    );
  }
  for (let i = 0; i < insertStmts.length; i += STMTS_PER_BATCH) {
    await runBatch(d, insertStmts.slice(i, i + STMTS_PER_BATCH));
    budget.spend();
  }
  // Chunked update batches (update + audit pairs).
  for (let i = 0; i < updates.length; i += UPDATE_BATCH_STATEMENTS) {
    await runBatch(d, updates.slice(i, i + UPDATE_BATCH_STATEMENTS));
    budget.spend();
  }
  return { inserted, updated };
}

// ---------------------------------------------------------------------------
// Cron: at most ONE source per tick, oldest claimable first.
// ---------------------------------------------------------------------------

/** Oldest claimable source id, or null: an expired-lease run to resume or
 * an idle source that never completed a pass. */
export async function pickCronCandidate(d1: D1Database, nowIso: string): Promise<number | null> {
  const res = await d1
    .prepare(
      `SELECT id FROM links
       WHERE type = 'source'
         AND url LIKE 'https://drive.google.com/%'
         AND (status IS NULL OR status != 'cancelled')
         AND (
         (inspection_state = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?)
         OR (inspection_state = 'idle' AND last_completed_inspection_at IS NULL)
       )
       ORDER BY updated_at ASC LIMIT 1`,
    )
    .bind(nowIso)
    .first<{ id: number }>();
  return res?.id ?? null;
}

/** Resolves the single admin account — the audit actor for system events. */
export async function resolveAdminActor(d1: D1Database): Promise<{ id: number; email: string } | null> {
  const res = await d1
    .prepare("SELECT id, email FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")
    .first<{ id: number; email: string }>();
  return res ?? null;
}
