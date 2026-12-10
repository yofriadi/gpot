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

import { getTableColumns, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { BatchItem } from "drizzle-orm/batch";
import { ledgerEntries, links } from "../db/schema";
import { DriveApiError, classifyFile, type DriveClient } from "./drive";
import { probeImageDimensions } from "./image-header";
import { OAuthTokenRejected } from "./oauth";
import { DriveUrlError, parseDriveFolderUrl } from "./drive-url";
import { stamp, stampHoursBefore } from "./time";
import { PricingError } from "./pricing";
import {
  autoIssueQuote,
  planAutoIssue,
  ledgerInvalidationBatch,
  MAX_PRICING_ATTEMPTS,
  QUOTATION_HOLD_HOURS,
  QUOTE_REISSUE_COOLDOWN_HOURS,
} from "./quotes";

export const MAX_PAGES_PER_INVOCATION = 5;
export const DRIVE_PAGE_SIZE = 100;
export const MAX_SUBREQUESTS = 50;
export const LEASE_TTL_MS = 5 * 60_000;
export const PAUSE_KEY = "inspection:paused";
// In-pass metadata re-polls. Deliberately small: these share the tree
// walk's subrequest budget, so a larger bound would starve page fetching.
const PENDING_POLLS_PER_INVOCATION = 3;
// Poll-only invocations (cron reason 3) fetch zero listing pages, so nearly
// the whole budget is available for metadata. Cost is one Drive `files.get`
// per row; the D1 side is batched (one read for the selected pending page,
// one batched write flush) — NOT one subrequest per row. 35 gets + 1 select
// + ~2 write batches + the lease claim/release leaves room under the 50 cap
// for the staleness update, the auto-issue reads, and their audit rows.
export const PENDING_POLLS_PER_INVOCATION_POLL_ONLY = 35;
// Bound-parameter-safe chunk sizes. This runtime's D1 caps a prepared
// statement at 100 bound params, so every statement stays well under it;
// many statements still share one D1 batch (a single subrequest).
const INSERT_ROWS_PER_STMT = 7; // 13 columns × 7 = 91 params
const IN_CHUNK_IDS = 90; // 90 ids + 1 source param = 91 params
const STMTS_PER_BATCH = 50; // statements grouped per D1 batch (1 subrequest)
const UPDATE_BATCH_STATEMENTS = 40; // update+audit statements per batch
// Reserve the worst-case pricing finish, including conflicts: three attempts
// × (one snapshot batch + one guarded completion batch) = 6 subrequests,
// plus one diagnostic read, one fallback checkpoint, and 3 for failure/KV
// handling. Every attempt is counted through onSubrequests, not a fixed guess.
const RESERVE_FINISH = 11;
// After the last metadata get: one ledger/invalidation flush + the same
// three pricing attempts (6) + one diagnostic read + one lease release = 9.
const RESERVE_METADATA_PASS = 9;
// Per listing page: 1 pre-Drive revision read + 1 atomic post-list snapshot,
// up to 6 insert/update flush batches for a mixed page, and 1 buffer = 9.
// Reserve before fetching; conflicting pages retain their original checkpoint.
const RESERVE_PER_PAGE_RECONCILE = 9;

export { stamp } from "./time";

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
  /** Calls already spent by the entry point (session or cron selection reads). */
  initialSubrequests?: number;
}

export type AdvanceMode = "inspect" | "continue" | "retry" | "cron" | "poll" | "reissue";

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

type ObservedSource = LinkState & { observedAuditId: number; failedMetadataOnly: number };

interface FailureContext {
  observed?: ObservedSource;
  metadataOnly?: boolean;
  checkpoint?: { token: string | null; queue: string[]; foldersWalked: number };
  progress?: Pick<AdvanceResult, "pages" | "inserted" | "updated">;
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
  /** Include token minting when the real client exposes its HTTP counter. */
  async drive<T>(client: DriveClient, call: () => Promise<T>): Promise<T> {
    const before = client.subrequests;
    try {
      return await call();
    } finally {
      this.spend(before === undefined ? 1 : (client.subrequests ?? before) - before);
    }
  }
}

function batchChanges(results: unknown[], index: number): number {
  const r = results[index];
  // D1 meta.changes includes revision-trigger writes; RETURNING counts only
  // the requested ledger rows. Other statements do not have such triggers.
  if (Array.isArray(r)) return r.length;
  return (r as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? 0;
}

function esc(value: string): string {
  return value.replace(/'/g, "''");
}

function leaseGuard(sourceId: number, leaseOwner: string): string {
  return `EXISTS (SELECT 1 FROM links l WHERE l.id=${sourceId}
    AND l.lease_owner='${esc(leaseOwner)}' AND (l.status IS NULL OR l.status != 'cancelled'))`;
}

/**
 * The `first_pass` claim predicate, shared by the Cron's tier-2 candidate query
 * and `isFirstPassClaimable`. The inspection-dispatch spec requires the
 * submission/share kick to claim "only in the exact state the Cron first_pass
 * tier claims", so the predicate is owned here rather than maintained by hand in
 * two places that must not drift.
 *
 * Invariants both consumers depend on: the table is aliased `l`, and the fragment
 * holds NO bound parameters — adding a `?` would shift `pickCronCandidate`'s
 * positional binds.
 */
const FIRST_PASS_CLAIMABLE_SQL = `
  l.type = 'source' AND l.url LIKE 'https://drive.google.com/%'
  AND (l.status IS NULL OR l.status != 'cancelled')
  AND l.inspection_state = 'idle' AND l.last_completed_inspection_at IS NULL`;

/** Fence pre-claim work, including a same-URL inspection completed during Drive. */
function observedSourceGuard(row: ObservedSource): string {
  const literal = (value: string | null) => value === null ? "NULL" : `'${esc(value)}'`;
  return `url=${literal(row.url)} AND status IS ${literal(row.status)}
    AND inspection_state=${literal(row.inspectionState)}
    AND lease_owner IS ${literal(row.leaseOwner)}
    AND last_completed_inspection_at IS ${literal(row.lastCompletedInspectionAt)}
    AND pass_started_at IS ${literal(row.passStartedAt)}
    AND folder_queue IS ${literal(row.folderQueue)} AND next_page_token IS ${literal(row.nextPageToken)}
    AND failed_reason IS ${literal(row.failedReason)} AND folders_walked=${row.foldersWalked}
    AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.id>${row.observedAuditId}
      AND a.action='inspection.start' AND a.entity_type='inspection' AND a.entity_id='${row.id}')`;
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
    sql.raw(
      `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail) ${body}`,
    ),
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
  budget.spend(deps.initialSubrequests ?? 0);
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
  const row = (await d
    .select({
      ...getTableColumns(links),
      observedAuditId: sql<number>`(SELECT COALESCE(MAX(id), 0) FROM audit_log)`,
      // Persisted by failSource in the same transaction as the failed state.
      // An empty checkpoint alone also describes pre-claim tree resolution failure.
      failedMetadataOnly: sql<number>`COALESCE((SELECT json_extract(a.detail, '$.metadataOnly')
        FROM audit_log a WHERE a.action='inspection.fail' AND a.entity_type='inspection'
          AND a.entity_id=CAST("links"."id" AS TEXT) ORDER BY a.id DESC LIMIT 1), 0)`,
    })
    .from(links)
    .where(sql`${links.id} = ${linkId}`)
    .get()) as ObservedSource | undefined;
  budget.spend();
  if (!row || row.type !== "source") return finish("rejected", "Source link not found");
  if (row.status === "cancelled") return finish("rejected", "Cancelled sources are not inspected");

  let ref;
  try {
    ref = parseDriveFolderUrl(row.url);
  } catch (err) {
    const failure = await failSource(deps, d, budget, row.id, null,
      new DriveApiError("invalid", 400, err instanceof DriveUrlError ? err.message : "Not a Drive folder URL"), { observed: row });
    return failure.outcome === "busy" ? failure : { ...failure, outcome: "rejected" };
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

  const nowIso = stamp(nowMs);
  const leaseExpired = row.leaseExpiresAt !== null && row.leaseExpiresAt <= nowIso;

  // ------------------------------------------------ metadata-only modes
  // `poll` (cron reason 3, the held tier) re-polls pending_metadata rows and
  // NOTHING else: zero listing pages, and it never touches
  // last_completed_inspection_at, pass_started_at, next_page_token,
  // folder_queue, or folders_walked. `reissue` (cron reason 4) performs ZERO
  // Drive calls: read the ledger, price, exit. Both claim a lease, then call
  // autoIssueQuote UNCONDITIONALLY, so the hold-expiry branch is reachable
  // from production.
  // Only a recorded metadata failure may resume without walking the tree.
  const retryMetadata = mode === "retry" && row.inspectionState === "failed"
    && row.failedMetadataOnly === 1 && row.lastCompletedInspectionAt !== null
    && row.passStartedAt === null && row.folderQueue === null && row.nextPageToken === null;
  const metadataMode = mode === "poll" || mode === "reissue" ? mode
    : retryMetadata ? "poll" : null;
  const holdExpired = row.lastCompletedInspectionAt !== null
    && row.lastCompletedInspectionAt <= stampHoursBefore(nowMs, QUOTATION_HOLD_HOURS);
  if (metadataMode !== null) {
    const leaseOwner = crypto.randomUUID();
    const leaseExpires = stamp(nowMs + LEASE_TTL_MS);
    // updated_at is bumped INSIDE the claim SQL (task 4.7): a no-op reissue
    // must still yield its place in its claim tier, and claim time is the
    // only guaranteed hook — the existing guards fire there, not at finish.
    const claimResults = await runBatch(d, [
      d.run(
        sql.raw(`
          UPDATE links SET inspection_state='running', lease_owner='${leaseOwner}',
            lease_expires_at='${leaseExpires}', failed_reason=NULL, updated_at='${nowIso}'
          WHERE id=${row.id} AND type='source' AND inspection_state='${retryMetadata ? "failed" : "idle"}'
            AND (${observedSourceGuard(row)}) AND (lease_owner IS NULL OR lease_expires_at <= '${nowIso}')
            AND (status IS NULL OR status != 'cancelled')
        `),
      ) as unknown as BatchItem<"sqlite">,
      auditInsert(
        d,
        deps.actorId,
        "inspection.start",
        "inspection",
        row.id,
        { mode: metadataMode, newPass: false, retry: retryMetadata },
        true,
      ),
    ]);
    budget.spend();
    if (batchChanges(claimResults, 0) !== 1) {
      return finish("busy", "Another run claimed the lease first");
    }
    if (metadataMode === "poll") {
      try {
        updated = await repollPendingRows(
          deps, d, budget, row.id, nowIso, leaseOwner,
          PENDING_POLLS_PER_INVOCATION_POLL_ONLY, RESERVE_METADATA_PASS, holdExpired,
        );
      } catch (err) {
        return failSource(deps, d, budget, row.id, leaseOwner, err, { metadataOnly: true });
      }
    }
    // Ledger writes already invalidate quotes/paid coverage in their own
    // transaction. Attempt automatic pricing after polling: all-or-nothing
    // issues once pending_metadata = 0 AND needs_review = 0.
    let auto;
    try {
      auto = await autoIssueQuote(deps.d1, row.id, {
        nowMs,
        actor: { id: deps.actorId, email: deps.actorEmail },
        trigger: metadataMode === "poll" ? "pending_drain" : "cooldown_release",
        leaseOwner,
        onSubrequests: (count) => budget.spend(count),
      });
    } catch (err) {
      if (!(err instanceof PricingError)) throw err;
      return failSource(deps, d, budget, row.id, leaseOwner, err, { metadataOnly: true });
    }
    const release = await runBatch(d, [
      d.run(
        sql.raw(`
          UPDATE links SET inspection_state='idle', lease_owner=NULL, lease_expires_at=NULL,
            updated_at=datetime('now')
          WHERE id=${row.id} AND (${leaseGuard(row.id, leaseOwner)})
        `),
      ) as unknown as BatchItem<"sqlite">,
      auditInsert(
        d,
        deps.actorId,
        "inspection.metadata_pass",
        "inspection",
        row.id,
        { mode: metadataMode, autoIssue: auto.result },
        true,
      ),
    ]);
    budget.spend();
    if (batchChanges(release, 0) !== 1) {
      return finish("busy", "Lease expired mid-run; metadata pass already handled");
    }
    return finish("completed", `Metadata pass complete (automatic quote: ${auto.result})`);
  }

  // ------------------------------------------------------------- pre-checks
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
    if (row.leaseOwner !== null && !leaseExpired)
      return finish("busy", "Inspection already running");
  } else if (mode === "retry") {
    if (row.inspectionState !== "failed")
      return finish("rejected", "Nothing to retry — the run has not failed");
  } else {
    // cron also resumes budget-checkpointed runs, which have no lease.
    const claimable =
      (row.inspectionState === "running" && (row.leaseOwner === null || leaseExpired)) ||
      (row.inspectionState === "idle" && row.lastCompletedInspectionAt === null);
    if (!claimable) return finish("busy", "Not claimable");
  }

  // ------------------------------------------------- new-pass folder id
  const newPass = row.passStartedAt === null && row.folderQueue === null && row.nextPageToken === null
    && row.inspectionState !== "running";
  let folderId: string | null = null;
  if (newPass) {
    if (ref.kind === "folder") {
      folderId = ref.folderId;
    } else {
      // open?id=<id>: resolve once before claiming (first pass only).
      if (!budget.canSpend(2)) return finish("busy", "Subrequest budget exhausted");
      try {
        const mime = await budget.drive(deps.drive, () => deps.drive.getMimeType(ref.fileId));
        if (mime !== "application/vnd.google-apps.folder") {
          const failure = await failSource(deps, d, budget, row.id, null,
            new DriveApiError("invalid", 400, "The shared link does not point at a Drive folder"), { observed: row });
          return failure.outcome === "busy" ? failure : { ...failure, outcome: "rejected" };
        }
        folderId = ref.fileId;
      } catch (err) {
        // A transient failure resolving the folder must not park the
        // source in `failed` (outside every cron tier): nothing has been
        // claimed yet, so leaving the state untouched keeps it claimable —
        // tier 2 retries never-inspected sources automatically, and a
        // human Retry re-attempts a failed one. Deterministic errors
        // (permission/invalid/token) still fail the run for a human.
        if (err instanceof DriveApiError && err.kind === "transient") {
          return finish("busy", "Transient Drive error resolving the folder; the source remains claimable");
        }
        return failSource(deps, d, budget, row.id, null, err, { observed: row });
      }
    }
  }

  // ------------------------------------------------------------- lease claim
  const leaseOwner = crypto.randomUUID();
  const leaseExpires = stamp(nowMs + LEASE_TTL_MS);
  const claimSql = newPass
    ? `UPDATE links SET inspection_state='running', lease_owner='${leaseOwner}', lease_expires_at='${leaseExpires}',
         pass_started_at='${nowIso}', folder_queue='${esc(JSON.stringify([folderId]))}',
         next_page_token=NULL, failed_reason=NULL, folders_walked=0, updated_at='${nowIso}'
       WHERE id=${row.id} AND type='source' AND inspection_state IN ('idle','failed')
         AND (${observedSourceGuard(row)}) AND (status IS NULL OR status != 'cancelled')
         AND (lease_owner IS NULL OR lease_expires_at <= '${nowIso}')`
    : `UPDATE links SET inspection_state='running', lease_owner='${leaseOwner}', lease_expires_at='${leaseExpires}',
         failed_reason=NULL, updated_at='${nowIso}'
       WHERE id=${row.id} AND type='source' AND url='${esc(row.url)}'
         AND (status IS NULL OR status != 'cancelled') AND (
         (inspection_state='running' AND (lease_owner IS NULL OR lease_expires_at <= '${nowIso}')) OR inspection_state='failed'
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
  // Orphaned metadata-mode lease (round-2 review): a poll/reissue claim
  // that crashed after claiming leaves the source `running` with an EMPTY
  // checkpoint — no pass_started_at, queue, or page token (the metadata
  // modes never write one; the completion UPDATE nulls it). Pre-change, a
  // `running` source always carried a real checkpoint, so the `?? nowIso`
  // below was unreachable. Completing here would record a zero-page "pass"
  // that jumps the incremental cursor past every Drive change since the
  // last real pass and re-arms the hold clock. Release and bail instead.
  // (`failed` reclaims always keep their checkpoint, so this fires only
  // for the orphaned-lease case.)
  if (
    claimed.passStartedAt === null &&
    claimed.nextPageToken === null &&
    claimed.folderQueue === null
  ) {
    await runBatch(d, [
      d.run(
        sql.raw(`
          UPDATE links SET inspection_state='idle', lease_owner=NULL, lease_expires_at=NULL,
            updated_at=datetime('now')
          WHERE id=${row.id} AND (${leaseGuard(row.id, leaseOwner)})
        `),
      ) as unknown as BatchItem<"sqlite">,
      auditInsert(d, deps.actorId, "inspection.abandon", "inspection", row.id, {
        reason: "orphaned metadata-mode lease with no checkpoint",
      }, true),
    ]);
    budget.spend();
    return finish("rejected", "Orphaned lease with no inspection checkpoint; lease released");
  }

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
  const failTree = (err: unknown) => failSource(deps, d, budget, row.id, leaseOwner, err, {
    checkpoint: { token, queue, foldersWalked }, progress: { pages, inserted, updated },
  });

  // ------------------------------------------- pending_metadata re-poll
  // Drive populates video metadata lazily; re-poll a bounded number of
  // pending rows each invocation and update them in place once complete.
  try {
    updated += await repollPendingRows(
      deps, d, budget, row.id, nowIso, leaseOwner, PENDING_POLLS_PER_INVOCATION, RESERVE_FINISH,
      holdExpired,
    );
  } catch (err) {
    return failTree(err);
  }

  let exitedOnBudget = false;
  let retryListingPage = false;
  let transientPause = false;
  while (pages < MAX_PAGES_PER_INVOCATION) {
    if (!token && queue.length === 0) break; // tree walk finished
    // Reserve enough room for this page's reconcile (dedupe read + ledger
    // batches) plus the finish budget — constant per iteration so the
    // 50-cap is enforced, not assumed by arithmetic.
    const reserve = RESERVE_FINISH + RESERVE_PER_PAGE_RECONCILE;
    if (!budget.canSpend(2, reserve)) {
      exitedOnBudget = true;
      break;
    }
    const folder = queue[0];
    // A row revision read AFTER files.list cannot fence that response against
    // a backfill performed DURING the request. Capture the source's billable
    // revision first; reconcile snapshots row revisions only if it still matches.
    const listingSource = await d.get<{ revision: number }>(sql.raw(`
      SELECT ledger_revision AS revision FROM links
      WHERE id=${row.id} AND (${leaseGuard(row.id, leaseOwner)})`));
    budget.spend();
    if (!listingSource) return finish("busy", "Lease lost before listing the next page");
    let page;
    try {
      page = await budget.drive(deps.drive, () =>
        deps.drive.listFiles(folder, { pageToken: token, incrementalCursor: cursor }));
    } catch (err) {
      // A transient listing failure (429/5xx/408/quota) is not a source
      // failure. Park the run at its checkpoint with the lease released so
      // cron's tier 1 (leaseless running) retries the same page on a later
      // tick — the same tolerance the pending_metadata poll path already
      // applies. Deterministic errors (permission/invalid/token) still fail
      // the run for a human.
      if (err instanceof DriveApiError && err.kind === "transient") {
        transientPause = true;
        break;
      }
      return failTree(err);
    }
    pages += 1;
    const pageStaged: { id: string; cls: NonNullable<ReturnType<typeof classifyFile>> }[] = [];
    const pageFolders: string[] = [];
    for (const file of page.files) {
      const cls = classifyFile(file);
      if (!cls) continue;
      if (cls.kind === "folder") {
        pageFolders.push(cls.folderId);
        continue;
      }
      pageStaged.push({ id: file.id, cls });
    }
    const rec = await reconcileLedger(
      deps, d, budget, row.id, pageStaged, nowIso, leaseOwner, listingSource.revision,
    );
    inserted += rec.inserted;
    updated += rec.updated;
    if (rec.retry) {
      retryListingPage = true;
      break; // Keep token, queue, and folders_walked before this page for cron/Continue.
    }
    for (const folderId of pageFolders) {
      if (!queue.includes(folderId)) queue.push(folderId);
    }
    token = page.nextPageToken ?? null;
    if (!token) {
      queue.shift();
      foldersWalked += 1;
    }
  }

  // -------------------------------------------------------- finish the run
  if (!token && queue.length === 0) {
    // A failed snapshot guard must leave the cursor, quote, audit, and lease
    // untouched. Retry with a fresh ledger/card snapshot, at most three times.
    for (let attempt = 0; attempt < MAX_PRICING_ATTEMPTS; attempt += 1) {
      let autoPlan;
      try {
        autoPlan = await planAutoIssue(deps.d1, row.id, {
          nowMs,
          actor: { id: deps.actorId, email: deps.actorEmail },
          trigger: "auto",
          leaseOwner,
          completedCursor: passStartedAt,
          onSubrequests: (count) => budget.spend(count),
        });
      } catch (err) {
        if (!(err instanceof PricingError)) throw err;
        return failTree(err);
      }
      const finishBatch: BatchItem<"sqlite">[] = [
        autoPlan.check,
        ...ledgerInvalidationBatch(d, deps.actorId, row.id, "pass completion", autoPlan.guardSql),
        // Keep ownership until pricing has observed the new pass START cursor.
        d.run(sql.raw(`UPDATE links SET folders_walked=${foldersWalked},
          last_completed_inspection_at='${esc(passStartedAt)}', updated_at=datetime('now')
          WHERE id=${row.id} AND (${autoPlan.guardSql})`)) as unknown as BatchItem<"sqlite">,
        auditInsert(d, deps.actorId, "inspection.complete", "inspection", row.id, {
          pages, inserted, updated, passStartedAt, cursorSetTo: passStartedAt,
        }, true),
      ];
      const issueOffset = finishBatch.length;
      finishBatch.push(
        ...autoPlan.items,
        d.run(sql.raw(`UPDATE links SET inspection_state='idle', lease_owner=NULL, lease_expires_at=NULL,
          pass_started_at=NULL, next_page_token=NULL, folder_queue=NULL
          WHERE id=${row.id} AND (${autoPlan.guardSql})`)) as unknown as BatchItem<"sqlite">,
      );
      const results = await runBatch(d, finishBatch);
      budget.spend();
      if ((results[0] as { matched: number }).matched === 1) {
        const auto = await autoPlan.label(results[issueOffset + autoPlan.insertIndex]);
        return finish("completed", `Inspection pass complete (automatic quote: ${auto.result})`);
      }
    }
    // Contention exhausted the bound. Persist the completed tree checkpoint
    // without advancing its cursor; cron's resumable-work tier retries pricing.
    exitedOnBudget = true;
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
        WHERE id=${row.id} AND (${leaseGuard(row.id, leaseOwner)})
      `),
    ) as unknown as BatchItem<"sqlite">,
  ]);
  budget.spend();
  if (batchChanges(checkpoint, 0) !== 1) {
    return finish("busy", "Lease expired mid-run; progress was already ledgered");
  }
  return finish(
    "checkpointed",
    retryListingPage
      ? "Ledger changed during listing — continue to retry the page"
      : transientPause
        ? "Transient Drive error — checkpointed; cron will resume the same page"
        : exitedOnBudget
          ? "Subrequest budget reached — continue to resume"
          : "Invocation page budget reached — continue to resume",
  );
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/**
 * The shared pending_metadata re-poll: used by the in-pass path (limit
 * PENDING_POLLS_PER_INVOCATION, protecting the tree walk's budget) and by
 * poll-only mode (limit PENDING_POLLS_PER_INVOCATION_POLL_ONLY).
 *
 * Resolution rules (all-or-nothing metadata pipeline):
 *  - `trashed: true` or reclassified to ignored/folder → `excluded = 1`
 *    (never refreshes `metered_at`).
 *  - Drive `404` on `files.get` → promoted to `needs_review = 1` so deleted or
 *    unshared files stop polling and surface to admin without silent data loss.
 *  - `image/*` still missing `imageMediaMetadata` → bounded 128 KiB HTTP Range
 *    header probe (`parseImageDimensions`); parsed dimensions become `billable`
 *    (refreshing `metered_at`), unreadable/corrupt headers promote to
 *    `needs_review` (retaining `metered_at`).
 *  - `video/*` still missing `videoMediaMetadata` → keeps polling within
 *    `QUOTATION_HOLD_HOURS`; once `holdExpired` is true, promotes to
 *    `needs_review` instead of issuing a partial quote or polling indefinitely.
 */
async function repollPendingRows(
  deps: InspectionDeps,
  d: DB,
  budget: Budget,
  sourceId: number,
  nowIso: string,
  leaseOwner: string,
  limit: number,
  reserve: number,
  holdExpired: boolean,
): Promise<number> {
  const pendingRows = await d.select().from(ledgerEntries)
    .where(sql`${ledgerEntries.sourceLinkId} = ${sourceId} AND ${ledgerEntries.pendingMetadata} = 1
      AND ${ledgerEntries.needsReview} = 0 AND ${ledgerEntries.excluded} = 0`)
    .orderBy(ledgerEntries.metadataPolledAt, ledgerEntries.id).limit(limit);
  budget.spend();
  const writes: BatchItem<"sqlite">[] = [];
  const changedIndexes: number[] = [];
  const guard = leaseGuard(sourceId, leaseOwner);
  let authError: unknown;
  for (const entry of pendingRows) {
    // Up to token mint + files.get (+ head Range + up to 2 SubIFD follow-ups for images).
    const maxCallCost = entry.mime.startsWith("image/") && deps.drive.getFileHeaderRange ? 5 : 2;
    if (!budget.canSpend(maxCallCost, reserve)) break;
    const rowGuard = `id=${entry.id} AND revision=${entry.revision}
      AND pending_metadata=1 AND needs_review=0 AND excluded=0 AND (${guard})`;
    const attempt = () => writes.push(d.run(sql.raw(`UPDATE ledger_entries
      SET metadata_polled_at='${nowIso}' WHERE ${rowGuard}`)) as unknown as BatchItem<"sqlite">);
    const excludeRow = (detail: Record<string, unknown>) => {
      changedIndexes.push(writes.length);
      writes.push(
        d.all<{ id: number }>(sql.raw(`UPDATE ledger_entries SET
          pending_metadata=0, needs_review=0, excluded=1, metadata_polled_at='${nowIso}'
          WHERE ${rowGuard} RETURNING id`)) as unknown as BatchItem<"sqlite">,
        auditInsert(d, deps.actorId, "ledger.change", "ledger_entry", entry.id, {
          driveFileId: entry.driveFileId, pendingToExcluded: true, meteredAtRefreshed: false, ...detail,
        }, true),
      );
    };
    const promoteToReview = (
      fields: { name: string; mime: string; bytes: number | null; modifiedTime: string },
      detail: Record<string, unknown>,
    ) => {
      changedIndexes.push(writes.length);
      writes.push(
        d.all<{ id: number }>(sql.raw(`UPDATE ledger_entries SET
          file_name='${esc(fields.name)}', mime='${esc(fields.mime)}', bytes=${fields.bytes ?? "NULL"},
          width=NULL, height=NULL, duration_ms=NULL,
          drive_modified_time='${esc(fields.modifiedTime)}', pending_metadata=0, needs_review=1,
          metadata_polled_at='${nowIso}', metered_at='${esc(entry.meteredAt)}'
          WHERE ${rowGuard} RETURNING id`)) as unknown as BatchItem<"sqlite">,
        auditInsert(d, deps.actorId, "ledger.change", "ledger_entry", entry.id, {
          driveFileId: entry.driveFileId, pendingToNeedsReview: true,
          becameBillable: false, meteredAtRefreshed: false, ...detail,
        }, true),
      );
    };

    let meta;
    try {
      meta = await budget.drive(deps.drive, () => deps.drive.getFileMeta(entry.driveFileId));
    } catch (err) {
      if (err instanceof OAuthTokenRejected || (err instanceof DriveApiError && err.kind === "token")) {
        attempt(); // Failed and unresolved rows rotate too; content revision is unchanged.
        authError = err;
        break;
      }
      if (!(err instanceof DriveApiError) || err.kind === "transient") {
        attempt();
        break;
      }
      if (err.status === 404) {
        promoteToReview(
          { name: entry.fileName, mime: entry.mime, bytes: entry.bytes, modifiedTime: entry.driveModifiedTime },
          { missingInDrive: true },
        );
        continue;
      }
      attempt();
      continue;
    }

    if (meta.trashed === true) {
      excludeRow({ trashed: true });
      continue;
    }

    let cls = classifyFile(meta);
    if (!cls || cls.kind === "folder") {
      excludeRow({ ignored: true });
      continue;
    }

    let resolvedViaHeaderProbe = false;
    let headerProbeFailed = false;
    let promotedOnHoldExpiry = false;

    if (cls.kind === "pending_metadata" && cls.mime.startsWith("image/")) {
      if (deps.drive.getFileHeaderRange) {
        let dims = null;
        let probeError = false;
        try {
          dims = await probeImageDimensions((start, length) =>
            budget.drive(deps.drive, () =>
              deps.drive.getFileHeaderRange!(entry.driveFileId, length, start),
            ),
          );
        } catch (err) {
          if (err instanceof OAuthTokenRejected || (err instanceof DriveApiError && err.kind === "token")) {
            attempt();
            authError = err;
            break;
          }
          if (!(err instanceof DriveApiError) || err.kind === "transient") {
            attempt();
            break;
          }
          probeError = true;
        }
        if (!probeError && dims) {
          cls = {
            kind: "billable",
            mime: cls.mime,
            name: cls.name,
            bytes: cls.bytes,
            width: dims.width,
            height: dims.height,
            durationMs: null,
            modifiedTime: cls.modifiedTime,
          };
          resolvedViaHeaderProbe = true;
        } else {
          cls = {
            kind: "needs_review",
            mime: cls.mime,
            name: cls.name,
            bytes: cls.bytes,
            modifiedTime: cls.modifiedTime,
          };
          headerProbeFailed = true;
        }
      } else if (holdExpired) {
        cls = {
          kind: "needs_review",
          mime: cls.mime,
          name: cls.name,
          bytes: cls.bytes,
          modifiedTime: cls.modifiedTime,
        };
        promotedOnHoldExpiry = true;
      }
    } else if (cls.kind === "pending_metadata" && cls.mime.startsWith("video/") && holdExpired) {
      cls = {
        kind: "needs_review",
        mime: cls.mime,
        name: cls.name,
        bytes: cls.bytes,
        modifiedTime: cls.modifiedTime,
      };
      promotedOnHoldExpiry = true;
    }

    const nowBillable = cls.kind === "billable";
    const review = cls.kind === "needs_review";
    const widthVal = cls.kind === "needs_review" ? null : cls.width;
    const heightVal = cls.kind === "needs_review" ? null : cls.height;
    const durationVal = cls.kind === "needs_review" ? null : cls.durationMs;
    const changed = review || nowBillable || cls.modifiedTime !== entry.driveModifiedTime ||
      cls.mime !== entry.mime || cls.name !== entry.fileName || cls.bytes !== entry.bytes ||
      widthVal !== entry.width || heightVal !== entry.height || durationVal !== entry.durationMs;
    if (!changed) {
      attempt();
      continue;
    }
    changedIndexes.push(writes.length);
    writes.push(
      d.all<{ id: number }>(sql.raw(`UPDATE ledger_entries SET
        file_name='${esc(cls.name)}', mime='${esc(cls.mime)}', bytes=${cls.bytes ?? "NULL"},
        width=${widthVal ?? "NULL"}, height=${heightVal ?? "NULL"},
        duration_ms=${durationVal ?? "NULL"},
        drive_modified_time='${esc(cls.modifiedTime)}', pending_metadata=${!review && !nowBillable ? 1 : 0},
        needs_review=${review ? 1 : 0}, metadata_polled_at='${nowIso}',
        metered_at='${nowBillable ? nowIso : esc(entry.meteredAt)}'
        WHERE ${rowGuard} RETURNING id`)) as unknown as BatchItem<"sqlite">,
      auditInsert(d, deps.actorId, "ledger.change", "ledger_entry", entry.id, {
        driveFileId: entry.driveFileId, pendingToNeedsReview: review,
        becameBillable: nowBillable, meteredAtRefreshed: nowBillable,
        ...(resolvedViaHeaderProbe ? { resolvedViaHeaderProbe: true } : {}),
        ...(headerProbeFailed ? { headerProbeFailed: true } : {}),
        ...(promotedOnHoldExpiry ? { holdExpired: true } : {}),
      }, true),
    );
  }
  let updated = 0;
  if (writes.length > 0) {
    writes.push(...ledgerInvalidationBatch(d, deps.actorId, sourceId, "metadata poll", guard));
    const results = await runBatch(d, writes);
    budget.spend();
    updated = changedIndexes.filter((index) => batchChanges(results, index) > 0).length;
  }
  // Commit already-resolved rows and their invalidations before pausing for auth.
  if (authError) throw authError;
  return updated;
}

/** Record failure only for the invocation still authorized to write this source. */
async function failSource(
  deps: InspectionDeps,
  d: DB,
  budget: Budget,
  linkId: number,
  leaseOwner: string | null,
  err: unknown,
  context: FailureContext = {},
): Promise<AdvanceResult> {
  let reason: string;
  let pauseAll = false;
  if (err instanceof PricingError) {
    reason = `Pricing failed: ${err.message}. Correct ledger metadata or the rate card, then Retry.`;
  } else if (err instanceof OAuthTokenRejected) {
    reason = `Admin OAuth token rejected: ${err.detail}`;
    pauseAll = true;
  } else if (err instanceof DriveApiError) {
    if (err.kind === "token") {
      reason = "Admin OAuth token rejected by the Drive API";
      pauseAll = true;
    } else if (err.kind === "permission") {
      reason = `The Drive folder is not shared with the service account. Ask the customer to share it (viewer) with ${deps.actorEmail}.`;
    } else if (err.kind === "invalid") {
      reason = `Inspection unavailable: ${err.message}`;
    } else {
      reason = `Drive API error (retryable): ${err.message}`;
    }
  } else {
    reason = `Inspection error: ${err instanceof Error ? err.message : String(err)}`;
  }

  // Auth-paused metadata work remains idle so pause-clear resumes polling without
  // a new pass. Deterministic pricing failures require explicit correction/Retry.
  const pausedMetadata = pauseAll && context.metadataOnly;
  const progress = context.progress ?? { pages: 0, inserted: 0, updated: 0 };
  const checkpoint = context.checkpoint;
  const checkpointSql = checkpoint === undefined ? "" : `
    next_page_token=${checkpoint.token === null ? "NULL" : `'${esc(checkpoint.token)}'`},
    folder_queue='${esc(JSON.stringify(checkpoint.queue))}', folders_walked=${checkpoint.foldersWalked},`;
  const batch: BatchItem<"sqlite">[] = [
    d.run(sql.raw(`UPDATE links SET inspection_state='${pausedMetadata ? "idle" : "failed"}',
      lease_owner=NULL, lease_expires_at=NULL, ${checkpointSql}
      failed_reason=${pausedMetadata ? "NULL" : `'${esc(reason.slice(0, 500))}'`}, updated_at=datetime('now')
      WHERE id=${linkId}${leaseOwner ? ` AND lease_owner='${esc(leaseOwner)}'` : " AND lease_owner IS NULL"}
        AND (status IS NULL OR status != 'cancelled')
        ${context.observed ? `AND (${observedSourceGuard(context.observed)})` : ""}
    `)) as unknown as BatchItem<"sqlite">,
    auditInsert(d, deps.actorId, "inspection.fail", "inspection", linkId,
      { reason, metadataOnly: context.metadataOnly ?? false, ...progress }, true),
  ];
  if (pauseAll) batch.push(auditInsert(d, deps.actorId, "inspection.paused", "inspection", linkId, { reason }, true));
  const results = await runBatch(d, batch);
  budget.spend();
  if (batchChanges(results, 0) === 0) {
    return { outcome: "busy", message: "Source changed before failure was recorded",
      ...progress, subrequests: budget.used };
  }
  // A stale pre-claim error must not pause a newer successful inspection either.
  if (pauseAll) {
    await deps.kv.put(PAUSE_KEY, reason);
    budget.spend();
  }
  return { outcome: pausedMetadata ? "paused" : "failed", message: reason, ...progress, subrequests: budget.used };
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
  leaseOwner: string,
  listingRevision: number,
): Promise<{ inserted: number; updated: number; retry: boolean }> {

  // Deduplicate staged items by id in case pagination returned duplicates.
  const uniqueStagedMap = new Map<
    string,
    { id: string; cls: NonNullable<ReturnType<typeof classifyFile>> }
  >();
  for (const item of staged) {
    uniqueStagedMap.set(item.id, item);
  }
  const uniqueStaged = Array.from(uniqueStagedMap.values());

  // Snapshot dedupe rows AND the source fence in one transaction. A concurrent
  // backfill always advances ledger_revision, even within the same second.
  // If it landed during Drive or these reads, discard this page's response.
  // Changes after this snapshot are still fenced by each row's revision below.
  const guard = leaseGuard(sourceId, leaseOwner);
  const reads: BatchItem<"sqlite">[] = [];
  for (let i = 0; i < uniqueStaged.length; i += IN_CHUNK_IDS) {
    const ids = uniqueStaged.slice(i, i + IN_CHUNK_IDS).map((s) => s.id);
    reads.push(d.select().from(ledgerEntries).where(
      sql`${ledgerEntries.sourceLinkId} = ${sourceId} AND ${ledgerEntries.driveFileId} IN (${sql.join(
        ids.map((id) => sql`${id}`), sql`, `,
      )})`,
    ));
  }
  const revisionIndex = reads.length;
  reads.push(d.get<{ revision: number }>(sql.raw(`SELECT ledger_revision AS revision
    FROM links WHERE id=${sourceId} AND (${guard})`)) as unknown as BatchItem<"sqlite">);
  const snapshot = await runBatch(d, reads);
  budget.spend();
  if ((snapshot[revisionIndex] as { revision: number } | undefined)?.revision !== listingRevision) {
    return { inserted: 0, updated: 0, retry: true };
  }
  const existing = new Map<string, typeof ledgerEntries.$inferSelect>();
  for (const rows of snapshot.slice(0, revisionIndex)) {
    for (const row of rows as (typeof ledgerEntries.$inferSelect)[]) existing.set(row.driveFileId, row);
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
        d.all<{ id: number }>(
          sql.raw(`
            UPDATE ledger_entries SET drive_modified_time='${esc(cls.modifiedTime)}', pending_metadata=1, needs_review=0
            WHERE id=${prev.id} AND revision=${prev.revision} AND (${guard}) RETURNING id
          `),
        ) as unknown as BatchItem<"sqlite">,
        auditInsert(d, deps.actorId, "ledger.change", "ledger_entry", prev.id, {
          driveFileId: id, pendingMetadata: true, meteredAtRefreshed: false,
        }, true),
      );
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
        d.all<{ id: number }>(
          sql.raw(`
            UPDATE ledger_entries SET
              file_name='${esc(cls.name)}', mime='${esc(cls.mime)}',
              bytes=${cls.bytes ?? "NULL"}, width=${cls.width}, height=${cls.height},
              duration_ms=${cls.durationMs ?? "NULL"}, drive_modified_time='${esc(cls.modifiedTime)}',
              pending_metadata=0, needs_review=0,
              metered_at='${refreshMetered ? nowIso : prev.meteredAt}'
            WHERE id=${prev.id} AND revision=${prev.revision} AND (${guard}) RETURNING id
          `),
        ) as unknown as BatchItem<"sqlite">,
        auditInsert(d, deps.actorId, "ledger.change", "ledger_entry", prev.id, {
          driveFileId: id,
          becameBillable,
          billableChanged,
          meteredAtRefreshed: refreshMetered,
        }, true),
      );
      continue;
    }

    if (cls.kind === "pending_metadata") {
      // Changed but incomplete metadata: store what we have; no metered_at
      // refresh (the entry is not billable).
      updates.push(
        d.all<{ id: number }>(
          sql.raw(`
            UPDATE ledger_entries SET
              file_name='${esc(cls.name)}', mime='${esc(cls.mime)}',
              bytes=${cls.bytes ?? "NULL"}, width=${cls.width ?? "NULL"}, height=${cls.height ?? "NULL"},
              duration_ms=${cls.durationMs ?? "NULL"}, drive_modified_time='${esc(cls.modifiedTime)}',
              pending_metadata=1, needs_review=0
            WHERE id=${prev.id} AND revision=${prev.revision} AND (${guard}) RETURNING id
          `),
        ) as unknown as BatchItem<"sqlite">,
        auditInsert(d, deps.actorId, "ledger.change", "ledger_entry", prev.id, {
          driveFileId: id,
          pendingMetadata: true,
        }, true),
      );
      continue;
    }

    // needs_review (Google-native, unknown mime, …)
    updates.push(
      d.all<{ id: number }>(
        sql.raw(`
          UPDATE ledger_entries SET
            file_name='${esc(cls.name)}', mime='${esc(cls.mime)}',
            bytes=${cls.bytes ?? "NULL"}, width=NULL, height=NULL, duration_ms=NULL,
            drive_modified_time='${esc(cls.modifiedTime)}', pending_metadata=0, needs_review=1
          WHERE id=${prev.id} AND revision=${prev.revision} AND (${guard}) RETURNING id
        `),
      ) as unknown as BatchItem<"sqlite">,
      auditInsert(d, deps.actorId, "ledger.change", "ledger_entry", prev.id, {
        driveFileId: id,
        needsReview: true,
      }, true),
    );
  }

  // Guard INSERTs inside SQL too. A late Drive response after lease loss
  // must not insert rows, refresh revisions, invalidate a quote, or audit.
  const insertStmts: BatchItem<"sqlite">[] = [];
  for (let i = 0; i < inserts.length; i += INSERT_ROWS_PER_STMT) {
    const literal = (value: unknown) => value === null || value === undefined ? "NULL"
      : typeof value === "number" ? String(value) : `'${esc(String(value))}'`;
    const values = inserts.slice(i, i + INSERT_ROWS_PER_STMT).map((r) => `(${[
      r.sourceLinkId, r.driveFileId, r.fileName, r.mime, r.bytes,
      r.width, r.height, r.durationMs, r.driveModifiedTime,
      r.pendingMetadata, r.needsReview, r.excluded, r.meteredAt,
    ].map(literal).join(",")})`).join(",");
    // drizzle 0.44's raw batch path cannot bind parameters; use the same
    // escaped SQL literals as the guarded update paths above.
    insertStmts.push(d.all<{ id: number }>(sql.raw(`WITH incoming (source_link_id, drive_file_id, file_name, mime,
      bytes, width, height, duration_ms, drive_modified_time, pending_metadata, needs_review, excluded, metered_at)
      AS (VALUES ${values})
      INSERT INTO ledger_entries (source_link_id, drive_file_id, file_name, mime, bytes, width, height,
        duration_ms, drive_modified_time, pending_metadata, needs_review, excluded, metered_at)
      SELECT * FROM incoming WHERE ${guard}
      ON CONFLICT(source_link_id, drive_file_id) DO NOTHING RETURNING id`)) as unknown as BatchItem<"sqlite">);
  }
  inserted = 0;
  for (let i = 0; i < insertStmts.length; i += STMTS_PER_BATCH) {
    const chunk = insertStmts.slice(i, i + STMTS_PER_BATCH);
    const results = await runBatch(d, [...chunk,
      ...ledgerInvalidationBatch(d, deps.actorId, sourceId, "inspection listing", guard)]);
    budget.spend();
    let count = 0;
    for (let j = 0; j < chunk.length; j += 1) count += batchChanges(results, j);
    inserted += count;
    const expected = Math.min(chunk.length * INSERT_ROWS_PER_STMT, inserts.length - i * INSERT_ROWS_PER_STMT);
    if (count !== expected) return { inserted, updated, retry: true };
  }
  // A row may change after the snapshot. Preserve successful writes, but never
  // advance past a row whose compare-and-set lost to Review or another lease.
  for (let i = 0; i < updates.length; i += UPDATE_BATCH_STATEMENTS) {
    const chunk = updates.slice(i, i + UPDATE_BATCH_STATEMENTS);
    const results = await runBatch(d, [...chunk,
      ...ledgerInvalidationBatch(d, deps.actorId, sourceId, "inspection listing", guard)]);
    budget.spend();
    let count = 0;
    for (let j = 0; j < chunk.length; j += 2) if (batchChanges(results, j) > 0) count += 1;
    updated += count;
    if (count !== chunk.length / 2) return { inserted, updated, retry: true };
  }
  return { inserted, updated, retry: false };
}

// ---------------------------------------------------------------------------
// Cron: at most ONE source per tick — claim order (priority, updated_at ASC).
// ---------------------------------------------------------------------------

/** Why the cron claimed a source (design D5) — cronAdvanceOne's dispatch key. */
export type CronClaimReason = "expired_lease" | "first_pass" | "held" | "needs_new_price";

export interface CronCandidate {
  id: number;
  reason: CronClaimReason;
}

/**
 * The ONE source this tick should advance, with its claim reason, or null.
 * Priority order (design D5), ties broken oldest-first (updated_at ASC):
 *   1. expired_lease — running work with an expired OR released lease;
 *   2. first_pass — an idle source that never completed a pass: walk it;
 *   3. held — idle, completed pass, and pending_metadata > 0: poll metadata
 *      (resolving images via Range header probe and promoting expired videos
 *      to needs_review, guaranteeing finite termination without partial quotes);
 *   4. needs_new_price — idle, billable > 0, no pending_metadata, no
 *      needs_review, no ACTIVE quote (draft or issued). Latest non-void
 *      quote is stale, paid-and-unsettled, or absent, and any issue is at/older
 *      than the 24h cooldown. Finish outstanding pricing with zero Drive calls.
 */
export async function pickCronCandidate(
  d1: D1Database,
  nowMs: number,
): Promise<CronCandidate | null> {
  const nowIso = stamp(nowMs);
  const res = await d1
    .prepare(
      `SELECT id, reason FROM (
         SELECT l.id AS id, l.updated_at AS updated_at, 1 AS priority, 'expired_lease' AS reason
         FROM links l
         WHERE l.type = 'source' AND l.url LIKE 'https://drive.google.com/%'
           AND (l.status IS NULL OR l.status != 'cancelled')
           AND l.inspection_state = 'running' AND (l.lease_owner IS NULL OR l.lease_expires_at <= ?)
         UNION ALL
         SELECT l.id, l.updated_at, 2, 'first_pass'
         FROM links l
         WHERE ${FIRST_PASS_CLAIMABLE_SQL}
         UNION ALL
         SELECT l.id, l.updated_at, 3, 'held'
         FROM links l
         WHERE l.type = 'source' AND l.url LIKE 'https://drive.google.com/%'
           AND (l.status IS NULL OR l.status != 'cancelled')
           AND l.inspection_state = 'idle' AND l.last_completed_inspection_at IS NOT NULL
           AND EXISTS (SELECT 1 FROM ledger_entries le
                       WHERE le.source_link_id = l.id AND le.pending_metadata = 1)
         UNION ALL
         SELECT l.id, l.updated_at, 4, 'needs_new_price'
         FROM links l
         WHERE l.type = 'source' AND l.url LIKE 'https://drive.google.com/%'
           AND (l.status IS NULL OR l.status != 'cancelled')
           AND l.inspection_state = 'idle' AND l.last_completed_inspection_at IS NOT NULL
           AND l.billing_ok = 0
           AND NOT EXISTS (SELECT 1 FROM ledger_entries le
                           WHERE le.source_link_id = l.id AND (le.pending_metadata = 1 OR le.needs_review = 1))
           AND EXISTS (SELECT 1 FROM ledger_entries le
                       WHERE le.source_link_id = l.id AND le.pending_metadata = 0
                         AND le.needs_review = 0 AND le.excluded = 0)
           AND NOT EXISTS (SELECT 1 FROM quotes q
                           WHERE q.source_link_id = l.id AND q.status IN ('draft','issued'))
           AND COALESCE((
             SELECT CASE WHEN q2.status = 'paid' AND l.billing_unsettled = 1 THEN 'rebill' ELSE q2.status END
             FROM quotes q2
             WHERE q2.source_link_id = l.id AND q2.status != 'void'
             ORDER BY q2.issued_at DESC, q2.id DESC LIMIT 1
           ), '') IN ('', 'stale', 'rebill')
           AND COALESCE((
             SELECT MAX(q3.issued_at) FROM quotes q3
             WHERE q3.source_link_id = l.id AND q3.status != 'void'
           ), '') <= ?
       ) ORDER BY priority ASC, updated_at ASC, id ASC LIMIT 1`,
    )
    .bind(
      nowIso,
      stampHoursBefore(nowMs, QUOTE_REISSUE_COOLDOWN_HOURS),
    )
    .first<{ id: number; reason: CronClaimReason }>();
  return res ? { id: res.id, reason: res.reason } : null;
}

/** Resolves the single admin account — the audit actor for system events. */
export async function resolveAdminActor(
  d1: D1Database,
): Promise<{ id: number; email: string } | null> {
  const res = await d1
    .prepare("SELECT id, email FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")
    .first<{ id: number; email: string }>();
  return res ?? null;
}

/**
 * True when `sourceId` is in the exact state the Cron's `first_pass` tier claims
 * — the guard the submission/share kick must satisfy before it advances
 * (inspection-dispatch spec). Owned here beside `pickCronCandidate` so callers
 * get a predicate rather than raw SQL to assemble.
 */
export async function isFirstPassClaimable(d1: D1Database, sourceId: number): Promise<boolean> {
  const row = await d1
    .prepare(`SELECT l.id FROM links l WHERE l.id = ? AND ${FIRST_PASS_CLAIMABLE_SQL}`)
    .bind(sourceId)
    .first<{ id: number }>();
  return row !== null;
}
