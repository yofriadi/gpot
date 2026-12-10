/**
 * Billing core: quote lifecycle, payment recording, needs_review resolutions,
 * and customer billing visibility (billing spec: "Quote generation and single
 * active quote", "Payment recording and the billing gate", "Metering ledger",
 * "Customer billing visibility").
 *
 * Every atomic decision is a single conditional UPDATE — D1 has no
 * interactive transactions (design D1/D5).
 */

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { BatchItem } from "drizzle-orm/batch";
import { rateCards } from "../db/schema";
import {
  computeQuotePrice,
  parseItemBreakdown,
  PricingError,
  type RateCardPrices,
  type QuoteItemBreakdown,
  type PriceableEntry,
} from "./pricing";
import { googleCostReference, breakevenMonths, GOOGLE_COST_LABEL } from "./google-cost";
import { stamp, stampHoursBefore } from "./time";
import { deriveQuotationState } from "./quotation-state";
import { sourceSeparateBackupPanel } from "./separate-backup";

export class BillingError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "BillingError";
  }
}

const conflict = (m: string) => new BillingError(409, m);
const badRequest = (m: string) => new BillingError(400, m);
const notFound = (m: string) => new BillingError(404, m);

// ---------------------------------------------------------------------------
// Billing policy constants (add-automatic-quotation)
//
// These are CODE, not rate-card columns, because they are not prices. A rate
// card is an append-only record of what the customer was charged, and every
// column on it is an input to an amount — `bytes_bracket_1..3_gb` look like
// policy but ARE rate-card data, because moving a bracket bound changes what
// a quote costs, and an issued quote must keep reproducing its own amount
// from its own pinned version forever.
//
// The three constants below change no amount. They decide WHEN a price is
// computed and how often. Re-timing them must apply to every source at once
// (including sources already quoted), which is exactly what a version-pinned
// column cannot do: a source pinned to v4 would keep the old timing.
// ---------------------------------------------------------------------------

/**
 * Bounded wait for `pending_metadata` rows before pricing anyway.
 *
 * Anchored to the completed-pass CURSOR (`last_completed_inspection_at`,
 * which is the pass START time), never to the completion timestamp: a large
 * tree takes many chunked invocations, and anchoring to completion would
 * restart the hold on every pass and let a source with one permanently
 * pending row never get billed.
 */
export const QUOTATION_HOLD_HOURS = 24;

/**
 * Computes the UTC ISO-8601 instant when the 24-hour metadata hold expires,
 * given a SQLite UTC stamp (`YYYY-MM-DD HH:MM:SS`).
 */
export function holdBoundIso(lastCompletedInspectionAt: string | null): string | null {
  if (lastCompletedInspectionAt === null) return null;
  // "YYYY-MM-DD HH:MM:SS" is not ISO 8601 — normalize to an explicit UTC instant.
  const ms = Date.parse(lastCompletedInspectionAt.replace(" ", "T") + "Z");
  if (Number.isNaN(ms)) return null;
  return new Date(ms + QUOTATION_HOLD_HOURS * 3_600_000).toISOString();
}

/**
 * At most one automatic amount per source per window. A source whose ledger
 * keeps moving would otherwise be re-priced on every pass, presenting the
 * customer a new number before they could pay the previous one.
 */
export const QUOTE_REISSUE_COOLDOWN_HOURS = 24;

/**
 * How long a source stays claimable by cron for metadata polling (7 days).
 * Drive populates video metadata lazily but not indefinitely. This cutoff
 * stops Drive calls, not outstanding pricing: a suppressed replacement or
 * missing first quote can still issue the known subset through database-only
 * pricing. Unchanged issued/paid quotes are never repriced at the cutoff.
 */
export const QUOTATION_POLL_WINDOW_HOURS = 168;

/** Bound retries when the ledger or current card changes during pricing. */
export const MAX_PRICING_ATTEMPTS = 3;

export type QuoteOverride = "no_completed_pass" | "no_billable_entries" | "pending_metadata";
const OVERRIDES: QuoteOverride[] = ["no_completed_pass", "no_billable_entries", "pending_metadata"];

export interface BillingActor {
  id: number;
  email: string;
}

type DB = ReturnType<typeof drizzle>;

const BILLABLE = `pending_metadata = 0 AND needs_review = 0 AND excluded = 0`;

/** Raw D1 row shapes (snake_case) for `SELECT *` reads — NOT drizzle rows. */
interface RawQuote {
  id: number;
  source_link_id: number;
  rate_card_version: number;
  photo_count: number;
  video_count: number;
  bytes: number;
  amount_idr: number;
  fixed_fee_idr: number;
  items_idr: number;
  bytes_idr: number;
  status: string;
  created_at: string;
  issued_at: string | null;
  paid_at: string | null;
  overrides: string | null;
  item_breakdown_json: string | null;
  ledger_revision: number | null;
}
interface RawLedger {
  id: number;
  source_link_id: number;
  drive_file_id: string;
  file_name: string;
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
  revision: number;
}

function esc(value: string): string {
  return value.replace(/'/g, "''");
}

function auditInsert(
  d: DB,
  actorId: number,
  action: string,
  entityType: string,
  entityId: string | number | null,
  detail: Record<string, unknown>,
  onlyWhenChanged = false,
): BatchItem<"sqlite"> {
  const detailJson = esc(JSON.stringify(detail));
  // `null` means "use the rowid of the immediately preceding INSERT in this
  // D1 batch" (create paths where the id does not exist yet — the audit and
  // the INSERT share one transaction, so this is race-free).
  const entity = entityId === null ? "CAST(last_insert_rowid() AS TEXT)" : `'${esc(String(entityId))}'`;
  const body = onlyWhenChanged
    ? `SELECT ${actorId}, '${action}', '${entityType}', ${entity}, '${detailJson}' WHERE changes() > 0`
    : `VALUES (${actorId}, '${action}', '${entityType}', ${entity}, '${detailJson}')`;
  return d.run(
    sql.raw(
      `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail) ${body}`,
    ),
  ) as unknown as BatchItem<"sqlite">;
}

async function runBatch(d: DB, items: BatchItem<"sqlite">[]): Promise<unknown[]> {
  return [...(await d.batch(items as unknown as Parameters<typeof d.batch>[0]))];
}

/** Ledger aggregates used by the quote panel, review flow, and preconditions. */
export async function ledgerSummary(d1: D1Database, sourceId: number) {
  const row = await d1
    .prepare(
      `SELECT COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN pending_metadata = 1 THEN 1 ELSE 0 END), 0) AS pending,
        COALESCE(SUM(CASE WHEN needs_review = 1 THEN 1 ELSE 0 END), 0) AS needs_review,
        COALESCE(SUM(CASE WHEN excluded = 1 THEN 1 ELSE 0 END), 0) AS excluded,
        COALESCE(SUM(CASE WHEN ${BILLABLE} THEN 1 ELSE 0 END), 0) AS billable,
        COALESCE(SUM(CASE WHEN ${BILLABLE} AND mime LIKE 'image/%' THEN 1 ELSE 0 END), 0) AS photos,
        COALESCE(SUM(CASE WHEN ${BILLABLE} AND mime LIKE 'video/%' THEN 1 ELSE 0 END), 0) AS videos,
        COALESCE(SUM(CASE WHEN ${BILLABLE} THEN bytes ELSE 0 END), 0) AS bytes
      FROM ledger_entries WHERE source_link_id = ?`,
    )
    .bind(sourceId)
    .first<{
      total: number;
      pending: number;
      needs_review: number;
      excluded: number;
      billable: number;
      photos: number;
      videos: number;
      bytes: number;
    }>();
  return (
    row ?? {
      total: 0,
      pending: 0,
      needs_review: 0,
      excluded: 0,
      billable: 0,
      photos: 0,
      videos: 0,
      bytes: 0,
    }
  );
}

async function requireSource(d1: D1Database, sourceId: number) {
  const row = await d1.prepare("SELECT * FROM links WHERE id = ?").bind(sourceId).first();
  if (!row || (row as { type: string }).type !== "source") {
    throw notFound("Source link not found");
  }
  return row as {
    id: number;
    title: string;
    status: string;
    billing_ok: number;
    billing_unsettled: number;
    inspection_state: string;
    last_completed_inspection_at: string | null;
    failed_reason: string | null;
    folders_walked: number;
    lease_expires_at: string | null;
    cancelled_at: string | null;
    ledger_revision: number;
  };
}

/** Every rate-card column a price calculation needs, in D1 snake_case. */
interface RawRateCard {
  version: number;
  photo_bucket_1_idr: number;
  photo_bucket_2_idr: number;
  photo_bucket_3_idr: number;
  photo_bucket_4_idr: number | null;
  video_per_minute_idr: number;
  fixed_job_fee_idr: number;
  video_ceiling_per_gb_idr: number;
  bytes_free_gb: number;
  bytes_bracket_1_gb: number;
  bytes_bracket_2_gb: number;
  bytes_bracket_3_gb: number;
  bytes_rate_1_idr: number;
  bytes_rate_2_idr: number;
  bytes_rate_3_idr: number;
  bytes_rate_4_idr: number;
  created_at: string;
}

export async function currentRateCard(d1: D1Database) {
  const card = await d1
    .prepare("SELECT * FROM rate_cards ORDER BY version DESC LIMIT 1")
    .first<RawRateCard>();
  if (!card) throw new BillingError(500, "No rate card seeded");
  return card;
}

/**
 * The pinned card a quote was priced at. Every read of a quote's own version
 * goes through here (never `currentRateCard`): an issued quote must keep
 * reproducing its own amount from its own version forever, so substituting
 * the latest card would misexplain a frozen total.
 */
export async function rateCardAtVersion(d1: D1Database, version: number) {
  const card = await d1
    .prepare("SELECT * FROM rate_cards WHERE version = ?")
    .bind(version)
    .first<RawRateCard>();
  if (!card) throw new BillingError(500, `Pinned rate card version ${version} missing`);
  return card;
}

function cardPrices(card: Omit<RawRateCard, "version" | "created_at">): RateCardPrices {
  return {
    photoBucket1Idr: card.photo_bucket_1_idr,
    photoBucket2Idr: card.photo_bucket_2_idr,
    photoBucket3Idr: card.photo_bucket_3_idr,
    photoBucket4Idr: card.photo_bucket_4_idr ?? undefined,
    videoPerMinuteIdr: card.video_per_minute_idr,
    fixedJobFeeIdr: card.fixed_job_fee_idr ?? 0,
    videoCeilingPerGbIdr: card.video_ceiling_per_gb_idr ?? 0,
    bytesFreeGb: card.bytes_free_gb ?? 0,
    bytesBracket1Gb: card.bytes_bracket_1_gb ?? 30,
    bytesBracket2Gb: card.bytes_bracket_2_gb ?? 100,
    bytesBracket3Gb: card.bytes_bracket_3_gb ?? 400,
    bytesRate1Idr: card.bytes_rate_1_idr ?? 0,
    bytesRate2Idr: card.bytes_rate_2_idr ?? 0,
    bytesRate3Idr: card.bytes_rate_3_idr ?? 0,
    bytesRate4Idr: card.bytes_rate_4_idr ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Shared freeze path
//
// Every path that writes an amount — manual create, manual issue (recovery),
// and the automatic pass-completion issue — goes through these helpers, so
// the arithmetic and the freeze semantics exist once. Only the PREDICATES
// (who may write, and when) differ per path; the writes do not.
// ---------------------------------------------------------------------------

interface FrozenPrice {
  ledgerRevision: number;
  totals: ReturnType<typeof computeQuotePrice>["totals"];
  breakdown: QuoteItemBreakdown;
  breakdownJson: string;
}

interface PricingInputs {
  card: RawRateCard;
  ledgerRevision: number;
  pendingCount: number;
  rows: PriceableEntry[];
  skipPricing: boolean;
}

interface PricingSnapshot extends Omit<PricingInputs, "rows" | "skipPricing"> {
  price: FrozenPrice;
}

/** Read the revision, card, quantities, and eligibility in one D1 transaction. */
async function pricingInputs(
  d1: D1Database,
  sourceId: number,
  pinnedVersion?: number,
  backfill?: { id: number; entry: PriceableEntry },
  skipPricingSql = "0",
): Promise<PricingInputs> {
  const result = await d1.batch([
    d1.prepare(`SELECT ledger_revision, (${skipPricingSql}) AS skipPricing FROM links l WHERE l.id = ? AND l.type = 'source'`).bind(sourceId),
    pinnedVersion === undefined
      ? d1.prepare("SELECT * FROM rate_cards ORDER BY version DESC LIMIT 1")
      : d1.prepare("SELECT * FROM rate_cards WHERE version = ?").bind(pinnedVersion),
    d1.prepare(`SELECT id, mime, width, height, duration_ms AS durationMs, bytes,
      pending_metadata AS pendingMetadata, needs_review AS needsReview, excluded
      FROM ledger_entries WHERE source_link_id = ?`).bind(sourceId),
  ]);
  const source = result[0].results[0] as { ledger_revision: number; skipPricing: number } | undefined;
  const card = result[1].results[0] as unknown as RawRateCard | undefined;
  if (!source) throw notFound("Source link not found");
  if (!card) throw new BillingError(500, "Pricing rate card missing");
  const ledger = result[2].results as unknown as {
    id: number; mime: string; width: number | null; height: number | null;
    durationMs: number | null; bytes: number | null;
    pendingMetadata: number; needsReview: number; excluded: number;
  }[];
  const rows: PriceableEntry[] = ledger.flatMap((r) =>
    r.id !== backfill?.id && r.pendingMetadata === 0 && r.needsReview === 0 && r.excluded === 0 &&
    r.width !== null && r.height !== null &&
    (r.mime.startsWith("image/") || (r.mime.startsWith("video/") && r.durationMs !== null))
      ? [{ mime: r.mime, width: r.width, height: r.height, durationMs: r.durationMs, bytes: r.bytes }]
      : [],
  );
  if (backfill) rows.push(backfill.entry);
  return {
    card, rows, ledgerRevision: source.ledger_revision, skipPricing: source.skipPricing === 1,
    pendingCount: ledger.filter((r) => r.pendingMetadata === 1).length,
  };
}

function freezeInputs(inputs: PricingInputs): PricingSnapshot {
  const { totals, breakdown } = computeQuotePrice(inputs.rows, cardPrices(inputs.card));
  return {
    ...inputs,
    price: { ledgerRevision: inputs.ledgerRevision, totals, breakdown, breakdownJson: JSON.stringify(breakdown) },
  };
}

async function freezePrice(
  d1: D1Database, sourceId: number, pinnedVersion?: number,
  backfill?: { id: number; entry: PriceableEntry },
): Promise<PricingSnapshot> {
  return freezeInputs(await pricingInputs(d1, sourceId, pinnedVersion, backfill));
}

/** Stable across all statements of a pricing batch, until its final lease release. */
function snapshotGuardSql(
  sourceId: number,
  snapshot: Pick<PricingInputs, "card" | "ledgerRevision" | "pendingCount">,
  currentCard: boolean,
  leaseOwner?: string,
): string {
  return `EXISTS (SELECT 1 FROM links l WHERE l.id=${sourceId} AND l.type='source'
    AND l.ledger_revision=${snapshot.ledgerRevision}
    AND (SELECT COUNT(*) FROM ledger_entries le WHERE le.source_link_id=l.id AND le.pending_metadata=1)=${snapshot.pendingCount}
    ${currentCard ? `AND ${snapshot.card.version}=(SELECT MAX(version) FROM rate_cards)` : ""}
    ${leaseOwner ? `AND l.lease_owner='${esc(leaseOwner)}'` : ""})`;
}

function recoveryGuardSql(
  sourceId: number,
  snapshot: PricingSnapshot,
  granted: (name: QuoteOverride) => boolean,
  currentCard: boolean,
): string {
  return `${snapshotGuardSql(sourceId, snapshot, currentCard)} AND EXISTS (
    SELECT 1 FROM links l WHERE l.id=${sourceId} AND l.billing_ok=0
    ${granted("no_completed_pass") ? "" : "AND l.last_completed_inspection_at IS NOT NULL"}
    ${granted("pending_metadata") ? "" : "AND NOT EXISTS (SELECT 1 FROM ledger_entries le WHERE le.source_link_id=l.id AND le.pending_metadata=1)"}
    ${granted("no_billable_entries") ? "" : `AND EXISTS (SELECT 1 FROM ledger_entries le WHERE le.source_link_id=l.id AND ${BILLABLE})`})`;
}

/**
 * Capture the void set INSIDE the replacement transaction, before changing it.
 * The audit is also the exact set the next statement updates; a concurrent
 * recovery draft before this batch cannot make its IDs disagree with the void.
 */
function voidPriorQuotes(
  d: DB, actorId: number, sourceId: number, guard: string, reason: string, operationId: string,
): BatchItem<"sqlite">[] {
  return [
    d.run(sql.raw(`INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail)
      SELECT ${actorId}, 'quote.void', 'quote', '${sourceId}',
        json_object('sourceId', ${sourceId}, 'reason', '${esc(reason)}',
          'operationId', '${operationId}', 'voidedIds', json_group_array(id))
      FROM (SELECT id FROM quotes WHERE source_link_id=${sourceId}
        AND status IN ('draft','issued','stale') AND (${guard}) ORDER BY id)
      HAVING COUNT(*) > 0`)) as unknown as BatchItem<"sqlite">,
    d.run(sql.raw(`UPDATE quotes SET status='void'
      WHERE source_link_id=${sourceId} AND status IN ('draft','issued','stale') AND (${guard})
        AND id IN (SELECT value FROM json_each(${voidedIdsSql(sourceId, operationId)}))`)) as unknown as BatchItem<"sqlite">,
  ];
}

function voidedIdsSql(sourceId: number, operationId: string): string {
  return `COALESCE((SELECT json_extract(detail, '$.voidedIds') FROM audit_log
    WHERE action='quote.void' AND entity_type='quote' AND entity_id='${sourceId}'
      AND json_extract(detail, '$.operationId')='${operationId}' ORDER BY id DESC LIMIT 1), '[]')`;
}

/** Must immediately follow the replacement INSERT (changes/last_insert_rowid). */
function replacementAudit(
  d: DB, actorId: number, sourceId: number, action: "quote.issue" | "quote.create",
  detail: Record<string, unknown>, operationId: string,
): BatchItem<"sqlite"> {
  return d.run(sql.raw(`INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail)
    SELECT ${actorId}, '${action}', 'quote', CAST(last_insert_rowid() AS TEXT),
      json_set('${esc(JSON.stringify(detail))}', '$.voidedIds', json(${voidedIdsSql(sourceId, operationId)}))
    WHERE changes() > 0`)) as unknown as BatchItem<"sqlite">;
}

const FROZEN_COLUMNS = `photo_count, video_count, bytes, amount_idr, fixed_fee_idr,
  items_idr, bytes_idr, item_breakdown_json, ledger_revision`;

function frozenInsertValues(price: FrozenPrice): string {
  const t = price.totals;
  return `${t.photoCount}, ${t.videoCount}, ${t.bytes}, ${t.amountIdr}, ${t.fixedFeeIdr},
    ${t.itemsIdr}, ${t.bytesIdr}, '${esc(price.breakdownJson)}', ${price.ledgerRevision}`;
}

function frozenColumnsSql(price: FrozenPrice): string {
  const t = price.totals;
  return `photo_count=${t.photoCount}, video_count=${t.videoCount}, bytes=${t.bytes},
    amount_idr=${t.amountIdr}, fixed_fee_idr=${t.fixedFeeIdr}, items_idr=${t.itemsIdr},
    bytes_idr=${t.bytesIdr}, item_breakdown_json='${esc(price.breakdownJson)}',
    ledger_revision=${price.ledgerRevision}`;
}

function frozenColumnValues(price: FrozenPrice) {
  const t = price.totals;
  return {
    photoCount: t.photoCount, videoCount: t.videoCount, bytes: t.bytes,
    amountIdr: t.amountIdr, fixedFeeIdr: t.fixedFeeIdr, itemsIdr: t.itemsIdr, bytesIdr: t.bytesIdr,
    itemBreakdownJson: price.breakdownJson, ledgerRevision: price.ledgerRevision,
  };
}

function frozenAuditDetail(price: FrozenPrice): Record<string, unknown> {
  return { ...frozenColumnValues(price), itemBreakdownJson: undefined, itemBreakdown: price.breakdown };
}

/** NULL revisions are legacy baseline zero; retain their timestamp safety check. */
export function quoteCoversLedgerSql(quote: string, source: string, timestamp: string): string {
  return `COALESCE(${quote}.ledger_revision, 0) = ${source}.ledger_revision
    AND (${quote}.ledger_revision IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM ledger_entries le WHERE le.source_link_id=${source}.id
        AND le.pending_metadata=0 AND le.needs_review=0 AND le.excluded=0
        AND le.metered_at > ${timestamp}))`;
}

/** Same-second changes and billable removals also stale an active quote. */
export function staleOnLedgerGrowthSql(sourceId: number, guard = "1"): string {
  return `UPDATE quotes SET status='stale'
    WHERE source_link_id=${sourceId} AND status IN ('draft','issued') AND (${guard})
      AND EXISTS (SELECT 1 FROM links l WHERE l.id=${sourceId} AND (
        COALESCE(quotes.ledger_revision, 0) < l.ledger_revision OR (
          quotes.ledger_revision IS NULL AND EXISTS (SELECT 1 FROM ledger_entries le
            WHERE le.source_link_id=l.id AND le.pending_metadata=0 AND le.needs_review=0
              AND le.excluded=0 AND le.metered_at > COALESCE(quotes.issued_at, quotes.created_at)))))`;
}

export function staleOnLedgerGrowthBatch(
  d: DB, actorId: number, sourceId: number, route: string, guard = "1",
): BatchItem<"sqlite">[] {
  return [
    d.run(sql.raw(staleOnLedgerGrowthSql(sourceId, guard))) as unknown as BatchItem<"sqlite">,
    auditInsert(d, actorId, "quote.stale", "quote", sourceId,
      { sourceId, reason: `ledger change (${route})` }, true),
  ];
}

function paidCoverageSql(source: string): string {
  return `EXISTS (SELECT 1 FROM quotes q WHERE q.id=(
    SELECT qp.id FROM quotes qp WHERE qp.source_link_id=${source}.id AND qp.status='paid'
    ORDER BY (SELECT MAX(p.id) FROM payments p WHERE p.quote_id=qp.id) DESC,
      qp.paid_at DESC, qp.id DESC LIMIT 1
  ) AND ${quoteCoversLedgerSql("q", source, "COALESCE(q.paid_at, q.issued_at, q.created_at)")})`;
}

/** Append to EVERY ledger-write batch, not just to pass completion. */
export function ledgerInvalidationBatch(
  d: DB, actorId: number, sourceId: number, route: string, guard = "1",
): BatchItem<"sqlite">[] {
  return [
    ...staleOnLedgerGrowthBatch(d, actorId, sourceId, route, guard),
    d.run(sql.raw(`UPDATE links SET billing_ok=0, billing_unsettled=1, updated_at=datetime('now')
      WHERE id=${sourceId} AND billing_ok=1 AND (${guard})
        AND NOT (${paidCoverageSql("links")})`)) as unknown as BatchItem<"sqlite">,
    auditInsert(d, actorId, "gate.clear", "link", sourceId,
      { reason: `coverage violation (${route})` }, true),
  ];
}

// ---------------------------------------------------------------------------
// Automatic issuing (design D3): five predicates, one guarded SQL write
// ---------------------------------------------------------------------------

/** What caused an automatic issue attempt (the audit `trigger` detail). */
export type AutoIssueTrigger = "auto" | "hold_expiry" | "cooldown_release" | "pending_drain" | "review_complete";

/**
 * Discriminated outcome of an automatic issue attempt (task 2.6). Every
 * manual *error* is an automatic *no-op*: these labels exist for diagnosis
 * and reporting ONLY — the write decision is made entirely by the guarded
 * SQL below, never by reading this back.
 */
export type AutoIssueResult =
  | { result: "issued"; quoteId: number; amountIdr: number; unresolvedCount: number }
  | { result: "held"; pendingCount: number; holdBound: string }
  | { result: "held_review"; needsReviewCount: number }
  | { result: "suppressed:cooldown" }
  | { result: "noop:empty" }
  | { result: "noop:active_quote" }
  | { result: "noop:billing_ok" }
  | { result: "noop:not_inspected" }
  | { result: "noop:cancelled" }
  | { result: "retry:concurrent_change" }
  // The guarded batch already committed durably; only the post-commit
  // diagnostic read failed. Never fail an invocation that succeeded.
  | { result: "unknown:committed" };

export interface AutoIssueOptions {
  nowMs: number;
  actor: BillingActor;
  trigger: AutoIssueTrigger;
  leaseOwner?: string;
  /** Pass-start cursor installed by the enclosing completion transaction. */
  completedCursor?: string;
  /** Inspection accounts for every attempt, including retries. */
  onSubrequests?: (count: number) => void;
}

/**
 * Eligibility is evaluated after invalidation and cursor advancement, in SQL.
 * All-or-nothing rule: automatic quotation NEVER issues a partial quote while
 * any entry is still `pending_metadata` or `needs_review`.
 */
function autoIssueGuardSql(
  cooldownBoundIso: string,
  projection: { cursor?: string; projectInvalidation?: boolean } = {},
): string {
  const cursor = projection.cursor === undefined ? "l.last_completed_inspection_at" : `'${esc(projection.cursor)}'`;
  return `l.type='source' AND (l.status IS NULL OR l.status != 'cancelled')
    AND ${cursor} IS NOT NULL
    AND EXISTS (SELECT 1 FROM ledger_entries le WHERE le.source_link_id=l.id AND ${BILLABLE})
    AND NOT EXISTS (SELECT 1 FROM quotes q WHERE q.source_link_id=l.id AND q.status='issued'
      ${projection.projectInvalidation ? `AND ${quoteCoversLedgerSql("q", "l", "COALESCE(q.issued_at, q.created_at)")}` : ""})
    AND (l.billing_ok=0 ${projection.projectInvalidation ? `OR NOT (${paidCoverageSql("l")})` : ""})
    AND NOT EXISTS (SELECT 1 FROM ledger_entries le WHERE le.source_link_id=l.id AND le.pending_metadata=1)
    AND NOT EXISTS (SELECT 1 FROM ledger_entries le WHERE le.source_link_id=l.id AND le.needs_review=1)
    AND COALESCE((SELECT MAX(q.issued_at) FROM quotes q
      WHERE q.source_link_id=l.id AND q.status != 'void'), '') <= '${cooldownBoundIso}'`;
}

function autoIssueStatements(
  d: DB, sourceId: number, opts: AutoIssueOptions, snapshot: PricingSnapshot, guardSql: string,
 ): BatchItem<"sqlite">[] {
  const { card, price, pendingCount } = snapshot;
  const operationId = crypto.randomUUID();
  const nowIso = stamp(opts.nowMs);
  const eligibility = autoIssueGuardSql(
    stampHoursBefore(opts.nowMs, QUOTE_REISSUE_COOLDOWN_HOURS),
  );
  const guard = `${guardSql} AND EXISTS (SELECT 1 FROM links l WHERE l.id=${sourceId} AND ${eligibility})`;
  const trigger = opts.trigger === "hold_expiry" ? "pending_drain" : opts.trigger;
  return [
    ...voidPriorQuotes(d, opts.actor.id, sourceId, guard,
      `superseded by automatic issue (${trigger})`, operationId),
    d.all<{ id: number; amountIdr: number }>(sql.raw(`
      INSERT INTO quotes (source_link_id, rate_card_version, ${FROZEN_COLUMNS}, status, issued_at)
      SELECT ${sourceId}, ${card.version}, ${frozenInsertValues(price)}, 'issued', '${nowIso}'
      WHERE ${guard} RETURNING id, amount_idr AS amountIdr
    `)) as unknown as BatchItem<"sqlite">,
    replacementAudit(d, opts.actor.id, sourceId, "quote.issue", {
      trigger, sourceId, rateCardVersion: card.version, ...frozenAuditDetail(price),
      unresolvedCount: pendingCount,
    }, operationId),
  ];
}

export interface AutoIssuePlan {
  /** Put this check first; a failed attempt must leave ALL completion writes untouched. */
  check: BatchItem<"sqlite">;
  guardSql: string;
  items: BatchItem<"sqlite">[];
  insertIndex: number;
  label: (insertResult: unknown) => Promise<AutoIssueResult>;
}

/** One snapshot subrequest, one commit, and at most one diagnostic read. */
export async function planAutoIssue(
  d1: D1Database, sourceId: number, opts: AutoIssueOptions,
 ): Promise<AutoIssuePlan> {
  const d = drizzle(d1);
  opts.onSubrequests?.(1);
  // Project only the invalidation/cursor writes that precede automatic issue.
  // A skipped calculation is safe only while the same SQL no-op predicate still
  // holds INSIDE every completion statement; a concurrent void/payment is retried.
  const skipSql = `NOT (${autoIssueGuardSql(
    stampHoursBefore(opts.nowMs, QUOTE_REISSUE_COOLDOWN_HOURS),
    { cursor: opts.completedCursor, projectInvalidation: true },
  )})`;
  const inputs = await pricingInputs(d1, sourceId, undefined, undefined, skipSql);
  const snapshot = inputs.skipPricing ? null : freezeInputs(inputs);
  const guardSql = `${snapshotGuardSql(sourceId, inputs, true, opts.leaseOwner)}
    AND EXISTS (SELECT 1 FROM links l WHERE l.id=${sourceId} AND (l.status IS NULL OR l.status != 'cancelled')
      ${inputs.skipPricing ? `AND (${skipSql})` : ""})`;
  const check = d.get<{ matched: number; cancelled: number }>(sql.raw(`SELECT
    CASE WHEN ${guardSql} THEN 1 ELSE 0 END AS matched,
    EXISTS (SELECT 1 FROM links WHERE id=${sourceId} AND status='cancelled') AS cancelled`)) as unknown as BatchItem<"sqlite">;
  const items = snapshot ? autoIssueStatements(d, sourceId, opts, snapshot, guardSql) : [];
  const label = async (insertResult: unknown): Promise<AutoIssueResult> => {
    const inserted = (insertResult as { id: number; amountIdr: number }[] | undefined)?.[0];
    if (inserted) return {
      result: "issued", quoteId: inserted.id, amountIdr: inserted.amountIdr,
      unresolvedCount: inputs.pendingCount,
    };
    let r: {
      status: string | null; billingOk: number; cursor: string | null;
      billable: number; pending: number; needsReview: number; activeIssued: number;
    } | null;
    try {
      r = await d1.prepare(`SELECT l.status, l.billing_ok AS billingOk,
        l.last_completed_inspection_at AS cursor,
        (SELECT COUNT(*) FROM ledger_entries le WHERE le.source_link_id=l.id AND ${BILLABLE}) AS billable,
        (SELECT COUNT(*) FROM ledger_entries le WHERE le.source_link_id=l.id AND le.pending_metadata=1) AS pending,
        (SELECT COUNT(*) FROM ledger_entries le WHERE le.source_link_id=l.id AND le.needs_review=1) AS needsReview,
        (SELECT COUNT(*) FROM quotes q WHERE q.source_link_id=l.id AND q.status='issued') AS activeIssued
        FROM links l WHERE l.id=?`).bind(sourceId).first<{
          status: string | null; billingOk: number; cursor: string | null;
          billable: number; pending: number; needsReview: number; activeIssued: number;
        }>();
    } catch {
      // Diagnostic-only read AFTER the issue/invalidation batch committed;
      // the write outcome is already durable. Throwing here would 500 a
      // committed, quote-issuing pass and, in the metadata path, hold the
      // lease until its TTL because the release batch would never run.
      return { result: "unknown:committed" };
    } finally {
      // The attempt consumed a real D1 read whether or not it returned;
      // count it exactly once on both paths (RESERVE_METADATA_PASS assumes
      // this read is accounted, and the walk's page reserve must not be
      // inflated by a double count).
      opts.onSubrequests?.(1);
    }
    if (r?.status === "cancelled") return { result: "noop:cancelled" };
    if (!r || r.billable === 0) return { result: "noop:empty" };
    if (r.activeIssued > 0) return { result: "noop:active_quote" };
    if (r.billingOk === 1) return { result: "noop:billing_ok" };
    if (r.cursor === null) return { result: "noop:not_inspected" };
    if (r.pending > 0) return {
      result: "held", pendingCount: r.pending,
      holdBound: holdBoundIso(r.cursor) ?? "",
    };
    if (r.needsReview > 0) return {
      result: "held_review", needsReviewCount: r.needsReview,
    };
    return { result: "suppressed:cooldown" };
  };
  return { check, guardSql, items, insertIndex: snapshot ? 2 : -1, label };
}

/** Snapshot conflicts retry without voiding a quote or partially committing billing changes. */
export async function autoIssueQuote(
  d1: D1Database, sourceId: number, opts: AutoIssueOptions,
 ): Promise<AutoIssueResult> {
  const d = drizzle(d1);
  for (let attempt = 0; attempt < MAX_PRICING_ATTEMPTS; attempt += 1) {
    const plan = await planAutoIssue(d1, sourceId, opts);
    const batch = [plan.check, ...ledgerInvalidationBatch(d, opts.actor.id, sourceId, opts.trigger, plan.guardSql)];
    const issueOffset = batch.length;
    batch.push(...plan.items);
    const results = await runBatch(d, batch);
    opts.onSubrequests?.(1);
    if ((results[0] as { cancelled: number }).cancelled === 1) return { result: "noop:cancelled" };
    if ((results[0] as { matched: number }).matched === 1) {
      return plan.label(results[issueOffset + plan.insertIndex]);
    }
  }
  return { result: "retry:concurrent_change" };
}

// ---------------------------------------------------------------------------
// Quote lifecycle
// ---------------------------------------------------------------------------

/**
 * Creates the source's draft quote: preconditions (each overridable,
 * audit-logged), re-quote guard on billing_ok, totals frozen from billable
 * ledger rows pinned to the current rate-card version, and voiding of any
 * prior draft/issued/stale quote (single-active rule).
 */
export async function createQuote(
  d1: D1Database,
  sourceId: number,
  actor: BillingActor,
  overrideNames: unknown,
) {
  const d = drizzle(d1);
  const source = await requireSource(d1, sourceId);
  const overrides: QuoteOverride[] = [];
  if (overrideNames !== undefined && overrideNames !== null) {
    if (!Array.isArray(overrideNames)) throw badRequest("overrides must be an array");
    for (const o of overrideNames) {
      if (!OVERRIDES.includes(o as QuoteOverride)) throw badRequest(`Unknown override: ${o}`);
      overrides.push(o as QuoteOverride);
    }
  }

  // Re-quote guard: a paid, current source cannot be re-quoted (a new quote
  // would silently close the gate on unchanged content).
  if (source.billing_ok === 1) {
    throw conflict(
      "This source is billing_ok (paid and current) — re-quoting is rejected. Growth requires a new inspection, which clears the gate.",
    );
  }

  const summary = await ledgerSummary(d1, sourceId);

  if (source.last_completed_inspection_at === null && !overrides.includes("no_completed_pass")) {
    throw conflict("No completed inspection pass — inspect the source first (or override)");
  }
  if (summary.pending > 0 && !overrides.includes("pending_metadata")) {
    throw conflict(
      `${summary.pending} entries are pending metadata — wait for Drive to populate them or re-inspect (or override)`,
    );
  }
  if (summary.billable === 0 && !overrides.includes("no_billable_entries")) {
    throw conflict("No billable ledger entries to quote (or override)");
  }

  const snapshot = await freezePrice(d1, sourceId);
  const { card, price } = snapshot;
  const operationId = crypto.randomUUID();
  const guard = recoveryGuardSql(sourceId, snapshot, (name) => overrides.includes(name), true);
  const overrideSql = overrides.length > 0 ? `'${esc(JSON.stringify(overrides))}'` : "NULL";
  const batch: BatchItem<"sqlite">[] = [
    ...voidPriorQuotes(d, actor.id, sourceId, guard, "superseded by recovery draft", operationId),
    d.all<RawQuote>(sql.raw(`INSERT INTO quotes (source_link_id, rate_card_version,
      ${FROZEN_COLUMNS}, status, overrides)
      SELECT ${sourceId}, ${card.version}, ${frozenInsertValues(price)}, 'draft', ${overrideSql}
      WHERE ${guard} RETURNING *`)) as unknown as BatchItem<"sqlite">,
    replacementAudit(d, actor.id, sourceId, "quote.create", {
      sourceId, rateCardVersion: card.version, ...frozenAuditDetail(price), overrides,
      warnings: { needsReview: summary.needs_review, excluded: summary.excluded },
    }, operationId),
  ];
  let results: unknown[];
  try {
    results = await runBatch(d, batch);
  } catch (err) {
    if (/UNIQUE constraint/i.test(String((err as Error)?.message ?? err))) {
      throw conflict("Another active quote appeared concurrently — retry");
    }
    throw err;
  }
  const created = (results[2] as RawQuote[] | undefined)?.[0];
  if (!created) throw conflict("Pricing inputs or source state changed — retry");
  const quote = {
    id: created.id, sourceLinkId: sourceId, rateCardVersion: card.version,
    ...frozenColumnValues(price), status: "draft" as const, overrides: created.overrides,
    createdAt: created.created_at, issuedAt: created.issued_at, paidAt: created.paid_at,
  };
  return {
    quote,
    warnings: {
      needsReviewCount: summary.needs_review,
      excludedCount: summary.excluded,
      message:
        summary.needs_review + summary.excluded > 0
          ? `${summary.needs_review + summary.excluded} needs_review/excluded entries are excluded from this quote`
          : null,
    },
  };
}

/**
 * draft → issued: re-validates the billing_ok guard and pending entries, then
 * RECOMPUTES and freezes totals at the pinned rate-card version ("issue
 * freezes totals" — growth between drafting and issuing can never produce an
 * under-priced issued quote).
 */
export async function issueQuote(
  d1: D1Database,
  quoteId: number,
  actor: BillingActor,
  nowMs: number,
  overrideNames?: unknown,
) {
  const d = drizzle(d1);
  const quote = await d1.prepare("SELECT * FROM quotes WHERE id = ?").bind(quoteId).first();
  if (!quote) throw notFound("Quote not found");
  const q = quote as unknown as RawQuote;
  if (q.status !== "draft") throw conflict(`Only draft quotes can be issued (status: ${q.status})`);

  const overrides: QuoteOverride[] = [];
  if (overrideNames !== undefined && overrideNames !== null) {
    if (!Array.isArray(overrideNames)) throw badRequest("overrides must be an array");
    for (const o of overrideNames) {
      if (!OVERRIDES.includes(o as QuoteOverride)) throw badRequest(`Unknown override: ${o}`);
      overrides.push(o as QuoteOverride);
    }
  }

  const source = await requireSource(d1, q.source_link_id);
  if (source.billing_ok === 1) {
    throw conflict("This source became billing_ok after the draft — re-quoting is rejected");
  }
  const summary = await ledgerSummary(d1, q.source_link_id);

  // An override granted at creation is persisted on the quote row (no
  // audit-log replay), so issuing the draft honors it directly. Overrides may
  // also be passed explicitly at issue time.
  let createdOverrides: string[] = [];
  if (q.overrides) {
    try {
      const parsed = JSON.parse(q.overrides) as unknown;
      if (Array.isArray(parsed))
        createdOverrides = parsed.filter((x): x is string => typeof x === "string");
    } catch {
      /* ignore malformed overrides */
    }
  }
  const granted = (name: QuoteOverride) =>
    overrides.includes(name) || createdOverrides.includes(name);

  if (summary.pending > 0 && !granted("pending_metadata")) {
    throw conflict(
      `${summary.pending} entries are pending metadata since this draft — void it and create a fresh quote (or wait)`,
    );
  }
  // Re-check the remaining create-time preconditions at issue time too: the
  // ledger may have changed since the draft was created (e.g. the completed
  // pass cursor was reset by a URL edit, or every billable entry was excluded
  // through review resolutions).
  if (source.last_completed_inspection_at === null && !granted("no_completed_pass")) {
    throw conflict("No completed inspection pass — inspect the source first (or override)");
  }
  if (summary.billable === 0 && !granted("no_billable_entries")) {
    throw conflict("No billable ledger entries to quote (or override)");
  }

  // Recovery keeps its draft's pinned card; quantities and revision are re-frozen.
  const snapshot = await freezePrice(d1, q.source_link_id, q.rate_card_version);
  const { price } = snapshot;
  const totals = price.totals;
  const guard = recoveryGuardSql(q.source_link_id, snapshot, granted, false);

  const nowIso = stamp(nowMs);
  // Atomic issue-and-audit in one batch; the audit chains to the conditional
  // UPDATE via `changes() > 0`, so a concurrent state change leaves no orphan.
  const results = await runBatch(d, [
    d.run(
      sql.raw(
        `UPDATE quotes SET status='issued', issued_at='${nowIso}', ${frozenColumnsSql(price)}
         WHERE id=${quoteId} AND status='draft' AND (${guard})`,
      ),
    ) as unknown as BatchItem<"sqlite">,
    auditInsert(
      d,
      actor.id,
      "quote.issue",
      "quote",
      quoteId,
      {
        sourceId: q.source_link_id,
        ...frozenAuditDetail(price),
        // Overrides honored at issue time (explicit or persisted from the
        // draft's creation) — the spec requires every override audit-logged.
        overrides: {
          pendingMetadata: granted("pending_metadata") || undefined,
          noCompletedPass: granted("no_completed_pass") || undefined,
          noBillableEntries: granted("no_billable_entries") || undefined,
        },
      },
      true,
    ),
  ]);
  if (((results[0] as { meta?: { changes?: number } })?.meta?.changes ?? 0) !== 1) {
    throw conflict("Quote could not be issued (concurrent state change)");
  }
  return {
    ...q,
    status: "issued",
    issued_at: nowIso,
    photo_count: totals.photoCount,
    video_count: totals.videoCount,
    bytes: totals.bytes,
    amount_idr: totals.amountIdr,
    fixed_fee_idr: totals.fixedFeeIdr,
    items_idr: totals.itemsIdr,
    bytes_idr: totals.bytesIdr,
    item_breakdown_json: price.breakdownJson,
    ledger_revision: price.ledgerRevision,
  };
}

/** draft|issued|stale → void. */
export async function voidQuote(d1: D1Database, quoteId: number, actor: BillingActor) {
  const d = drizzle(d1);
  // Atomic void-and-audit in ONE batch: the audit chains to the conditional
  // UPDATE via `changes() > 0`, so a concurrent state change can never leave
  // a voided quote without its audit entry (or vice versa).
  const results = await runBatch(d, [
    d.run(
      sql.raw(
        `UPDATE quotes SET status='void' WHERE id=${quoteId} AND status IN ('draft','issued','stale')`,
      ),
    ) as unknown as BatchItem<"sqlite">,
    auditInsert(d, actor.id, "quote.void", "quote", quoteId, {}, true),
  ]);
  if (((results[0] as { meta?: { changes?: number } })?.meta?.changes ?? 0) !== 1) {
    throw conflict("Only draft, issued, or stale quotes can be voided");
  }
  return { id: quoteId, status: "void" };
}

// ---------------------------------------------------------------------------
// Payments + the gate
// ---------------------------------------------------------------------------

/**
 * Records a payment against the active quote. Acceptance is ONE conditional
 * UPDATE (`status='issued' AND amount_idr=?`); zero rows changed rejects.
 * An accepted payment sets billing_ok and clears billing_unsettled.
 */
export async function recordPayment(
  d1: D1Database,
  quoteId: number,
  amountIdr: unknown,
  note: unknown,
  actor: BillingActor,
  nowMs: number,
) {
  const d = drizzle(d1);
  if (typeof amountIdr !== "number" || !Number.isSafeInteger(amountIdr) || amountIdr < 0) {
    throw badRequest("amount_idr must be a non-negative safe integer");
  }
  let paymentNote: string | null = null;
  if (note !== undefined && note !== null && note !== "") {
    if (typeof note !== "string" || note.length > 500) throw badRequest("note must be ≤500 chars");
    paymentNote = note;
  }

  const quote = await d1.prepare("SELECT * FROM quotes WHERE id = ?").bind(quoteId).first();
  if (!quote) throw notFound("Quote not found");
  const q = quote as unknown as RawQuote;
  if (q.status === "stale") {
    throw conflict(
      "This quote is stale (the ledger grew after it was issued) — issue a fresh quote",
    );
  }
  if (q.status !== "issued") {
    throw conflict(`Only issued quotes are payable (status: ${q.status})`);
  }
  if (q.amount_idr !== amountIdr) {
    throw conflict(
      `Payment amount must equal the quote amount (Rp ${q.amount_idr.toLocaleString("id-ID")})`,
    );
  }

  const nowIso = stamp(nowMs);
  const noteSql = paymentNote === null ? "NULL" : `'${esc(paymentNote)}'`;
  // Atomic accept-and-record in ONE batch (D1 batch = single transaction):
  // each downstream statement runs only if the previous one changed a row, via
  // `WHERE changes() > 0` chaining. If the conditional accept UPDATE matched 0
  // rows (concurrent state change / stale quote / wrong amount), the whole
  // batch is a no-op and we reject — never a paid quote without its payment.
  const results = await runBatch(d, [
    // [0] accept the payment (single conditional UPDATE).
    d.run(
      sql.raw(
        `UPDATE quotes SET status='paid', paid_at='${nowIso}'
         WHERE id=${quoteId} AND status='issued' AND amount_idr=${amountIdr}
           AND EXISTS (SELECT 1 FROM links l WHERE l.id=quotes.source_link_id
             AND ${quoteCoversLedgerSql("quotes", "l", "COALESCE(quotes.issued_at, quotes.created_at)")})`,
      ),
    ) as unknown as BatchItem<"sqlite">,
    // [1] record the payment row only if the accept flipped a row.
    d.run(
      sql.raw(
        `INSERT INTO payments (quote_id, amount_idr, note, recorded_by, recorded_at)
         SELECT ${quoteId}, ${amountIdr}, ${noteSql}, ${actor.id}, '${nowIso}' WHERE changes() > 0`,
      ),
    ) as unknown as BatchItem<"sqlite">,
    // [2] open the gate only if the payment was recorded.
    d.run(
      sql.raw(
        `UPDATE links SET billing_ok=1, billing_unsettled=0, cancelled_at=NULL, updated_at=datetime('now')
         WHERE id=${q.source_link_id} AND changes() > 0`,
      ),
    ) as unknown as BatchItem<"sqlite">,
    // [3] audit the payment (chains to the gate update).
    auditInsert(
      d,
      actor.id,
      "payment.record",
      "payment",
      null,
      { quoteId, sourceId: q.source_link_id, amountIdr, note: paymentNote },
      true,
    ),
    // [4] audit the gate transition (chains to the payment audit).
    auditInsert(d, actor.id, "gate.set", "link", q.source_link_id, { quoteId, amountIdr }, true),
  ]);
  if (((results[0] as { meta?: { changes?: number } })?.meta?.changes ?? 0) !== 1) {
    throw conflict("Payment rejected: the quote changed concurrently");
  }
  return { quoteId, amountIdr, paidAt: nowIso, sourceLinkId: q.source_link_id };
}

/** The recorded_at of the most recent accepted payment for a source (null if none). */
export async function lastPaymentAt(d1: D1Database, sourceId: number): Promise<string | null> {
  const res = await d1
    .prepare(
      `SELECT MAX(p.recorded_at) AS at FROM payments p
       JOIN quotes q ON q.id = p.quote_id
       WHERE q.source_link_id = ? AND q.status = 'paid'`,
    )
    .bind(sourceId)
    .first<{ at: string | null }>();
  return res?.at ?? null;
}

// ---------------------------------------------------------------------------
// Rate card
// ---------------------------------------------------------------------------

export async function createRateCardVersion(
  d1: D1Database,
  values: {
    photo_bucket_1_idr: unknown;
    photo_bucket_2_idr: unknown;
    photo_bucket_3_idr: unknown;
    photo_bucket_4_idr?: unknown;
    video_per_minute_idr: unknown;
    video_ceiling_per_gb_idr?: unknown;
    fixed_job_fee_idr?: unknown;
    bytes_free_gb?: unknown;
    bytes_bracket_1_gb?: unknown;
    bytes_bracket_2_gb?: unknown;
    bytes_bracket_3_gb?: unknown;
    bytes_rate_1_idr?: unknown;
    bytes_rate_2_idr?: unknown;
    bytes_rate_3_idr?: unknown;
    bytes_rate_4_idr?: unknown;
  },
  actor: BillingActor,
) {
  const d = drizzle(d1);
  const parsed: Record<string, number> = {};
  for (const key of [
    "photo_bucket_1_idr",
    "photo_bucket_2_idr",
    "photo_bucket_3_idr",
    "video_per_minute_idr",
    "video_ceiling_per_gb_idr",
  ] as const) {
    const v = values[key];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 1_000_000_000) {
      throw badRequest(`${key} must be a non-negative integer`);
    }
    parsed[key] = v;
  }
  const is4Tier = values.photo_bucket_4_idr !== undefined && values.photo_bucket_4_idr !== null;
  if (is4Tier) {
    const p4 = values.photo_bucket_4_idr;
    if (typeof p4 !== "number" || !Number.isInteger(p4) || p4 < 0 || p4 > 1_000_000_000) {
      throw badRequest("photo_bucket_4_idr must be a non-negative integer");
    }
    parsed.photo_bucket_4_idr = p4;
    // Clean-room: 4-tier cards reject fixed fees and storage rates to prevent silent ignoring
    const hasFeeOrBytes = (
      (values.fixed_job_fee_idr !== undefined && values.fixed_job_fee_idr !== null && Number(values.fixed_job_fee_idr) > 0) ||
      (values.bytes_free_gb !== undefined && values.bytes_free_gb !== null && Number(values.bytes_free_gb) > 0) ||
      (values.bytes_rate_1_idr !== undefined && values.bytes_rate_1_idr !== null && Number(values.bytes_rate_1_idr) > 0) ||
      (values.bytes_rate_2_idr !== undefined && values.bytes_rate_2_idr !== null && Number(values.bytes_rate_2_idr) > 0) ||
      (values.bytes_rate_3_idr !== undefined && values.bytes_rate_3_idr !== null && Number(values.bytes_rate_3_idr) > 0) ||
      (values.bytes_rate_4_idr !== undefined && values.bytes_rate_4_idr !== null && Number(values.bytes_rate_4_idr) > 0) ||
      (values.bytes_bracket_1_gb !== undefined && values.bytes_bracket_1_gb !== null && values.bytes_bracket_1_gb !== 30) ||
      (values.bytes_bracket_2_gb !== undefined && values.bytes_bracket_2_gb !== null && values.bytes_bracket_2_gb !== 100) ||
      (values.bytes_bracket_3_gb !== undefined && values.bytes_bracket_3_gb !== null && values.bytes_bracket_3_gb !== 400)
    );
    if (hasFeeOrBytes) {
      throw badRequest("4-tier rate cards do not accept fixed fees or storage bracket configuration");
    }
  }
  for (const key of [
    "fixed_job_fee_idr",
    "bytes_free_gb",
    "bytes_rate_1_idr",
    "bytes_rate_2_idr",
    "bytes_rate_3_idr",
    "bytes_rate_4_idr",
  ] as const) {
    const v = values[key];
    if (v === undefined || v === null) {
      if (!is4Tier) {
        throw badRequest(`${key} must be a non-negative integer`);
      }
      parsed[key] = 0;
      continue;
    }
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 1_000_000_000) {
      throw badRequest(`${key} must be a non-negative integer`);
    }
    parsed[key] = v;
  }
  for (const key of ["bytes_bracket_1_gb", "bytes_bracket_2_gb", "bytes_bracket_3_gb"] as const) {
    const v = values[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 1_000_000_000) {
      throw badRequest(`${key} must be a non-negative integer`);
    }
    parsed[key] = v;
  }
  const bracket1 = parsed.bytes_bracket_1_gb ?? 30;
  const bracket2 = parsed.bytes_bracket_2_gb ?? 100;
  const bracket3 = parsed.bytes_bracket_3_gb ?? 400;
  if (bracket1 > bracket2 || bracket2 > bracket3) {
    throw badRequest("bytes bracket bounds must be non-decreasing");
  }
  parsed.bytes_bracket_1_gb = bracket1;
  parsed.bytes_bracket_2_gb = bracket2;
  parsed.bytes_bracket_3_gb = bracket3;
  const results = await runBatch(d, [
    d
      .insert(rateCards)
      .values({
        photoBucket1Idr: parsed.photo_bucket_1_idr,
        photoBucket2Idr: parsed.photo_bucket_2_idr,
        photoBucket3Idr: parsed.photo_bucket_3_idr,
        photoBucket4Idr: parsed.photo_bucket_4_idr ?? null,
        videoPerMinuteIdr: parsed.video_per_minute_idr,
        fixedJobFeeIdr: parsed.fixed_job_fee_idr,
        videoCeilingPerGbIdr: parsed.video_ceiling_per_gb_idr,
        bytesFreeGb: parsed.bytes_free_gb,
        bytesBracket1Gb: parsed.bytes_bracket_1_gb,
        bytesBracket2Gb: parsed.bytes_bracket_2_gb,
        bytesBracket3Gb: parsed.bytes_bracket_3_gb,
        bytesRate1Idr: parsed.bytes_rate_1_idr,
        bytesRate2Idr: parsed.bytes_rate_2_idr,
        bytesRate3Idr: parsed.bytes_rate_3_idr,
        bytesRate4Idr: parsed.bytes_rate_4_idr,
        createdBy: actor.id,
      })
      .returning() as unknown as BatchItem<"sqlite">,
    auditInsert(d, actor.id, "rate_card.create", "rate_card", null, parsed),
  ]);
  const rows = results[0] as (typeof rateCards.$inferSelect)[] | undefined;
  const created = rows?.[0];
  if (!created) throw new BillingError(500, "Failed to create rate card version");
  return created;
}

// ---------------------------------------------------------------------------
// needs_review resolutions (enumerated: exclude | backfill)
// ---------------------------------------------------------------------------

export async function resolveLedgerEntry(
  d1: D1Database,
  entryId: number,
  resolution: unknown,
  attrs: { width?: unknown; height?: unknown; duration_ms?: unknown },
  actor: BillingActor,
  nowMs: number,
) {
  const d = drizzle(d1);
  const entry = await d1.prepare("SELECT * FROM ledger_entries WHERE id = ?").bind(entryId).first();
  if (!entry) throw notFound("Ledger entry not found");
  const e = entry as unknown as RawLedger;
  if (e.needs_review !== 1) {
    throw conflict("Only needs_review entries can be resolved");
  }

  const nowIso = stamp(nowMs);
  if (resolution === "exclude") {
    // Mark non-billable; never billed; NEVER refreshes metered_at.
    const res = await runBatch(d, [
      d.all<{ id: number }>(
        sql.raw(
          `UPDATE ledger_entries SET needs_review=0, pending_metadata=0, excluded=1 WHERE id=${entryId} AND needs_review=1 AND revision=${e.revision} RETURNING id`,
        ),
      ) as unknown as BatchItem<"sqlite">,
      auditInsert(
        d,
        actor.id,
        "review.resolve",
        "ledger_entry",
        entryId,
        { resolution: "exclude" },
        true,
      ),
    ]);
    if ((res[0] as { id: number }[]).length !== 1) {
      throw conflict("Entry was already resolved or modified");
    }
    return { id: entryId, resolution: "exclude" as const, sourceLinkId: e.source_link_id };
  }

  if (resolution === "backfill") {
    // Backfill is available ONLY for image/* or video/* mimes.
    if (!e.mime.startsWith("image/") && !e.mime.startsWith("video/")) {
      throw badRequest(
        "Backfill is only available for image/* or video/* entries — non-media entries can only be excluded",
      );
    }
    const int = (v: unknown, label: string): number => {
      if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) {
        throw badRequest(`${label} must be a positive safe integer`);
      }
      return v;
    };
    const width = int(attrs.width, "width");
    const height = int(attrs.height, "height");
    const duration = e.mime.startsWith("video/") ? int(attrs.duration_ms, "duration_ms") : null;
    // Validate the proposed BILLABLE subset, including aggregate frozen detail,
    // before altering this row. Fence that validation against ledger/card races.
    let snapshot: PricingSnapshot;
    try {
      snapshot = await freezePrice(d1, e.source_link_id, undefined, {
        id: entryId, entry: { mime: e.mime, bytes: e.bytes, width, height, durationMs: duration },
      });
    } catch (err) {
      if (err instanceof PricingError) throw badRequest(`Backfill cannot be priced: ${err.message}`);
      throw err;
    }

    // Becomes billable → metered_at refreshes.
    const res = await runBatch(d, [
      d.all<{ id: number }>(
        sql.raw(`
          UPDATE ledger_entries SET needs_review=0, excluded=0, pending_metadata=0,
            width=${width}, height=${height}, duration_ms=${duration === null ? "NULL" : duration},
            metered_at='${nowIso}'
          WHERE id=${entryId} AND needs_review=1 AND revision=${e.revision}
            AND (${snapshotGuardSql(e.source_link_id, snapshot, true)}) RETURNING id
        `),
      ) as unknown as BatchItem<"sqlite">,
      auditInsert(
        d,
        actor.id,
        "review.resolve",
        "ledger_entry",
        entryId,
        {
          resolution: "backfill",
          width,
          height,
          durationMs: duration,
        },
        true,
      ),
      // Both unpaid quotes and already-paid coverage change atomically with backfill.
      ...ledgerInvalidationBatch(d, actor.id, e.source_link_id, "review backfill"),
    ]);
    if ((res[0] as { id: number }[]).length !== 1) {
      throw conflict("Entry was already resolved or modified");
    }
    return { id: entryId, resolution: "backfill" as const, sourceLinkId: e.source_link_id };
  }

  throw badRequest("resolution must be 'exclude' or 'backfill'");
}

// ---------------------------------------------------------------------------
// Panels
// ---------------------------------------------------------------------------

export function formatIdr(amount: number): string {
  return `Rp ${amount.toLocaleString("id-ID")}`;
}

/**
 * Admin quote panel payload (camelCase for the React layer): source + ledger
 * summary + quotes + rate card + payment history + the Google One tiered
 * reference with break-even months.
 *
 * Reference resolution rule: active issued → latest non-void published quote
 * → live ledger summary bytes. Never-issued recovery rows are not published.
 * references use the quote's FROZEN billable bytes and amount (stale-quote
 * views never drift when the ledger grows); a live-ledger reference (no
 * quote exists) has no service amount, so no break-even is computed.
 */
export async function sourceBillingPanel(d1: D1Database, sourceId: number) {
  const source = await requireSource(d1, sourceId);
  const summary = await ledgerSummary(d1, sourceId);
  const quoteRows = await d1
    .prepare(
      `SELECT * FROM quotes WHERE source_link_id = ? ORDER BY id DESC`,
    )
    .bind(sourceId)
    .all();
  const all = (quoteRows.results as unknown as RawQuote[]).map((q) => ({
    id: q.id,
    sourceLinkId: q.source_link_id,
    rateCardVersion: q.rate_card_version,
    photoCount: q.photo_count,
    videoCount: q.video_count,
    bytes: q.bytes,
    amountIdr: q.amount_idr,
    fixedFeeIdr: q.fixed_fee_idr,
    itemsIdr: q.items_idr,
    bytesIdr: q.bytes_idr,
    status: q.status,
    createdAt: q.created_at,
    issuedAt: q.issued_at,
    paidAt: q.paid_at,
    // Parsed + validated (null for pre-change rows) — the follow-on view
    // renders item detail ONLY from this, never recomputed from the ledger.
    itemBreakdown: parseItemBreakdown(q.item_breakdown_json),
  }));
  // Keep legacy recovery controls reachable in cached clients. The new UI filters
  // drafts itself; quotation state, pricing cards and Google references never use them.
  const active = all.find((r) => r.status === "issued" || r.status === "draft") ?? null;
  const published = all.filter((r) => r.status !== "draft" && r.issuedAt !== null);
  const issued = published.filter((r) => r.status !== "void")
    .sort((a, b) => (b.issuedAt ?? "").localeCompare(a.issuedAt ?? ""));
  const latestIssued = issued[0] ?? null;
  const latestNonVoid = published.find((r) => r.status !== "void") ?? null;
  const referenceQuote = published.find((r) => r.status === "issued") ?? latestNonVoid;
  // Task 5.1: a reference quote PINS the card version it was priced
  // against — the panel must render THOSE unit prices (a v3-pinned quote
  // on a v4 world reproduces its own frozen bytes_idr), falling back to
  // the current card only when the source has never been quoted. The
  // `rateCard.version` below is the version actually rendered.
  const card = referenceQuote
    ? await rateCardAtVersion(d1, referenceQuote.rateCardVersion)
    : await currentRateCard(d1);
  // One lookup regardless of history length, and one bound parameter (D1's
  // parameter limit must not turn large histories into another request loop).
  const versions = [...new Set(published.filter((q) => q.itemBreakdown?.v !== 2)
    .map((q) => q.rateCardVersion))].filter((v) => v !== card.version);
  const historical = versions.length === 0 ? [] : (await d1.prepare(
    "SELECT * FROM rate_cards WHERE version IN (SELECT value FROM json_each(?))",
  ).bind(JSON.stringify(versions)).all<RawRateCard>()).results;
  const cards = new Map([card, ...historical].map((pinned) => [pinned.version, pinned]));
  const referenceBytes = referenceQuote ? referenceQuote.bytes : summary.bytes;
  const referenceAmount = referenceQuote ? referenceQuote.amountIdr : null;
  const reference = googleCostReference(referenceBytes);
  const breakeven = breakevenMonths(referenceAmount, reference.monthlyIdr);
  const paymentRows = await d1
    .prepare(
      `SELECT p.* FROM payments p JOIN quotes q ON q.id = p.quote_id
       WHERE q.source_link_id = ? ORDER BY p.id DESC`,
    )
    .bind(sourceId)
    .all<{
      id: number;
      quote_id: number;
      amount_idr: number;
      note: string | null;
      recorded_by: number;
      recorded_at: string;
    }>();
  const paymentSessionRows = await d1
    .prepare(
      `SELECT id, quote_id, provider, provider_payment_id, order_id, amount_idr,
              fee_idr, net_amount_idr, payment_method, status, expires_at,
              paid_at, settled_at, created_at
       FROM payment_sessions
       WHERE source_link_id = ? ORDER BY id DESC LIMIT 20`,
    )
    .bind(sourceId)
    .all<{
      id: number;
      quote_id: number;
      provider: string;
      provider_payment_id: string;
      order_id: string;
      amount_idr: number;
      fee_idr: number | null;
      net_amount_idr: number | null;
      payment_method: string | null;
      status: string;
      expires_at: string;
      paid_at: string | null;
      settled_at: string | null;
      created_at: string;
    }>();
  // Unresolved-entry count frozen into the reference quote's `quote.issue`
  // audit detail (the automatic path records it; recovery issues do not, so
  // null there). Diagnosis only — never a write predicate.
  let unresolvedAtIssue: number | null = null;
  if (referenceQuote) {
    const issueAudit = await d1
      .prepare(
        `SELECT detail FROM audit_log WHERE action='quote.issue' AND entity_type='quote' AND entity_id = ?
         ORDER BY id DESC LIMIT 1`,
      )
      .bind(String(referenceQuote.id))
      .first<{ detail: string }>();
    if (issueAudit) {
      try {
        unresolvedAtIssue =
          (JSON.parse(issueAudit.detail) as { unresolvedCount?: number }).unresolvedCount ?? null;
      } catch {
        // malformed detail — leave null, render nothing rather than wrong
      }
    }
  }
  // Hold bound: the completed-pass cursor + QUOTATION_HOLD_HOURS — when
  // remaining unresolved videos graduate to admin review instead of partial-quoting.
  const quotationState = deriveQuotationState({
    sourceStatus: source.status,
    billingOk: source.billing_ok === 1,
    billingUnsettled: source.billing_unsettled === 1,
    hasCompletedInspection: source.last_completed_inspection_at !== null,
    activeIssued: active?.status === "issued",
    latestStatus: latestNonVoid?.status ?? null,
    pending: summary.pending,
    needsReview: summary.needs_review,
    billable: summary.billable,
  });
  const holdBound = quotationState === "holding" ? holdBoundIso(source.last_completed_inspection_at) : null;
  // Separate backup orders can only exist for a source with at least one paid
  // base quote; skip the extra D1 reads entirely for never-paid sources.
  const separateBackup = all.some((q) => q.status === "paid")
    ? await sourceSeparateBackupPanel(d1, sourceId)
    : {
        activeOrder: null,
        orders: [],
        preview: null,
        downloadQuota: null,
        downloadRequests: [],
        paymentSessions: [],
      };
  return {
    source: {
      id: source.id,
      title: source.title,
      status: source.status,
      billingOk: source.billing_ok === 1,
      billingUnsettled: source.billing_unsettled === 1,
      inspectionState: source.inspection_state,
      failedReason: source.failed_reason,
      foldersWalked: source.folders_walked,
      lastCompletedInspectionAt: source.last_completed_inspection_at,
    },
    ledger: {
      total: summary.total,
      pending: summary.pending,
      needsReview: summary.needs_review,
      excluded: summary.excluded,
      billable: summary.billable,
      photos: summary.photos,
      videos: summary.videos,
      bytes: summary.bytes,
    },
    // Task 5.2: the derived quotation state plus its timing context.
    quotation: {
      state: quotationState,
      holdBound,
      unresolvedAtIssue,
    },
    rateCard: {
      version: card.version,
      ...cardPrices(card),
      createdAt: card.created_at,
    },
    pinnedRateCards: [...cards.values()].map((pinned) => ({
      version: pinned.version,
      ...cardPrices(pinned),
      createdAt: pinned.created_at,
    })),
    // Google One tiered reference, display-only. `sourceKind` tells the UI
    // which inputs resolved it ("quote" → frozen bytes/amount + break-even;
    // "ledger" → live bytes, no service amount, never a break-even).
    googleReference: {
      sourceKind: referenceQuote ? ("quote" as const) : ("ledger" as const),
      bytes: referenceBytes,
      amountIdr: referenceAmount,
      monthlyIdr: reference.monthlyIdr,
      tierLabel: reference.label,
      breakevenMonths: breakeven,
      label: GOOGLE_COST_LABEL,
    },
    quotes: all,
    activeQuote: active,
    latestIssuedQuote: latestIssued,
    payments: paymentRows.results.map((p) => ({
      id: p.id,
      quoteId: p.quote_id,
      amountIdr: p.amount_idr,
      note: p.note,
      recordedBy: p.recorded_by,
      recordedAt: p.recorded_at,
    })),
    paymentSessions: paymentSessionRows.results.map((s) => ({
      id: s.id,
      quoteId: s.quote_id,
      provider: s.provider,
      providerPaymentId: s.provider_payment_id,
      orderId: s.order_id,
      amountIdr: s.amount_idr,
      feeIdr: s.fee_idr,
      netAmountIdr: s.net_amount_idr,
      paymentMethod: s.payment_method,
      status: s.status as "pending" | "completed" | "completed_unapplied" | "failed" | "expired",
      expiresAt: s.expires_at,
      paidAt: s.paid_at,
      settledAt: s.settled_at,
      createdAt: s.created_at,
    })),
    separateBackup: {
      activeOrder: separateBackup.activeOrder,
      orders: separateBackup.orders,
      preview: separateBackup.preview,
      downloadQuota: separateBackup.downloadQuota,
      downloadRequests: separateBackup.downloadRequests,
    },
    separateBackupPaymentSessions: separateBackup.paymentSessions,
    warnings: {
      needsReview: summary.needs_review,
      excluded: summary.excluded,
      pending: summary.pending,
    },
  };
}

export type CustomerBillingState = "not_quoted_yet" | "unpaid" | "awaiting_updated_quote" | "paid";

/** Derives the four-state customer payment visibility for one source. */
export function deriveBillingState(
  latestNonVoid: { status: string } | null,
  billingUnsettled: boolean,
): CustomerBillingState {
  if (!latestNonVoid) return "not_quoted_yet";
  if (latestNonVoid.status === "issued") return "unpaid";
  if (latestNonVoid.status === "stale") return "awaiting_updated_quote";
  if (latestNonVoid.status === "paid") return billingUnsettled ? "awaiting_updated_quote" : "paid";
  return "not_quoted_yet"; // draft only — nothing issued yet
}

/**
 * Customer-scoped billing entries (no source URLs, no admin detail).
 * Hard-scoped to the session customer id.
 */
export async function customerBillingEntries(d1: D1Database, customerId: number) {
  const sources = await d1
    .prepare(
      `SELECT id, title, billing_unsettled FROM links
       WHERE type='source' AND customer_id = ? AND status != 'cancelled'
       ORDER BY created_at DESC, id DESC`,
    )
    .bind(customerId)
    .all<{ id: number; title: string; billing_unsettled: number }>();
  if (sources.results.length === 0) return [];

  const ids = sources.results.map((s) => s.id);
  // Chunk the IN-lists: this D1 runtime caps a prepared statement at 100
  // bound params, so one unchunked IN per source would 500 past ~90 sources.
  const CHUNK = 90;
  const countsResults: { source_link_id: number; photos: number; videos: number }[] = [];
  const quoteResults: {
    source_link_id: number;
    status: string;
    amount_idr: number;
    issued_at: string;
  }[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const marks = chunk.map(() => "?").join(",");
    const counts = await d1
      .prepare(
        `SELECT source_link_id,
          COALESCE(SUM(CASE WHEN ${BILLABLE} AND mime LIKE 'image/%' THEN 1 ELSE 0 END), 0) AS photos,
          COALESCE(SUM(CASE WHEN ${BILLABLE} AND mime LIKE 'video/%' THEN 1 ELSE 0 END), 0) AS videos
        FROM ledger_entries WHERE source_link_id IN (${marks}) GROUP BY source_link_id`,
      )
      .bind(...chunk)
      .all<{ source_link_id: number; photos: number; videos: number }>();
    countsResults.push(...counts.results);
    const quoteRows = await d1
      .prepare(
        `SELECT source_link_id, status, amount_idr, issued_at FROM quotes
         WHERE source_link_id IN (${marks}) AND status != 'void' AND issued_at IS NOT NULL
         ORDER BY issued_at DESC, id DESC`,
      )
      .bind(...chunk)
      .all<{ source_link_id: number; status: string; amount_idr: number; issued_at: string }>();
    quoteResults.push(...quoteRows.results);
  }

  const countsBySource = new Map(countsResults.map((c) => [c.source_link_id, c]));
  const latestBySource = new Map<number, { status: string; amount_idr: number }>();
  for (const q of quoteResults) {
    if (!latestBySource.has(q.source_link_id)) {
      latestBySource.set(q.source_link_id, { status: q.status, amount_idr: q.amount_idr });
    }
  }

  return sources.results.map((s) => {
    const latest = latestBySource.get(s.id) ?? null;
    return {
      sourceId: s.id,
      title: s.title,
      photoCount: countsBySource.get(s.id)?.photos ?? 0,
      videoCount: countsBySource.get(s.id)?.videos ?? 0,
      latestIssuedAmountIdr: latest?.amount_idr ?? null,
      state: deriveBillingState(latest, s.billing_unsettled === 1),
    };
  });
}
