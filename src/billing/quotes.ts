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
import { quotes, rateCards } from "../db/schema";
import { computeQuoteTotals, type RateCardPrices } from "./pricing";
import { googleCostReference, breakevenMonths, GOOGLE_COST_LABEL } from "./google-cost";
import { stamp } from "./inspection";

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
  const entity =
    entityId === null ? "CAST(last_insert_rowid() AS TEXT)" : esc(String(entityId));
  const body = onlyWhenChanged
    ? `SELECT ${actorId}, '${action}', '${entityType}', ${entity}, '${detailJson}' WHERE changes() > 0`
    : `VALUES (${actorId}, '${action}', '${entityType}', ${entity}, '${detailJson}')`;
  return d.run(
    sql.raw(`INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail) ${body}`),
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
    row ?? { total: 0, pending: 0, needs_review: 0, excluded: 0, billable: 0, photos: 0, videos: 0, bytes: 0 }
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
  };
}

export async function currentRateCard(d1: D1Database) {
  const card = await d1
    .prepare("SELECT * FROM rate_cards ORDER BY version DESC LIMIT 1")
    .first<{
      version: number;
      photo_bucket_1_idr: number;
      photo_bucket_2_idr: number;
      photo_bucket_3_idr: number;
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
    }>();
  if (!card) throw new BillingError(500, "No rate card seeded");
  return card;
}

function cardPrices(card: {
  photo_bucket_1_idr: number;
  photo_bucket_2_idr: number;
  photo_bucket_3_idr: number;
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
}): RateCardPrices {
  return {
    photoBucket1Idr: card.photo_bucket_1_idr,
    photoBucket2Idr: card.photo_bucket_2_idr,
    photoBucket3Idr: card.photo_bucket_3_idr,
    videoPerMinuteIdr: card.video_per_minute_idr,
    fixedJobFeeIdr: card.fixed_job_fee_idr,
    videoCeilingPerGbIdr: card.video_ceiling_per_gb_idr,
    bytesFreeGb: card.bytes_free_gb,
    bytesBracket1Gb: card.bytes_bracket_1_gb,
    bytesBracket2Gb: card.bytes_bracket_2_gb,
    bytesBracket3Gb: card.bytes_bracket_3_gb,
    bytesRate1Idr: card.bytes_rate_1_idr,
    bytesRate2Idr: card.bytes_rate_2_idr,
    bytesRate3Idr: card.bytes_rate_3_idr,
    bytesRate4Idr: card.bytes_rate_4_idr,
  };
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

  const card = await currentRateCard(d1);
  const rows = await d1
    .prepare(
      `SELECT mime, width, height, duration_ms AS durationMs, bytes FROM ledger_entries
       WHERE source_link_id = ? AND ${BILLABLE}`,
    )
    .bind(sourceId)
    .all<{
      mime: string;
      width: number | null;
      height: number | null;
      durationMs: number | null;
      bytes: number | null;
    }>();
  const priceable = rows.results.filter(
    (r): r is { mime: string; width: number; height: number; durationMs: number | null; bytes: number | null } =>
      r.width !== null && r.height !== null && (r.mime.startsWith("image/") || r.durationMs !== null),
  );
  const totals = computeQuoteTotals(priceable, cardPrices(card));

  // Single-active rule: a new quote voids any prior draft/issued/stale quote;
  // the partial unique index is the race backstop.
  const prior = await d1
    .prepare("SELECT id FROM quotes WHERE source_link_id = ? AND status IN ('draft','issued','stale')")
    .bind(sourceId)
    .all<{ id: number }>();
  const voidedIds = prior.results.map((r) => r.id);

  const batch: BatchItem<"sqlite">[] = [
    d.run(
      sql.raw(
        `UPDATE quotes SET status='void' WHERE source_link_id=${sourceId} AND status IN ('draft','issued','stale')`,
      ),
    ) as unknown as BatchItem<"sqlite">,
    d.insert(quotes).values({
      sourceLinkId: sourceId,
      rateCardVersion: card.version,
      photoCount: totals.photoCount,
      videoCount: totals.videoCount,
      bytes: totals.bytes,
      amountIdr: totals.amountIdr,
      // Component breakdown (amount_idr = fixed + items + bytes; the total
      // stays authoritative for payment matching).
      fixedFeeIdr: totals.fixedFeeIdr,
      itemsIdr: totals.itemsIdr,
      bytesIdr: totals.bytesIdr,
      status: "draft",
      overrides: overrides.length > 0 ? JSON.stringify(overrides) : null,
    }).returning() as unknown as BatchItem<"sqlite">,
    auditInsert(d, actor.id, "quote.create", "quote", null, {
      sourceId,
      rateCardVersion: card.version,
      photoCount: totals.photoCount,
      videoCount: totals.videoCount,
      bytes: totals.bytes,
      amountIdr: totals.amountIdr,
      fixedFeeIdr: totals.fixedFeeIdr,
      itemsIdr: totals.itemsIdr,
      bytesIdr: totals.bytesIdr,
      voidedIds,
      overrides,
      warnings: { needsReview: summary.needs_review, excluded: summary.excluded },
    }),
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
  const createdRows = results[1] as (typeof quotes.$inferSelect)[] | undefined;
  const quote = createdRows?.[0];
  if (!quote) throw new BillingError(500, "Quote insert failed");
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
      if (Array.isArray(parsed)) createdOverrides = parsed.filter((x): x is string => typeof x === "string");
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

  // Freeze totals at the pinned rate-card version.
  const card = await d1
    .prepare("SELECT * FROM rate_cards WHERE version = ?")
    .bind(q.rate_card_version)
    .first<{
      photo_bucket_1_idr: number;
      photo_bucket_2_idr: number;
      photo_bucket_3_idr: number;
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
    }>();
  if (!card) throw new BillingError(500, "Pinned rate card version missing");
  const rows = await d1
    .prepare(
      `SELECT mime, width, height, duration_ms AS durationMs, bytes FROM ledger_entries
       WHERE source_link_id = ? AND ${BILLABLE}`,
    )
    .bind(q.source_link_id)
    .all<{
      mime: string;
      width: number | null;
      height: number | null;
      durationMs: number | null;
      bytes: number | null;
    }>();
  const priceable = rows.results.filter(
    (r): r is { mime: string; width: number; height: number; durationMs: number | null; bytes: number | null } =>
      r.width !== null && r.height !== null && (r.mime.startsWith("image/") || r.durationMs !== null),
  );
  const totals = computeQuoteTotals(priceable, cardPrices(card));

  const nowIso = stamp(nowMs);
  // Atomic issue-and-audit in one batch; the audit chains to the conditional
  // UPDATE via `changes() > 0`, so a concurrent state change leaves no orphan.
  const results = await runBatch(d, [
    d.run(
      sql.raw(
        `UPDATE quotes SET status='issued', issued_at='${nowIso}', photo_count=${totals.photoCount},
           video_count=${totals.videoCount}, bytes=${totals.bytes}, amount_idr=${totals.amountIdr},
           fixed_fee_idr=${totals.fixedFeeIdr}, items_idr=${totals.itemsIdr}, bytes_idr=${totals.bytesIdr}
         WHERE id=${quoteId} AND status='draft'`,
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
        amountIdr: totals.amountIdr,
        photoCount: totals.photoCount,
        videoCount: totals.videoCount,
        bytes: totals.bytes,
        fixedFeeIdr: totals.fixedFeeIdr,
        itemsIdr: totals.itemsIdr,
        bytesIdr: totals.bytesIdr,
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
  if (typeof amountIdr !== "number" || !Number.isInteger(amountIdr) || amountIdr < 0) {
    throw badRequest("amount_idr must be a non-negative integer");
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
    throw conflict("This quote is stale (the ledger grew after it was issued) — issue a fresh quote");
  }
  if (q.status !== "issued") {
    throw conflict(`Only issued quotes are payable (status: ${q.status})`);
  }
  if (q.amount_idr !== amountIdr) {
    throw conflict(`Payment amount must equal the quote amount (Rp ${q.amount_idr.toLocaleString("id-ID")})`);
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
        `UPDATE quotes SET status='paid', paid_at='${nowIso}' WHERE id=${quoteId} AND status='issued' AND amount_idr=${amountIdr}`,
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
      quoteId,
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
    video_per_minute_idr: unknown;
    fixed_job_fee_idr: unknown;
    video_ceiling_per_gb_idr: unknown;
    bytes_free_gb: unknown;
    bytes_bracket_1_gb?: unknown;
    bytes_bracket_2_gb?: unknown;
    bytes_bracket_3_gb?: unknown;
    bytes_rate_1_idr: unknown;
    bytes_rate_2_idr: unknown;
    bytes_rate_3_idr: unknown;
    bytes_rate_4_idr: unknown;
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
    "fixed_job_fee_idr",
    "video_ceiling_per_gb_idr",
    "bytes_free_gb",
    "bytes_rate_1_idr",
    "bytes_rate_2_idr",
    "bytes_rate_3_idr",
    "bytes_rate_4_idr",
  ] as const) {
    const v = values[key];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 1_000_000_000) {
      throw badRequest(`${key} must be a non-negative integer`);
    }
    parsed[key] = v;
  }
  // Bracket upper bounds are rate-card data too. Absent → seeded 30/100/400.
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
    d.insert(rateCards).values({
      photoBucket1Idr: parsed.photo_bucket_1_idr,
      photoBucket2Idr: parsed.photo_bucket_2_idr,
      photoBucket3Idr: parsed.photo_bucket_3_idr,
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
    }).returning() as unknown as BatchItem<"sqlite">,
    auditInsert(d, actor.id, "rate_card.create", "rate_card", null, parsed),
  ]);
  const rows = results[0] as (typeof rateCards.$inferSelect)[] | undefined;
  return rows?.[0];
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
      d.run(sql.raw(`UPDATE ledger_entries SET needs_review=0, excluded=1 WHERE id=${entryId} AND needs_review=1`)) as unknown as BatchItem<"sqlite">,
      auditInsert(d, actor.id, "review.resolve", "ledger_entry", entryId, { resolution: "exclude" }, true),
    ]);
    if (((res[0] as { meta?: { changes?: number } })?.meta?.changes ?? 0) !== 1) {
      throw conflict("Entry was already resolved or modified");
    }
    return { id: entryId, resolution: "exclude" };
  }

  if (resolution === "backfill") {
    // Backfill is available ONLY for image/* or video/* mimes.
    if (!e.mime.startsWith("image/") && !e.mime.startsWith("video/")) {
      throw badRequest(
        "Backfill is only available for image/* or video/* entries — non-media entries can only be excluded",
      );
    }
    const int = (v: unknown, label: string): number => {
      if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) {
        throw badRequest(`${label} must be a positive integer`);
      }
      return v;
    };
    const width = int(attrs.width, "width");
    const height = int(attrs.height, "height");
    const duration = e.mime.startsWith("video/") ? int(attrs.duration_ms, "duration_ms") : null;

    // Becomes billable → metered_at refreshes.
    const res = await runBatch(d, [
      d.run(
        sql.raw(`
          UPDATE ledger_entries SET needs_review=0, excluded=0, pending_metadata=0,
            width=${width}, height=${height}, duration_ms=${duration === null ? "NULL" : duration},
            metered_at='${nowIso}'
          WHERE id=${entryId} AND needs_review=1
        `),
      ) as unknown as BatchItem<"sqlite">,
      auditInsert(d, actor.id, "review.resolve", "ledger_entry", entryId, {
        resolution: "backfill",
        width,
        height,
        durationMs: duration,
      }, true),
    ]);
    if (((res[0] as { meta?: { changes?: number } })?.meta?.changes ?? 0) !== 1) {
      throw conflict("Entry was already resolved or modified");
    }
    return { id: entryId, resolution: "backfill" };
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
 * Reference resolution rule (billing spec, normative): active quote (draft
 * or issued) → latest non-void quote → live ledger summary bytes. Quote-derived
 * references use the quote's FROZEN billable bytes and amount (stale-quote
 * views never drift when the ledger grows); a live-ledger reference (no
 * quote exists) has no service amount, so no break-even is computed.
 */
export async function sourceBillingPanel(d1: D1Database, sourceId: number) {
  const source = await requireSource(d1, sourceId);
  const summary = await ledgerSummary(d1, sourceId);
  const card = await currentRateCard(d1);
  const quoteRows = await d1
    .prepare("SELECT * FROM quotes WHERE source_link_id = ? ORDER BY id DESC")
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
  }));
  const active = all.find((r) => r.status === "draft" || r.status === "issued") ?? null;
  const issued = all
    .filter((r) => r.status !== "void" && r.issuedAt !== null)
    .sort((a, b) => (b.issuedAt ?? "").localeCompare(a.issuedAt ?? ""));
  const latestIssued = issued[0] ?? null;
  // Latest non-void quote by id DESC (the query order) — the fallback
  // reference source when no active quote exists.
  const latestNonVoid = all.find((r) => r.status !== "void") ?? null;
  const referenceQuote = active ?? latestNonVoid;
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
    .all<
      { id: number; quote_id: number; amount_idr: number; note: string | null; recorded_by: number; recorded_at: string }
    >();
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
    rateCard: {
      version: card.version,
      photoBucket1Idr: card.photo_bucket_1_idr,
      photoBucket2Idr: card.photo_bucket_2_idr,
      photoBucket3Idr: card.photo_bucket_3_idr,
      videoPerMinuteIdr: card.video_per_minute_idr,
      fixedJobFeeIdr: card.fixed_job_fee_idr,
      videoCeilingPerGbIdr: card.video_ceiling_per_gb_idr,
      bytesFreeGb: card.bytes_free_gb,
      bytesBracket1Gb: card.bytes_bracket_1_gb,
      bytesBracket2Gb: card.bytes_bracket_2_gb,
      bytesBracket3Gb: card.bytes_bracket_3_gb,
      bytesRate1Idr: card.bytes_rate_1_idr,
      bytesRate2Idr: card.bytes_rate_2_idr,
      bytesRate3Idr: card.bytes_rate_3_idr,
      bytesRate4Idr: card.bytes_rate_4_idr,
      createdAt: card.created_at,
    },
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
  const quoteResults: { source_link_id: number; status: string; amount_idr: number; issued_at: string }[] = [];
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
