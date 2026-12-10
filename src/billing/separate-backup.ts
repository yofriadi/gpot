/**
 * Separate backup add-on: dedicated versioned rate card, pricing calculation
 * (defaulting to half of the album's paid quote when admin has not set a
 * separate backup rate card), SumoPod online checkout & webhook settlement,
 * and admin payment/completion controls.
 */

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { BatchItem } from "drizzle-orm/batch";
import { separateBackupRateCards } from "../db/schema";
import { parseValidatedOAuthOrigin } from "../routes/auth";
import type { Env, SessionUser, SourceStatus } from "../types";
import {
  computeQuotePrice,
  parseItemBreakdown,
  type PriceableEntry,
  type QuoteItemBreakdown,
} from "./pricing";
import { BillingError, type BillingActor } from "./quotes";
import {
  createSumoPodPayment,
  DEFAULT_SUMOPOD_PAY_METHOD,
  sumopodCheckoutConfigured,
  SumoPodError,
  type SumoPodWebhookEvent,
} from "./sumopod";
import { parseStampMs, stamp, stampDaysOffset } from "./time";

const REUSE_MIN_TTL_MS = 5 * 60_000;
const BILLABLE = `pending_metadata = 0 AND needs_review = 0 AND excluded = 0`;

// ---------------------------------------------------------------------------
// Separate backup download policy defaults (code defaults + per-order override)
// ---------------------------------------------------------------------------

/** Rolling window length (days) for customer-triggered separate backup downloads. */
export const SEPARATE_BACKUP_DOWNLOAD_WINDOW_DAYS = 30;
/** Max customer-triggered download requests allowed per rolling window per order. */
export const SEPARATE_BACKUP_DOWNLOAD_MAX_PER_WINDOW = 1;
/** Default temporary download link lifetime (days) when admin fulfills a request. */
export const SEPARATE_BACKUP_DOWNLOAD_DEFAULT_TTL_DAYS = 7;
export const SEPARATE_BACKUP_DOWNLOAD_MIN_TTL_DAYS = 1;
export const SEPARATE_BACKUP_DOWNLOAD_MAX_TTL_DAYS = 30;
const MAX_CUSTOMER_DOWNLOAD_NOTE_LEN = 300;
const MAX_OPERATOR_DOWNLOAD_NOTE_LEN = 500;
const MAX_DOWNLOAD_URL_LEN = 2048;

export interface SeparateBackupRateCardPrices {
  photoBucket1Idr: number;
  photoBucket2Idr: number;
  photoBucket3Idr: number;
  photoBucket4Idr: number;
  videoPerMinuteIdr: number;
  videoCeilingPerGbIdr: number;
}

export interface SeparateBackupRateCardDTO extends SeparateBackupRateCardPrices {
  version: number;
  createdAt: string;
}

export interface SeparateBackupBreakdown {
  v: 1;
  pricingMode: "half_default" | "rate_card";
  rateCardVersion: number | null;
  originalAmountIdr: number;
  amountIdr: number;
  photoCount: number;
  videoCount: number;
  /** 4-tier (≤4 / 4–14 / 14–36 / >36 MP) or legacy 3-tier (≤12 / 12–50 / >50 MP). */
  photos: number[];
  photoChargesIdr: number[];
  photoUnitIdr?: number[];
  videos: [number, number, number];
  videoMinutes: [number, number, number];
  videoChargesIdr: [number, number, number];
  fixedFeeIdr: number;
  bytesIdr: number;
  hasItemDetail: boolean;
}

export type SeparateBackupDownloadStatus = "requested" | "ready" | "expired" | "cancelled";

export type SeparateBackupDownloadBlockedReason =
  | "not_archived"
  | "active_request"
  | "ready_link_active"
  | "rate_limited";

export interface SeparateBackupDownloadQuotaDTO {
  windowDays: number;
  maxPerWindow: number;
  usedInWindow: number;
  remainingInWindow: number;
  extraDownloadCredits: number;
  canRequest: boolean;
  blockedReason: SeparateBackupDownloadBlockedReason | null;
  nextAvailableAt: string | null;
}

export interface SeparateBackupDownloadRequestDTO {
  id: number;
  orderRowId: number;
  sourceLinkId: number;
  status: SeparateBackupDownloadStatus;
  customerNote: string | null;
  operatorNote: string | null;
  expiresAt: string | null;
  usedBonusCredit: boolean;
  fulfilledAt: string | null;
  downloadCount: number;
  lastDownloadedAt: string | null;
  createdAt: string;
  /** Customer-facing authenticated redirect path (only set while status === "ready"). */
  openPath: string | null;
}

export interface AdminSeparateBackupDownloadRequestDTO extends SeparateBackupDownloadRequestDTO {
  downloadUrl: string | null;
  fulfilledBy: number | null;
}

export interface AdminSeparateBackupPanelDTO {
  source: { id: number; title: string; status: SourceStatus };
  activeOrder: SeparateBackupOrderDTO | null;
  downloadQuota: SeparateBackupDownloadQuotaDTO | null;
  downloadRequests: AdminSeparateBackupDownloadRequestDTO[];
}

export interface PendingSeparateBackupDownloadDTO {
  id: number;
  orderRowId: number;
  sourceLinkId: number;
  sourceTitle: string;
  customerId: number;
  customerName: string | null;
  customerEmail: string | null;
  customerNote: string | null;
  usedBonusCredit: boolean;
  createdAt: string;
}

export interface SeparateBackupCustomerDownloadsDTO {
  quota: SeparateBackupDownloadQuotaDTO;
  activeRequest: SeparateBackupDownloadRequestDTO | null;
  recentRequests: SeparateBackupDownloadRequestDTO[];
}

export interface SeparateBackupPreview {
  status: "available" | "paid" | "completed";
  orderId: number | null;
  canPay: boolean;
  pricingMode: "half_default" | "rate_card";
  rateCardVersion: number | null;
  originalAmountIdr: number;
  amountIdr: number;
  paidAt: string | null;
  completedAt: string | null;
  breakdown: SeparateBackupBreakdown | null;
  downloads: SeparateBackupCustomerDownloadsDTO | null;
}

export interface SeparateBackupOrderDTO {
  id: number;
  sourceLinkId: number;
  baseQuoteId: number;
  rateCardVersion: number | null;
  pricingMode: "half_default" | "rate_card";
  amountIdr: number;
  originalAmountIdr: number;
  status: "pending" | "paid" | "completed" | "cancelled";
  paidAt: string | null;
  completedAt: string | null;
  paymentNote: string | null;
  extraDownloadCredits: number;
  createdAt: string;
  breakdown: SeparateBackupBreakdown | null;
}

export interface SeparateBackupPaymentSessionDTO {
  id: number;
  orderRowId: number;
  provider: string;
  providerPaymentId: string;
  orderId: string;
  amountIdr: number;
  feeIdr: number | null;
  netAmountIdr: number | null;
  paymentMethod: string | null;
  status: "pending" | "completed" | "completed_unapplied" | "failed" | "expired";
  expiresAt: string;
  paidAt: string | null;
  settledAt: string | null;
  createdAt: string;
}

export interface InitiatedSeparateBackupPayment {
  paymentUrl: string;
  paymentId: string;
  orderId: string;
  amountIdr: number;
  expiresAt: string;
  reused: boolean;
}

export type SeparateBackupWebhookResult =
  | { ok: true; outcome: "already_processed"; separateBackupOrderId: number }
  | { ok: true; outcome: "paid"; separateBackupOrderId: number; sourceLinkId: number }
  | { ok: true; outcome: "unapplied"; separateBackupOrderId: number; sourceLinkId: number }
  | {
      ok: true;
      outcome: "payment.failed" | "payment.expired";
      separateBackupOrderId: number;
    };

interface RawSeparateBackupRateCard {
  version: number;
  photo_bucket_1_idr: number;
  photo_bucket_2_idr: number;
  photo_bucket_3_idr: number;
  photo_bucket_4_idr: number;
  video_per_minute_idr: number;
  video_ceiling_per_gb_idr: number;
  created_by: number | null;
  created_at: string;
}

interface RawSeparateBackupOrder {
  id: number;
  source_link_id: number;
  base_quote_id: number;
  customer_id: number;
  rate_card_version: number | null;
  pricing_mode: "half_default" | "rate_card";
  amount_idr: number;
  original_amount_idr: number;
  breakdown_json: string;
  status: "pending" | "paid" | "completed" | "cancelled";
  paid_at: string | null;
  completed_at: string | null;
  payment_note: string | null;
  recorded_by: number | null;
  extra_download_credits: number;
  created_at: string;
  updated_at: string;
}

interface RawSeparateBackupDownloadRequest {
  id: number;
  order_row_id: number;
  source_link_id: number;
  customer_id: number;
  status: SeparateBackupDownloadStatus;
  customer_note: string | null;
  operator_note: string | null;
  download_url: string | null;
  expires_at: string | null;
  used_bonus_credit: number;
  fulfilled_by: number | null;
  fulfilled_at: string | null;
  download_count: number;
  last_downloaded_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RawSeparateBackupSession {
  id: number;
  order_row_id: number;
  source_link_id: number;
  customer_id: number;
  provider: string;
  provider_payment_id: string;
  order_id: string;
  amount_idr: number;
  fee_idr: number | null;
  net_amount_idr: number | null;
  payment_method: string | null;
  payment_link_url: string;
  status: string;
  expires_at: string;
  paid_at: string | null;
  settled_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RawPaidBaseQuote {
  id: number;
  photo_count: number;
  video_count: number;
  amount_idr: number;
  fixed_fee_idr: number;
  items_idr: number;
  bytes_idr: number;
  item_breakdown_json: string | null;
}

function esc(value: string): string {
  return value.replace(/'/g, "''");
}

function sqlLit(value: string | null): string {
  return value === null ? "NULL" : `'${esc(value)}'`;
}

function sqlInt(value: number | null): string {
  return value === null ? "NULL" : String(value);
}

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function auditRaw(
  d: ReturnType<typeof drizzle>,
  actorId: number,
  action: string,
  entityType: string,
  entityId: string | number | null,
  detail: Record<string, unknown>,
  onlyWhenChanged = false,
): BatchItem<"sqlite"> {
  const detailJson = esc(JSON.stringify(detail));
  const entity =
    entityId === null ? "CAST(last_insert_rowid() AS TEXT)" : `'${esc(String(entityId))}'`;
  const body = onlyWhenChanged
    ? `SELECT ${actorId}, '${action}', '${entityType}', ${entity}, '${detailJson}' WHERE changes() > 0`
    : `VALUES (${actorId}, '${action}', '${entityType}', ${entity}, '${detailJson}')`;
  return d.run(
    sql.raw(
      `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail) ${body}`,
    ),
  ) as unknown as BatchItem<"sqlite">;
}

// ---------------------------------------------------------------------------
// Pure pricing helpers
// ---------------------------------------------------------------------------

/** Exact integer half-price: 50% rounded down, minimum Rp 1 for positive charges. */
export function halveIdr(amount: number): number {
  if (!Number.isSafeInteger(amount) || amount <= 0) return 0;
  return Math.max(1, Math.floor(amount / 2));
}

export function computeHalfDefaultSeparateBackup(paidQuote: {
  photoCount: number;
  videoCount: number;
  amountIdr: number;
  fixedFeeIdr: number;
  itemsIdr: number;
  bytesIdr: number;
  itemBreakdown: QuoteItemBreakdown | null;
}): SeparateBackupBreakdown {
  const detail = paidQuote.itemBreakdown;
  if (detail?.v === 2) {
    const card = detail.rateCard;
    const is4 = detail.photos.length === 4;
    const photoUnits = is4
      ? [
          card.photoBucket1Idr,
          card.photoBucket2Idr,
          card.photoBucket3Idr,
          card.photoBucket4Idr ?? 0,
        ]
      : [card.photoBucket1Idr, card.photoBucket2Idr, card.photoBucket3Idr];
    const photos = [...detail.photos];
    const photoChargesIdr = photos.map((count, i) => halveIdr(count * photoUnits[i]));
    const videoChargesIdr: [number, number, number] = [
      halveIdr(detail.videoChargedIdr[0]),
      halveIdr(detail.videoChargedIdr[1]),
      halveIdr(detail.videoChargedIdr[2]),
    ];
    const hasComponentSplit =
      paidQuote.fixedFeeIdr + paidQuote.itemsIdr + paidQuote.bytesIdr === paidQuote.amountIdr;
    const fixedFeeIdr = hasComponentSplit ? halveIdr(paidQuote.fixedFeeIdr) : 0;
    const bytesIdr = hasComponentSplit ? halveIdr(paidQuote.bytesIdr) : 0;
    const amountIdr =
      photoChargesIdr.reduce((s, v) => s + v, 0) +
      videoChargesIdr[0] +
      videoChargesIdr[1] +
      videoChargesIdr[2] +
      fixedFeeIdr +
      bytesIdr;
    return {
      v: 1,
      pricingMode: "half_default",
      rateCardVersion: null,
      originalAmountIdr: paidQuote.amountIdr,
      amountIdr,
      photoCount: paidQuote.photoCount,
      videoCount: paidQuote.videoCount,
      photos,
      photoChargesIdr,
      videos: [...detail.videos] as [number, number, number],
      videoMinutes: [...detail.videoMinutes] as [number, number, number],
      videoChargesIdr,
      fixedFeeIdr,
      bytesIdr,
      hasItemDetail: true,
    };
  }

  return {
    v: 1,
    pricingMode: "half_default",
    rateCardVersion: null,
    originalAmountIdr: paidQuote.amountIdr,
    amountIdr: halveIdr(paidQuote.amountIdr),
    photoCount: paidQuote.photoCount,
    videoCount: paidQuote.videoCount,
    photos: detail ? [...detail.photos] : [],
    photoChargesIdr: [],
    videos: detail ? ([...detail.videos] as [number, number, number]) : [0, 0, 0],
    videoMinutes: detail ? ([...detail.videoMinutes] as [number, number, number]) : [0, 0, 0],
    videoChargesIdr: [0, 0, 0],
    fixedFeeIdr: 0,
    bytesIdr: 0,
    hasItemDetail: false,
  };
}

export function computeRateCardSeparateBackup(
  rows: PriceableEntry[],
  card: SeparateBackupRateCardPrices,
  version: number,
  originalAmountIdr: number,
): SeparateBackupBreakdown {
  const { totals, breakdown } = computeQuotePrice(rows, {
    photoBucket1Idr: card.photoBucket1Idr,
    photoBucket2Idr: card.photoBucket2Idr,
    photoBucket3Idr: card.photoBucket3Idr,
    photoBucket4Idr: card.photoBucket4Idr,
    videoPerMinuteIdr: card.videoPerMinuteIdr,
    videoCeilingPerGbIdr: card.videoCeilingPerGbIdr,
    fixedJobFeeIdr: 0,
    bytesFreeGb: 0,
    bytesBracket1Gb: 30,
    bytesBracket2Gb: 100,
    bytesBracket3Gb: 400,
    bytesRate1Idr: 0,
    bytesRate2Idr: 0,
    bytesRate3Idr: 0,
    bytesRate4Idr: 0,
  });
  const photos = [...breakdown.photos];
  const photoUnitIdr = [
    card.photoBucket1Idr,
    card.photoBucket2Idr,
    card.photoBucket3Idr,
    card.photoBucket4Idr,
  ];
  const photoChargesIdr = photos.map((count, i) => count * photoUnitIdr[i]);
  return {
    v: 1,
    pricingMode: "rate_card",
    rateCardVersion: version,
    originalAmountIdr,
    amountIdr: totals.amountIdr,
    photoCount: totals.photoCount,
    videoCount: totals.videoCount,
    photos,
    photoUnitIdr,
    photoChargesIdr,
    videos: [...breakdown.videos] as [number, number, number],
    videoMinutes: [...breakdown.videoMinutes] as [number, number, number],
    videoChargesIdr: [...breakdown.videoChargedIdr] as [number, number, number],
    fixedFeeIdr: 0,
    bytesIdr: 0,
    hasItemDetail: true,
  };
}

export function parseSeparateBackupBreakdown(raw: string | null): SeparateBackupBreakdown | null {
  if (!raw) return null;
  try {
    const b = JSON.parse(raw) as Record<string, unknown>;
    if (!b || b.v !== 1) return null;
    if (b.pricingMode !== "half_default" && b.pricingMode !== "rate_card") return null;
    if (typeof b.amountIdr !== "number" || !Number.isSafeInteger(b.amountIdr) || b.amountIdr < 0) {
      return null;
    }
    return b as unknown as SeparateBackupBreakdown;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Rate card CRUD
// ---------------------------------------------------------------------------

function mapRateCardRow(row: RawSeparateBackupRateCard): SeparateBackupRateCardDTO {
  return {
    version: row.version,
    photoBucket1Idr: row.photo_bucket_1_idr,
    photoBucket2Idr: row.photo_bucket_2_idr,
    photoBucket3Idr: row.photo_bucket_3_idr,
    photoBucket4Idr: row.photo_bucket_4_idr,
    videoPerMinuteIdr: row.video_per_minute_idr,
    videoCeilingPerGbIdr: row.video_ceiling_per_gb_idr,
    createdAt: row.created_at,
  };
}

export async function currentSeparateBackupRateCard(
  d1: D1Database,
): Promise<SeparateBackupRateCardDTO | null> {
  const row = await d1
    .prepare("SELECT * FROM separate_backup_rate_cards ORDER BY version DESC LIMIT 1")
    .first<RawSeparateBackupRateCard>();
  return row ? mapRateCardRow(row) : null;
}

export async function listSeparateBackupRateCards(
  d1: D1Database,
): Promise<SeparateBackupRateCardDTO[]> {
  const res = await d1
    .prepare("SELECT * FROM separate_backup_rate_cards ORDER BY version DESC")
    .all<RawSeparateBackupRateCard>();
  return res.results.map(mapRateCardRow);
}

export async function createSeparateBackupRateCardVersion(
  d1: D1Database,
  values: {
    photo_bucket_1_idr: unknown;
    photo_bucket_2_idr: unknown;
    photo_bucket_3_idr: unknown;
    photo_bucket_4_idr: unknown;
    video_per_minute_idr: unknown;
    video_ceiling_per_gb_idr?: unknown;
  },
  actor: BillingActor,
): Promise<SeparateBackupRateCardDTO> {
  const d = drizzle(d1);
  const parsed: Record<string, number> = {};
  for (const key of [
    "photo_bucket_1_idr",
    "photo_bucket_2_idr",
    "photo_bucket_3_idr",
    "photo_bucket_4_idr",
    "video_per_minute_idr",
  ] as const) {
    const v = values[key];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 1_000_000_000) {
      throw new BillingError(400, `${key} must be a non-negative integer`);
    }
    parsed[key] = v;
  }
  const ceiling = values.video_ceiling_per_gb_idr ?? 0;
  if (
    typeof ceiling !== "number" ||
    !Number.isInteger(ceiling) ||
    ceiling < 0 ||
    ceiling > 1_000_000_000
  ) {
    throw new BillingError(400, "video_ceiling_per_gb_idr must be a non-negative integer");
  }
  parsed.video_ceiling_per_gb_idr = ceiling;

  const results = await d.batch([
    d
      .insert(separateBackupRateCards)
      .values({
        photoBucket1Idr: parsed.photo_bucket_1_idr,
        photoBucket2Idr: parsed.photo_bucket_2_idr,
        photoBucket3Idr: parsed.photo_bucket_3_idr,
        photoBucket4Idr: parsed.photo_bucket_4_idr,
        videoPerMinuteIdr: parsed.video_per_minute_idr,
        videoCeilingPerGbIdr: parsed.video_ceiling_per_gb_idr,
        createdBy: actor.id,
      })
      .returning() as unknown as BatchItem<"sqlite">,
    auditRaw(d, actor.id, "separate_backup_rate_card.create", "separate_backup_rate_card", null, parsed),
  ] as unknown as Parameters<typeof d.batch>[0]);

  const rows = results[0] as unknown as (typeof separateBackupRateCards.$inferSelect)[];
  const created = rows?.[0];
  if (!created) throw new BillingError(500, "Failed to create separate backup rate card version");
  return {
    version: created.version,
    photoBucket1Idr: created.photoBucket1Idr,
    photoBucket2Idr: created.photoBucket2Idr,
    photoBucket3Idr: created.photoBucket3Idr,
    photoBucket4Idr: created.photoBucket4Idr,
    videoPerMinuteIdr: created.videoPerMinuteIdr,
    videoCeilingPerGbIdr: created.videoCeilingPerGbIdr,
    createdAt: created.createdAt,
  };
}

// ---------------------------------------------------------------------------
// Internal helpers for resolving paid base quote & computing breakdown
// ---------------------------------------------------------------------------

async function loadPaidSourceContext(d1: D1Database, sourceId: number) {
  const source = await d1
    .prepare(
      `SELECT id, title, status, customer_id, billing_ok, billing_unsettled
       FROM links WHERE id = ? AND type = 'source'`,
    )
    .bind(sourceId)
    .first<{
      id: number;
      title: string;
      status: string | null;
      customer_id: number;
      billing_ok: number;
      billing_unsettled: number;
    }>();

  if (!source) return null;

  const latestQuote = await d1
    .prepare(
      `SELECT id, status, photo_count, video_count, amount_idr, fixed_fee_idr,
              items_idr, bytes_idr, item_breakdown_json
       FROM quotes
       WHERE source_link_id = ? AND status != 'void' AND issued_at IS NOT NULL
       ORDER BY issued_at DESC, id DESC LIMIT 1`,
    )
    .bind(sourceId)
    .first<RawPaidBaseQuote & { status: string }>();

  return { source, latestQuote };
}

async function computeBreakdownForPaidQuote(
  d1: D1Database,
  sourceId: number,
  paidQuote: RawPaidBaseQuote,
): Promise<SeparateBackupBreakdown> {
  const customCard = await currentSeparateBackupRateCard(d1);
  if (customCard) {
    const ledger = await d1
      .prepare(
        `SELECT mime, width, height, duration_ms AS durationMs, bytes
         FROM ledger_entries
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
    const rows: PriceableEntry[] = ledger.results.flatMap((r) =>
      r.width !== null &&
      r.height !== null &&
      (r.mime.startsWith("image/") || (r.mime.startsWith("video/") && r.durationMs !== null))
        ? [{ mime: r.mime, width: r.width, height: r.height, durationMs: r.durationMs, bytes: r.bytes }]
        : [],
    );
    return computeRateCardSeparateBackup(rows, customCard, customCard.version, paidQuote.amount_idr);
  }

  return computeHalfDefaultSeparateBackup({
    photoCount: paidQuote.photo_count,
    videoCount: paidQuote.video_count,
    amountIdr: paidQuote.amount_idr,
    fixedFeeIdr: paidQuote.fixed_fee_idr,
    itemsIdr: paidQuote.items_idr,
    bytesIdr: paidQuote.bytes_idr,
    itemBreakdown: parseItemBreakdown(paidQuote.item_breakdown_json),
  });
}

function mapOrderRow(row: RawSeparateBackupOrder): SeparateBackupOrderDTO {
  return {
    id: row.id,
    sourceLinkId: row.source_link_id,
    baseQuoteId: row.base_quote_id,
    rateCardVersion: row.rate_card_version,
    pricingMode: row.pricing_mode,
    amountIdr: row.amount_idr,
    originalAmountIdr: row.original_amount_idr,
    status: row.status,
    paidAt: row.paid_at,
    completedAt: row.completed_at,
    paymentNote: row.payment_note,
    extraDownloadCredits: Number(row.extra_download_credits ?? 0),
    createdAt: row.created_at,
    breakdown: parseSeparateBackupBreakdown(row.breakdown_json),
  };
}

// ---------------------------------------------------------------------------
// Download request quota helpers (pure) & row mappers
// ---------------------------------------------------------------------------

/** Derives effective download status accounting for lazy expiry of ready links. */
export function effectiveDownloadStatus(
  row: { status: SeparateBackupDownloadStatus; expiresAt: string | null },
  nowStamp: string,
): SeparateBackupDownloadStatus {
  if (row.status === "ready" && (!row.expiresAt || row.expiresAt <= nowStamp)) {
    return "expired";
  }
  return row.status;
}

export interface QuotaRequestInput {
  status: SeparateBackupDownloadStatus;
  expiresAt: string | null;
  usedBonusCredit: boolean;
  createdAt: string;
}

/**
 * Pure rolling-window quota calculation for a separate backup order.
 *
 * Rules:
 *  - Order must be `completed` (archived) before downloads can be requested.
 *  - At most 1 active (`requested` or unexpired `ready`) request at a time.
 *  - Rolling window: `maxPerWindow` non-cancelled, non-bonus requests in the
 *    trailing `windowDays` days.
 *  - Admin-granted `extraDownloadCredits` unlock an extra request immediately
 *    when the rolling window is full, without shifting `nextAvailableAt`.
 */
export function computeDownloadQuota(
  orderStatus: "pending" | "paid" | "completed" | "cancelled",
  requests: readonly QuotaRequestInput[],
  extraDownloadCredits: number,
  nowMs: number = Date.now(),
  policy: { windowDays?: number; maxPerWindow?: number } = {},
): SeparateBackupDownloadQuotaDTO {
  const windowDays = policy.windowDays ?? SEPARATE_BACKUP_DOWNLOAD_WINDOW_DAYS;
  const maxPerWindow = policy.maxPerWindow ?? SEPARATE_BACKUP_DOWNLOAD_MAX_PER_WINDOW;
  const nowStamp = stamp(nowMs);
  const windowStartStamp = stampDaysOffset(nowMs, -windowDays);
  const credits = Math.max(0, Math.trunc(extraDownloadCredits));

  let hasPendingRequest = false;
  let hasActiveReady = false;
  const rollingUsed: string[] = [];

  for (const r of requests) {
    const eff = effectiveDownloadStatus(r, nowStamp);
    if (eff === "requested") hasPendingRequest = true;
    else if (eff === "ready") hasActiveReady = true;

    if (eff !== "cancelled" && !r.usedBonusCredit && r.createdAt > windowStartStamp) {
      rollingUsed.push(r.createdAt);
    }
  }

  rollingUsed.sort(); // chronological ASC for SQLite UTC stamps
  const usedInWindow = rollingUsed.length;
  const remainingInWindow = Math.max(0, maxPerWindow - usedInWindow);

  let nextAvailableAt: string | null = null;
  if (remainingInWindow === 0 && rollingUsed.length >= maxPerWindow) {
    // Earliest request whose exit from the rolling window opens a slot.
    const releaseStamp = rollingUsed[rollingUsed.length - maxPerWindow];
    const releaseMs = parseStampMs(releaseStamp);
    if (!Number.isNaN(releaseMs)) {
      nextAvailableAt = stampDaysOffset(releaseMs, windowDays);
    }
  }

  let blockedReason: SeparateBackupDownloadBlockedReason | null = null;
  if (orderStatus !== "completed") {
    blockedReason = "not_archived";
  } else if (hasPendingRequest) {
    blockedReason = "active_request";
  } else if (hasActiveReady) {
    blockedReason = "ready_link_active";
  } else if (remainingInWindow === 0 && credits === 0) {
    blockedReason = "rate_limited";
  }

  return {
    windowDays,
    maxPerWindow,
    usedInWindow,
    remainingInWindow,
    extraDownloadCredits: credits,
    canRequest: blockedReason === null,
    blockedReason,
    nextAvailableAt,
  };
}

function mapDownloadRequestRow(
  row: RawSeparateBackupDownloadRequest,
  nowStamp: string,
): SeparateBackupDownloadRequestDTO {
  const status = effectiveDownloadStatus(
    { status: row.status, expiresAt: row.expires_at },
    nowStamp,
  );
  return {
    id: row.id,
    orderRowId: row.order_row_id,
    sourceLinkId: row.source_link_id,
    status,
    customerNote: row.customer_note,
    operatorNote: row.operator_note,
    expiresAt: row.expires_at,
    usedBonusCredit: row.used_bonus_credit === 1,
    fulfilledAt: row.fulfilled_at,
    downloadCount: row.download_count,
    lastDownloadedAt: row.last_downloaded_at,
    createdAt: row.created_at,
    openPath:
      status === "ready"
        ? `/api/me/sources/${row.source_link_id}/separate-backup/downloads/${row.id}/open`
        : null,
  };
}

function mapAdminDownloadRequestRow(
  row: RawSeparateBackupDownloadRequest,
  nowStamp: string,
): AdminSeparateBackupDownloadRequestDTO {
  return {
    ...mapDownloadRequestRow(row, nowStamp),
    downloadUrl: row.download_url,
    fulfilledBy: row.fulfilled_by,
  };
}

async function loadOrderDownloadRequests(
  d1: D1Database,
  orderRowId: number,
): Promise<RawSeparateBackupDownloadRequest[]> {
  const res = await d1
    .prepare(
      `SELECT * FROM separate_backup_download_requests
       WHERE order_row_id = ?
       ORDER BY id DESC LIMIT 50`,
    )
    .bind(orderRowId)
    .all<RawSeparateBackupDownloadRequest>();
  return res.results;
}

// ---------------------------------------------------------------------------
// Customer preview & SumoPod checkout
// ---------------------------------------------------------------------------

export async function getCustomerSeparateBackupPreview(
  d1: D1Database,
  sourceId: number,
  customerId: number,
  nowMs: number = Date.now(),
): Promise<SeparateBackupPreview> {
  const ctx = await loadPaidSourceContext(d1, sourceId);
  if (!ctx || ctx.source.customer_id !== customerId) {
    throw new BillingError(404, "Album not found");
  }
  if (ctx.source.status === "cancelled") {
    throw new BillingError(409, "This album has been cancelled");
  }
  if (
    !ctx.latestQuote ||
    ctx.latestQuote.status !== "paid" ||
    ctx.source.billing_ok !== 1 ||
    ctx.source.billing_unsettled === 1
  ) {
    throw new BillingError(409, "Album payment must be settled before adding separate backup");
  }

  const paidOrder = await d1
    .prepare(
      `SELECT * FROM separate_backup_orders
       WHERE source_link_id = ? AND base_quote_id = ? AND status IN ('paid', 'completed')
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(sourceId, ctx.latestQuote.id)
    .first<RawSeparateBackupOrder>();

  if (paidOrder) {
    const nowStamp = stamp(nowMs);
    const rawDownloads = await loadOrderDownloadRequests(d1, paidOrder.id);
    const mapped = rawDownloads.map((r) => mapDownloadRequestRow(r, nowStamp));
    const quota = computeDownloadQuota(
      paidOrder.status,
      mapped,
      Number(paidOrder.extra_download_credits ?? 0),
      nowMs,
    );
    const activeRequest =
      mapped.find((r) => r.status === "requested" || r.status === "ready") ?? null;
    return {
      status: paidOrder.status === "completed" ? "completed" : "paid",
      orderId: paidOrder.id,
      canPay: false,
      pricingMode: paidOrder.pricing_mode,
      rateCardVersion: paidOrder.rate_card_version,
      originalAmountIdr: paidOrder.original_amount_idr,
      amountIdr: paidOrder.amount_idr,
      paidAt: paidOrder.paid_at,
      completedAt: paidOrder.completed_at,
      breakdown: parseSeparateBackupBreakdown(paidOrder.breakdown_json),
      downloads: {
        quota,
        activeRequest,
        recentRequests: mapped.slice(0, 5),
      },
    };
  }

  const breakdown = await computeBreakdownForPaidQuote(d1, sourceId, ctx.latestQuote);
  return {
    status: "available",
    orderId: null,
    canPay: breakdown.amountIdr > 0,
    pricingMode: breakdown.pricingMode,
    rateCardVersion: breakdown.rateCardVersion,
    originalAmountIdr: breakdown.originalAmountIdr,
    amountIdr: breakdown.amountIdr,
    paidAt: null,
    completedAt: null,
    breakdown,
    downloads: null,
  };
}

export async function initiateSeparateBackupPayment(
  d1: D1Database,
  env: Pick<
    Env,
    "APP_ORIGIN" | "SUMOPOD_PAY_API_KEY" | "SUMOPOD_PAY_API_BASE_URL" | "SUMOPOD_PAY_METHOD"
  >,
  sourceId: number,
  customer: Pick<SessionUser, "id" | "email">,
  requestOrigin: string,
  expectedAmountIdr?: number,
  nowMs: number = Date.now(),
  fetchFn: typeof fetch = fetch,
): Promise<InitiatedSeparateBackupPayment> {
  if (!sumopodCheckoutConfigured(env)) {
    throw new BillingError(503, "Online payment is not configured");
  }

  const ctx = await loadPaidSourceContext(d1, sourceId);
  if (!ctx || ctx.source.customer_id !== customer.id) {
    throw new BillingError(404, "Album not found");
  }
  if (ctx.source.status === "cancelled") {
    throw new BillingError(409, "This album has been cancelled");
  }
  if (
    !ctx.latestQuote ||
    ctx.latestQuote.status !== "paid" ||
    ctx.source.billing_ok !== 1 ||
    ctx.source.billing_unsettled === 1
  ) {
    throw new BillingError(409, "Album payment must be settled before adding separate backup");
  }

  const paidOrder = await d1
    .prepare(
      `SELECT id FROM separate_backup_orders
       WHERE source_link_id = ? AND base_quote_id = ? AND status IN ('paid', 'completed')
       LIMIT 1`,
    )
    .bind(sourceId, ctx.latestQuote.id)
    .first<{ id: number }>();
  if (paidOrder) {
    throw new BillingError(409, "Separate backup is already paid for this album");
  }

  const breakdown = await computeBreakdownForPaidQuote(d1, sourceId, ctx.latestQuote);
  if (breakdown.amountIdr <= 0) {
    throw new BillingError(409, "Zero-amount separate backup cannot be paid online");
  }
  if (expectedAmountIdr !== undefined && expectedAmountIdr !== breakdown.amountIdr) {
    throw new BillingError(
      409,
      "Separate backup price changed — please review the updated breakdown",
    );
  }

  // Reuse an existing pending order matching this exact pricing basis & amount.
  const existingPendingOrder = await d1
    .prepare(
      `SELECT * FROM separate_backup_orders
       WHERE source_link_id = ? AND base_quote_id = ? AND status = 'pending'
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(sourceId, ctx.latestQuote.id)
    .first<RawSeparateBackupOrder>();

  let orderRowId: number | null = null;
  if (
    existingPendingOrder &&
    existingPendingOrder.pricing_mode === breakdown.pricingMode &&
    existingPendingOrder.rate_card_version === breakdown.rateCardVersion &&
    existingPendingOrder.amount_idr === breakdown.amountIdr
  ) {
    orderRowId = existingPendingOrder.id;
    const existingSession = await d1
      .prepare(
        `SELECT * FROM separate_backup_payment_sessions
         WHERE order_row_id = ? AND provider = 'sumopod' AND status = 'pending' AND amount_idr = ?
         ORDER BY id DESC LIMIT 1`,
      )
      .bind(orderRowId, breakdown.amountIdr)
      .first<RawSeparateBackupSession>();
    if (existingSession) {
      const expiresMs = Date.parse(existingSession.expires_at);
      if (!Number.isNaN(expiresMs) && expiresMs > nowMs + REUSE_MIN_TTL_MS) {
        return {
          paymentUrl: existingSession.payment_link_url,
          paymentId: existingSession.provider_payment_id,
          orderId: existingSession.order_id,
          amountIdr: existingSession.amount_idr,
          expiresAt: existingSession.expires_at,
          reused: true,
        };
      }
    }
  }

  const d = drizzle(d1);
  const nowIso = stamp(nowMs);
  if (orderRowId === null) {
    const breakdownJson = JSON.stringify(breakdown);
    const statements: BatchItem<"sqlite">[] = [];
    if (existingPendingOrder) {
      statements.push(
        d.run(
          sql.raw(
            `UPDATE separate_backup_orders SET status='cancelled', updated_at='${nowIso}'
             WHERE source_link_id=${sourceId} AND base_quote_id=${ctx.latestQuote.id} AND status='pending'`,
          ),
        ) as unknown as BatchItem<"sqlite">,
      );
    }
    statements.push(
      d.all<{ id: number }>(
        sql.raw(
          `INSERT INTO separate_backup_orders (
             source_link_id, base_quote_id, customer_id, rate_card_version, pricing_mode,
             amount_idr, original_amount_idr, breakdown_json, status, created_at, updated_at
           ) VALUES (
             ${sourceId}, ${ctx.latestQuote.id}, ${customer.id}, ${sqlInt(breakdown.rateCardVersion)},
             ${sqlLit(breakdown.pricingMode)}, ${breakdown.amountIdr}, ${breakdown.originalAmountIdr},
             ${sqlLit(breakdownJson)}, 'pending', '${nowIso}', '${nowIso}'
           ) RETURNING id`,
        ),
      ) as unknown as BatchItem<"sqlite">,
    );
    const batchResults = await d.batch(statements as unknown as Parameters<typeof d.batch>[0]);
    const inserted = (batchResults[batchResults.length - 1] as unknown as { id: number }[])?.[0];
    if (!inserted) throw new BillingError(500, "Could not create separate backup order");
    orderRowId = inserted.id;
  }

  const returnOrigin = parseValidatedOAuthOrigin(env.APP_ORIGIN) ?? requestOrigin;
  let isPublicHttpsOrigin = false;
  try {
    const parsedReturn = new URL(returnOrigin);
    isPublicHttpsOrigin =
      parsedReturn.protocol === "https:" &&
      parsedReturn.hostname !== "localhost" &&
      parsedReturn.hostname !== "127.0.0.1";
  } catch {
    isPublicHttpsOrigin = false;
  }
  const orderId = `GPOT-SB${orderRowId}-${randomHex(6)}`;

  let created;
  try {
    created = await createSumoPodPayment(
      env,
      {
        orderId,
        amountIdr: breakdown.amountIdr,
        expiresInHours: 24,
        successReturnUrl: isPublicHttpsOrigin
          ? `${returnOrigin}/albums/${sourceId}?payment=separate_backup_success`
          : undefined,
        cancelReturnUrl: isPublicHttpsOrigin
          ? `${returnOrigin}/albums/${sourceId}?payment=separate_backup_cancelled`
          : undefined,
        paymentMethodTypeCode: env.SUMOPOD_PAY_METHOD?.trim() || DEFAULT_SUMOPOD_PAY_METHOD,
      },
      fetchFn,
    );
  } catch (err) {
    if (err instanceof SumoPodError) {
      throw new BillingError(err.status, err.message);
    }
    throw err;
  }

  if (created.amountIdr !== breakdown.amountIdr) {
    throw new BillingError(502, "Payment gateway returned a mismatched amount");
  }

  await d.batch([
    d.run(
      sql.raw(
        `INSERT INTO separate_backup_payment_sessions (
           order_row_id, source_link_id, customer_id, provider, provider_payment_id,
           order_id, amount_idr, fee_idr, net_amount_idr, payment_link_url,
           status, expires_at, created_at, updated_at
         ) VALUES (
           ${orderRowId}, ${sourceId}, ${customer.id}, 'sumopod', ${sqlLit(created.paymentId)},
           ${sqlLit(created.orderId)}, ${created.amountIdr}, ${sqlInt(created.feeIdr)},
           ${sqlInt(created.netAmountIdr)}, ${sqlLit(created.paymentLinkUrl)},
           'pending', ${sqlLit(created.expiresAt)}, '${nowIso}', '${nowIso}'
         )`,
      ),
    ),
    auditRaw(d, customer.id, "separate_backup.checkout_create", "separate_backup", orderRowId, {
      source: "sumopod",
      separateBackupOrderId: orderRowId,
      baseQuoteId: ctx.latestQuote.id,
      sourceId,
      pricingMode: breakdown.pricingMode,
      rateCardVersion: breakdown.rateCardVersion,
      providerPaymentId: created.paymentId,
      orderId: created.orderId,
      amountIdr: created.amountIdr,
      expiresAt: created.expiresAt,
    }),
  ] as unknown as Parameters<typeof d.batch>[0]);

  return {
    paymentUrl: created.paymentLinkUrl,
    paymentId: created.paymentId,
    orderId: created.orderId,
    amountIdr: created.amountIdr,
    expiresAt: created.expiresAt,
    reused: false,
  };
}

// ---------------------------------------------------------------------------
// SumoPod webhook settlement for separate backup sessions
// ---------------------------------------------------------------------------

export async function handleSeparateBackupWebhookEvent(
  d1: D1Database,
  event: Exclude<SumoPodWebhookEvent, { eventType: "payment.test" }>,
  nowMs: number = Date.now(),
): Promise<SeparateBackupWebhookResult | null> {
  const session =
    (await d1
      .prepare(
        `SELECT * FROM separate_backup_payment_sessions
         WHERE provider = 'sumopod' AND provider_payment_id = ? LIMIT 1`,
      )
      .bind(event.data.paymentId)
      .first<RawSeparateBackupSession>()) ??
    (await d1
      .prepare(
        `SELECT * FROM separate_backup_payment_sessions
         WHERE provider = 'sumopod' AND order_id = ? LIMIT 1`,
      )
      .bind(event.data.orderId)
      .first<RawSeparateBackupSession>());

  if (!session) return null;

  const d = drizzle(d1);
  const nowIso = stamp(nowMs);

  if (event.eventType === "payment.failed" || event.eventType === "payment.expired") {
    const nextStatus = event.eventType === "payment.failed" ? "failed" : "expired";
    const auditAction =
      event.eventType === "payment.failed"
        ? "separate_backup.session_failed"
        : "separate_backup.session_expired";
    await d.batch([
      d.run(
        sql.raw(
          `UPDATE separate_backup_payment_sessions SET status='${nextStatus}', updated_at='${nowIso}'
           WHERE id=${session.id} AND status='pending'`,
        ),
      ),
      auditRaw(
        d,
        session.customer_id,
        auditAction,
        "separate_backup",
        session.order_row_id,
        {
          source: "sumopod",
          separateBackupOrderId: session.order_row_id,
          sourceId: session.source_link_id,
          providerPaymentId: session.provider_payment_id,
          orderId: session.order_id,
        },
        true,
      ),
    ] as unknown as Parameters<typeof d.batch>[0]);
    return {
      ok: true,
      outcome: event.eventType,
      separateBackupOrderId: session.order_row_id,
    };
  }

  // payment.completed
  if (event.data.amountIdr !== session.amount_idr) {
    throw new BillingError(
      400,
      `Webhook amount (${event.data.amountIdr}) does not match session amount (${session.amount_idr})`,
    );
  }

  if (session.status === "completed") {
    return {
      ok: true,
      outcome: "already_processed",
      separateBackupOrderId: session.order_row_id,
    };
  }

  const paidAt = event.data.paidAt ?? nowIso;
  const settledAt = event.data.settledAt ?? event.data.completedAt ?? null;
  const method = event.data.paymentMethod ?? session.payment_method;
  const feeIdr = event.data.feeIdr ?? session.fee_idr;
  const netAmountIdr = event.data.netAmountIdr ?? session.net_amount_idr;
  const note = method
    ? `SumoPod (${method}) ${session.provider_payment_id}`
    : `SumoPod ${session.provider_payment_id}`;

  const results = [
    ...(await d.batch([
      d.run(
        sql.raw(
          `UPDATE separate_backup_orders
           SET status='paid', paid_at='${nowIso}', payment_note=${sqlLit(note)},
               recorded_by=${session.customer_id}, updated_at='${nowIso}'
           WHERE id=${session.order_row_id} AND status='pending' AND amount_idr=${session.amount_idr}
             AND NOT EXISTS (
               SELECT 1 FROM separate_backup_orders o2
               WHERE o2.source_link_id = separate_backup_orders.source_link_id
                 AND o2.base_quote_id = separate_backup_orders.base_quote_id
                 AND o2.status IN ('paid', 'completed')
             )`,
        ),
      ),
      d.run(
        sql.raw(
          `UPDATE separate_backup_payment_sessions
           SET status='completed', fee_idr=${sqlInt(feeIdr)}, net_amount_idr=${sqlInt(netAmountIdr)},
               payment_method=${sqlLit(method)}, paid_at=${sqlLit(paidAt)}, settled_at=${sqlLit(settledAt)},
               updated_at='${nowIso}'
           WHERE id=${session.id} AND changes() > 0`,
        ),
      ),
      auditRaw(
        d,
        session.customer_id,
        "separate_backup.payment_record",
        "separate_backup",
        session.order_row_id,
        {
          source: "sumopod",
          separateBackupOrderId: session.order_row_id,
          sourceId: session.source_link_id,
          amountIdr: session.amount_idr,
          note,
          providerPaymentId: session.provider_payment_id,
          orderId: session.order_id,
          feeIdr,
          netAmountIdr,
          paymentMethod: method,
          paidAt,
          settledAt,
        },
        true,
      ),
    ] as unknown as Parameters<typeof d.batch>[0])),
  ] as unknown[];

  if (((results[0] as { meta?: { changes?: number } })?.meta?.changes ?? 0) === 1) {
    return {
      ok: true,
      outcome: "paid",
      separateBackupOrderId: session.order_row_id,
      sourceLinkId: session.source_link_id,
    };
  }

  const latest = await d1
    .prepare("SELECT status FROM separate_backup_payment_sessions WHERE id = ?")
    .bind(session.id)
    .first<{ status: string }>();
  if (latest?.status === "completed") {
    return {
      ok: true,
      outcome: "already_processed",
      separateBackupOrderId: session.order_row_id,
    };
  }

  const orderNow = await d1
    .prepare("SELECT status FROM separate_backup_orders WHERE id = ?")
    .bind(session.order_row_id)
    .first<{ status: string }>();

  await d.batch([
    d.run(
      sql.raw(
        `UPDATE separate_backup_payment_sessions
         SET status='completed_unapplied', fee_idr=${sqlInt(feeIdr)}, net_amount_idr=${sqlInt(netAmountIdr)},
             payment_method=${sqlLit(method)}, paid_at=${sqlLit(paidAt)}, settled_at=${sqlLit(settledAt)},
             updated_at='${nowIso}'
         WHERE id=${session.id} AND status != 'completed' AND status != 'completed_unapplied'`,
      ),
    ),
    auditRaw(
      d,
      session.customer_id,
      "separate_backup.webhook_unapplied",
      "separate_backup",
      session.order_row_id,
      {
        source: "sumopod",
        separateBackupOrderId: session.order_row_id,
        sourceId: session.source_link_id,
        orderStatus: orderNow?.status ?? "unknown",
        amountIdr: session.amount_idr,
        providerPaymentId: session.provider_payment_id,
        orderId: session.order_id,
        feeIdr,
        netAmountIdr,
        paymentMethod: method,
        paidAt,
        settledAt,
      },
      true,
    ),
  ] as unknown as Parameters<typeof d.batch>[0]);

  return {
    ok: true,
    outcome: "unapplied",
    separateBackupOrderId: session.order_row_id,
    sourceLinkId: session.source_link_id,
  };
}

// ---------------------------------------------------------------------------
// Admin manual payment, completion, and panel payload
// ---------------------------------------------------------------------------

export async function recordSeparateBackupManualPayment(
  d1: D1Database,
  sourceId: number,
  amountIdr: unknown,
  note: unknown,
  actor: BillingActor,
  nowMs: number = Date.now(),
) {
  if (typeof amountIdr !== "number" || !Number.isSafeInteger(amountIdr) || amountIdr <= 0) {
    throw new BillingError(400, "amount_idr must be a positive safe integer");
  }
  let paymentNote: string | null = null;
  if (note !== undefined && note !== null && note !== "") {
    if (typeof note !== "string" || note.length > 500) {
      throw new BillingError(400, "note must be ≤500 chars");
    }
    paymentNote = note;
  }

  const ctx = await loadPaidSourceContext(d1, sourceId);
  if (!ctx) throw new BillingError(404, "Source link not found");
  if (ctx.source.status === "cancelled") {
    throw new BillingError(409, "This source has been cancelled");
  }
  if (
    !ctx.latestQuote ||
    ctx.latestQuote.status !== "paid" ||
    ctx.source.billing_ok !== 1 ||
    ctx.source.billing_unsettled === 1
  ) {
    throw new BillingError(409, "Base album quote must be paid before recording separate backup");
  }

  const existingPaid = await d1
    .prepare(
      `SELECT id FROM separate_backup_orders
       WHERE source_link_id = ? AND base_quote_id = ? AND status IN ('paid', 'completed')
       LIMIT 1`,
    )
    .bind(sourceId, ctx.latestQuote.id)
    .first<{ id: number }>();
  if (existingPaid) {
    throw new BillingError(409, "Separate backup is already paid for this album");
  }

  const breakdown = await computeBreakdownForPaidQuote(d1, sourceId, ctx.latestQuote);
  if (breakdown.amountIdr !== amountIdr) {
    throw new BillingError(
      409,
      `Payment amount must equal the separate backup price (Rp ${breakdown.amountIdr.toLocaleString("id-ID")})`,
    );
  }

  const d = drizzle(d1);
  const nowIso = stamp(nowMs);
  const breakdownJson = JSON.stringify(breakdown);

  try {
    const results = await d.batch([
      d.run(
        sql.raw(
          `UPDATE separate_backup_orders SET status='cancelled', updated_at='${nowIso}'
           WHERE source_link_id=${sourceId} AND base_quote_id=${ctx.latestQuote.id} AND status='pending'`,
        ),
      ),
      d.all<{ id: number }>(
        sql.raw(
          `INSERT INTO separate_backup_orders (
             source_link_id, base_quote_id, customer_id, rate_card_version, pricing_mode,
             amount_idr, original_amount_idr, breakdown_json, status, paid_at,
             payment_note, recorded_by, created_at, updated_at
           ) VALUES (
             ${sourceId}, ${ctx.latestQuote.id}, ${ctx.source.customer_id},
             ${sqlInt(breakdown.rateCardVersion)}, ${sqlLit(breakdown.pricingMode)},
             ${breakdown.amountIdr}, ${breakdown.originalAmountIdr}, ${sqlLit(breakdownJson)},
             'paid', '${nowIso}', ${sqlLit(paymentNote)}, ${actor.id}, '${nowIso}', '${nowIso}'
           ) RETURNING id`,
        ),
      ),
      auditRaw(d, actor.id, "separate_backup.payment_record", "separate_backup", null, {
        source: "manual",
        sourceId,
        baseQuoteId: ctx.latestQuote.id,
        amountIdr,
        note: paymentNote,
        pricingMode: breakdown.pricingMode,
        rateCardVersion: breakdown.rateCardVersion,
      }),
    ] as unknown as Parameters<typeof d.batch>[0]);

    const inserted = (results[1] as unknown as { id: number }[])?.[0];
    if (!inserted) throw new BillingError(500, "Failed to record separate backup payment");
    return {
      orderId: inserted.id,
      sourceLinkId: sourceId,
      amountIdr,
      paidAt: nowIso,
    };
  } catch (err) {
    if (/UNIQUE constraint/i.test(String((err as Error)?.message ?? err))) {
      throw new BillingError(409, "Separate backup was already paid concurrently");
    }
    throw err;
  }
}

export async function completeSeparateBackupOrder(
  d1: D1Database,
  orderId: number,
  actor: BillingActor,
  nowMs: number = Date.now(),
) {
  const d = drizzle(d1);
  const nowIso = stamp(nowMs);
  const results = await d.batch([
    d.run(
      sql.raw(
        `UPDATE separate_backup_orders
         SET status='completed', completed_at='${nowIso}', updated_at='${nowIso}'
         WHERE id=${orderId} AND status='paid'`,
      ),
    ),
    auditRaw(
      d,
      actor.id,
      "separate_backup.complete",
      "separate_backup",
      orderId,
      { separateBackupOrderId: orderId, completedAt: nowIso },
      true,
    ),
  ] as unknown as Parameters<typeof d.batch>[0]);

  if (((results[0] as { meta?: { changes?: number } })?.meta?.changes ?? 0) !== 1) {
    throw new BillingError(409, "Only paid separate backup orders can be marked completed");
  }
  return { id: orderId, status: "completed" as const, completedAt: nowIso };
}

export async function sourceSeparateBackupPanel(
  d1: D1Database,
  sourceId: number,
  nowMs: number = Date.now(),
) {
  const [ctx, orderRows, sessionRows, downloadRows] = await Promise.all([
    loadPaidSourceContext(d1, sourceId),
    d1
      .prepare(
        `SELECT * FROM separate_backup_orders
         WHERE source_link_id = ? ORDER BY id DESC LIMIT 20`,
      )
      .bind(sourceId)
      .all<RawSeparateBackupOrder>(),
    d1
      .prepare(
        `SELECT id, order_row_id, provider, provider_payment_id, order_id, amount_idr,
                fee_idr, net_amount_idr, payment_method, status, expires_at,
                paid_at, settled_at, created_at
         FROM separate_backup_payment_sessions
         WHERE source_link_id = ? ORDER BY id DESC LIMIT 20`,
      )
      .bind(sourceId)
      .all<Omit<RawSeparateBackupSession, "source_link_id" | "customer_id" | "payment_link_url" | "updated_at">>(),
    d1
      .prepare(
        `SELECT * FROM separate_backup_download_requests
         WHERE source_link_id = ? ORDER BY id DESC LIMIT 50`,
      )
      .bind(sourceId)
      .all<RawSeparateBackupDownloadRequest>(),
  ]);

  const nowStamp = stamp(nowMs);
  const orders = orderRows.results.map(mapOrderRow);
  const activePaidOrder =
    ctx?.latestQuote
      ? orders.find(
          (o) =>
            o.baseQuoteId === ctx.latestQuote!.id &&
            (o.status === "paid" || o.status === "completed"),
        ) ?? null
      : null;

  let preview: SeparateBackupBreakdown | null = null;
  if (
    ctx &&
    ctx.source.status !== "cancelled" &&
    ctx.latestQuote &&
    ctx.latestQuote.status === "paid" &&
    ctx.source.billing_ok === 1 &&
    ctx.source.billing_unsettled === 0 &&
    !activePaidOrder
  ) {
    preview = await computeBreakdownForPaidQuote(d1, sourceId, ctx.latestQuote);
  }

  const downloadRequests = downloadRows.results.map((r) => mapAdminDownloadRequestRow(r, nowStamp));
  const activeOrderDownloads = activePaidOrder
    ? downloadRequests.filter((r) => r.orderRowId === activePaidOrder.id)
    : [];
  const downloadQuota = activePaidOrder
    ? computeDownloadQuota(
        activePaidOrder.status,
        activeOrderDownloads,
        activePaidOrder.extraDownloadCredits,
        nowMs,
      )
    : null;

  return {
    activeOrder: activePaidOrder,
    orders,
    preview,
    downloadQuota,
    downloadRequests,
    paymentSessions: sessionRows.results.map((s): SeparateBackupPaymentSessionDTO => ({
      id: s.id,
      orderRowId: s.order_row_id,
      provider: s.provider,
      providerPaymentId: s.provider_payment_id,
      orderId: s.order_id,
      amountIdr: s.amount_idr,
      feeIdr: s.fee_idr,
      netAmountIdr: s.net_amount_idr,
      paymentMethod: s.payment_method,
      status: s.status as SeparateBackupPaymentSessionDTO["status"],
      expiresAt: s.expires_at,
      paidAt: s.paid_at,
      settledAt: s.settled_at,
      createdAt: s.created_at,
    })),
  };
}

// ---------------------------------------------------------------------------
// Separate backup download requests (customer trigger, open, admin fulfill)
// ---------------------------------------------------------------------------

function parseOptionalNote(value: unknown, maxLen: number, label: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new BillingError(400, `${label} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLen) {
    throw new BillingError(400, `${label} must be ≤${maxLen} chars`);
  }
  return trimmed;
}

function parseHttpsDownloadUrl(value: unknown): string {
  if (typeof value !== "string") throw new BillingError(400, "download_url is required");
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_DOWNLOAD_URL_LEN) {
    throw new BillingError(400, `download_url must be 1..${MAX_DOWNLOAD_URL_LEN} chars`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BillingError(400, "Invalid download_url");
  }
  if (parsed.protocol !== "https:") {
    throw new BillingError(400, "download_url must use https://");
  }
  return trimmed;
}

/**
 * Customer triggers a download request for an archived (`completed`) separate
 * backup order. Enforces single-active-request and 30-day rolling quota (with
 * admin bonus credits consumed only when the rolling window is full).
 */
export async function createSeparateBackupDownloadRequest(
  d1: D1Database,
  sourceId: number,
  customerId: number,
  customerNoteInput: unknown,
  nowMs: number = Date.now(),
): Promise<{
  request: SeparateBackupDownloadRequestDTO;
  quota: SeparateBackupDownloadQuotaDTO;
}> {
  const customerNote = parseOptionalNote(
    customerNoteInput,
    MAX_CUSTOMER_DOWNLOAD_NOTE_LEN,
    "note",
  );

  const ctx = await loadPaidSourceContext(d1, sourceId);
  if (!ctx || ctx.source.customer_id !== customerId) {
    throw new BillingError(404, "Album not found");
  }
  if (ctx.source.status === "cancelled") {
    throw new BillingError(409, "This album has been cancelled");
  }
  if (
    !ctx.latestQuote ||
    ctx.latestQuote.status !== "paid" ||
    ctx.source.billing_ok !== 1 ||
    ctx.source.billing_unsettled === 1
  ) {
    throw new BillingError(409, "Album payment must be settled before requesting a download");
  }

  const order = await d1
    .prepare(
      `SELECT * FROM separate_backup_orders
       WHERE source_link_id = ? AND base_quote_id = ? AND status IN ('paid', 'completed')
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(sourceId, ctx.latestQuote.id)
    .first<RawSeparateBackupOrder>();

  if (!order) {
    throw new BillingError(409, "Separate backup has not been added for this album");
  }
  if (order.status !== "completed") {
    throw new BillingError(
      409,
      "Separate backup is still being archived — downloads unlock once archiving completes",
    );
  }

  const nowIso = stamp(nowMs);
  const windowStartIso = stampDaysOffset(nowMs, -SEPARATE_BACKUP_DOWNLOAD_WINDOW_DAYS);
  const existingRows = await loadOrderDownloadRequests(d1, order.id);
  const existingDtos = existingRows.map((r) => mapDownloadRequestRow(r, nowIso));
  const preQuota = computeDownloadQuota(
    order.status,
    existingDtos,
    Number(order.extra_download_credits ?? 0),
    nowMs,
  );

  if (preQuota.blockedReason === "active_request") {
    throw new BillingError(409, "A download request is already in progress for this album");
  }
  if (preQuota.blockedReason === "ready_link_active") {
    throw new BillingError(409, "An active download link is already available for this album");
  }
  if (preQuota.blockedReason === "rate_limited") {
    throw new BillingError(
      429,
      preQuota.nextAvailableAt
        ? `Download limit reached (${preQuota.maxPerWindow} per ${preQuota.windowDays} days). Next download available after ${preQuota.nextAvailableAt} UTC`
        : `Download limit reached (${preQuota.maxPerWindow} per ${preQuota.windowDays} days)`,
    );
  }

  // Always prefer the rolling window slot first so admin-granted extra credits
  // stay preserved for when the customer genuinely needs an extra download.
  const useBonusCredit = preQuota.remainingInWindow === 0;
  const d = drizzle(d1);

  const insertSql = useBonusCredit
    ? `INSERT INTO separate_backup_download_requests (
         order_row_id, source_link_id, customer_id, status, customer_note,
         used_bonus_credit, created_at, updated_at
       )
       SELECT ${order.id}, ${sourceId}, ${customerId}, 'requested', ${sqlLit(customerNote)},
              1, '${nowIso}', '${nowIso}'
       WHERE EXISTS (
         SELECT 1 FROM separate_backup_orders o
         JOIN links l ON l.id = o.source_link_id
         WHERE o.id = ${order.id} AND o.status = 'completed'
           AND l.status != 'cancelled' AND o.extra_download_credits > 0
       )
       AND NOT EXISTS (
         SELECT 1 FROM separate_backup_download_requests r
         WHERE r.order_row_id = ${order.id} AND r.status IN ('requested', 'ready')
       )
       RETURNING *`
    : `INSERT INTO separate_backup_download_requests (
         order_row_id, source_link_id, customer_id, status, customer_note,
         used_bonus_credit, created_at, updated_at
       )
       SELECT ${order.id}, ${sourceId}, ${customerId}, 'requested', ${sqlLit(customerNote)},
              0, '${nowIso}', '${nowIso}'
       WHERE EXISTS (
         SELECT 1 FROM separate_backup_orders o
         JOIN links l ON l.id = o.source_link_id
         WHERE o.id = ${order.id} AND o.status = 'completed' AND l.status != 'cancelled'
       )
       AND NOT EXISTS (
         SELECT 1 FROM separate_backup_download_requests r
         WHERE r.order_row_id = ${order.id} AND r.status IN ('requested', 'ready')
       )
       AND (
         SELECT COUNT(*) FROM separate_backup_download_requests r
         WHERE r.order_row_id = ${order.id}
           AND r.status != 'cancelled'
           AND r.used_bonus_credit = 0
           AND r.created_at > '${windowStartIso}'
       ) < ${SEPARATE_BACKUP_DOWNLOAD_MAX_PER_WINDOW}
       RETURNING *`;

  const statements: BatchItem<"sqlite">[] = [
    d.run(
      sql.raw(
        `UPDATE separate_backup_download_requests
         SET status='expired', updated_at='${nowIso}'
         WHERE order_row_id=${order.id} AND status='ready' AND expires_at <= '${nowIso}'`,
      ),
    ) as unknown as BatchItem<"sqlite">,
    d.all<RawSeparateBackupDownloadRequest>(sql.raw(insertSql)) as unknown as BatchItem<"sqlite">,
  ];

  if (useBonusCredit) {
    statements.push(
      d.run(
        sql.raw(
          `UPDATE separate_backup_orders
           SET extra_download_credits = extra_download_credits - 1, updated_at = '${nowIso}'
           WHERE id = ${order.id} AND extra_download_credits > 0 AND changes() > 0`,
        ),
      ) as unknown as BatchItem<"sqlite">,
    );
  }

  statements.push(
    auditRaw(
      d,
      customerId,
      "separate_backup.download_request",
      "separate_backup",
      order.id,
      {
        sourceId,
        separateBackupOrderId: order.id,
        usedBonusCredit: useBonusCredit,
        customerNote,
      },
      true,
    ),
  );

  let batchResults: readonly unknown[];
  try {
    batchResults = (await d.batch(
      statements as unknown as Parameters<typeof d.batch>[0],
    )) as readonly unknown[];
  } catch (err) {
    if (/UNIQUE constraint/i.test(String((err as Error)?.message ?? err))) {
      throw new BillingError(409, "A download request is already active for this album");
    }
    throw err;
  }

  const inserted = (batchResults[1] as RawSeparateBackupDownloadRequest[])?.[0];
  if (!inserted) {
    throw new BillingError(
      409,
      "Could not create download request — an active request already exists or the download limit was reached",
    );
  }

  const createdDto = mapDownloadRequestRow(inserted, nowIso);
  const updatedCredits = useBonusCredit
    ? Math.max(0, Number(order.extra_download_credits ?? 0) - 1)
    : Number(order.extra_download_credits ?? 0);
  const updatedQuota = computeDownloadQuota(
    order.status,
    [createdDto, ...existingDtos],
    updatedCredits,
    nowMs,
  );
  return { request: createdDto, quota: updatedQuota };
}

/**
 * Resolves a customer-owned `ready` download request, enforces live expiry,
 * increments `download_count` + `last_downloaded_at` atomically, and returns
 * the HTTPS URL for an authenticated 302 redirect.
 */
export async function openSeparateBackupDownload(
  d1: D1Database,
  sourceId: number,
  requestId: number,
  customerId: number,
  nowMs: number = Date.now(),
): Promise<{ downloadUrl: string }> {
  const row = await d1
    .prepare(
      `SELECT r.*, l.status AS source_status
       FROM separate_backup_download_requests r
       JOIN links l ON l.id = r.source_link_id
       WHERE r.id = ? AND r.source_link_id = ? AND r.customer_id = ?
       LIMIT 1`,
    )
    .bind(requestId, sourceId, customerId)
    .first<RawSeparateBackupDownloadRequest & { source_status: string | null }>();

  if (!row) {
    throw new BillingError(404, "Download request not found");
  }
  if (row.source_status === "cancelled") {
    throw new BillingError(409, "This album has been cancelled");
  }

  const nowIso = stamp(nowMs);
  if (row.status === "requested") {
    throw new BillingError(409, "Download link is not ready yet");
  }
  if (row.status === "cancelled") {
    throw new BillingError(410, "This download request was cancelled");
  }
  if (row.status === "expired") {
    throw new BillingError(410, "Download link has expired");
  }
  if (!row.download_url || !row.expires_at || row.expires_at <= nowIso) {
    await d1
      .prepare(
        `UPDATE separate_backup_download_requests
         SET status = 'expired', updated_at = ?
         WHERE id = ? AND status = 'ready' AND expires_at <= ?`,
      )
      .bind(nowIso, requestId, nowIso)
      .run();
    throw new BillingError(410, "Download link has expired");
  }

  const d = drizzle(d1);
  const results = (await d.batch([
    d.run(
      sql.raw(
        `UPDATE separate_backup_download_requests
         SET download_count = download_count + 1,
             last_downloaded_at = '${nowIso}',
             updated_at = '${nowIso}'
         WHERE id = ${requestId} AND status = 'ready' AND expires_at > '${nowIso}'`,
      ),
    ),
    auditRaw(
      d,
      customerId,
      "separate_backup.download_open",
      "separate_backup",
      row.order_row_id,
      { downloadRequestId: requestId, sourceId },
      true,
    ),
  ] as unknown as Parameters<typeof d.batch>[0])) as readonly unknown[];

  if (((results[0] as { meta?: { changes?: number } })?.meta?.changes ?? 0) !== 1) {
    throw new BillingError(410, "Download link has expired");
  }
  return { downloadUrl: row.download_url };
}

/**
 * Admin fulfills a pending (`requested`) download request or updates an active
 * (`ready`, unexpired) link with a temporary HTTPS URL, TTL (1..30 days), and
 * optional operator note.
 */
export async function fulfillSeparateBackupDownloadRequest(
  d1: D1Database,
  requestId: number,
  input: {
    downloadUrl: unknown;
    expiresInDays?: unknown;
    operatorNote?: unknown;
  },
  actor: BillingActor,
  nowMs: number = Date.now(),
): Promise<AdminSeparateBackupDownloadRequestDTO> {
  const downloadUrl = parseHttpsDownloadUrl(input.downloadUrl);

  let expiresInDays = SEPARATE_BACKUP_DOWNLOAD_DEFAULT_TTL_DAYS;
  if (input.expiresInDays !== undefined && input.expiresInDays !== null && input.expiresInDays !== "") {
    if (
      typeof input.expiresInDays !== "number" ||
      !Number.isInteger(input.expiresInDays) ||
      input.expiresInDays < SEPARATE_BACKUP_DOWNLOAD_MIN_TTL_DAYS ||
      input.expiresInDays > SEPARATE_BACKUP_DOWNLOAD_MAX_TTL_DAYS
    ) {
      throw new BillingError(
        400,
        `expires_in_days must be an integer between ${SEPARATE_BACKUP_DOWNLOAD_MIN_TTL_DAYS} and ${SEPARATE_BACKUP_DOWNLOAD_MAX_TTL_DAYS}`,
      );
    }
    expiresInDays = input.expiresInDays;
  }

  const operatorNote = parseOptionalNote(
    input.operatorNote,
    MAX_OPERATOR_DOWNLOAD_NOTE_LEN,
    "note",
  );

  const existing = await d1
    .prepare("SELECT * FROM separate_backup_download_requests WHERE id = ? LIMIT 1")
    .bind(requestId)
    .first<RawSeparateBackupDownloadRequest>();
  if (!existing) {
    throw new BillingError(404, "Download request not found");
  }

  const nowIso = stamp(nowMs);
  const expiresAt = stampDaysOffset(nowMs, expiresInDays);
  const d = drizzle(d1);

  const results = (await d.batch([
    d.all<RawSeparateBackupDownloadRequest>(
      sql.raw(
        `UPDATE separate_backup_download_requests
         SET status='ready',
             download_url=${sqlLit(downloadUrl)},
             expires_at='${expiresAt}',
             operator_note=${sqlLit(operatorNote)},
             fulfilled_by=${actor.id},
             fulfilled_at=COALESCE(fulfilled_at, '${nowIso}'),
             updated_at='${nowIso}'
         WHERE id=${requestId}
           AND (status='requested' OR (status='ready' AND expires_at > '${nowIso}'))
         RETURNING *`,
      ),
    ),
    auditRaw(
      d,
      actor.id,
      "separate_backup.download_fulfill",
      "separate_backup",
      existing.order_row_id,
      {
        downloadRequestId: requestId,
        sourceId: existing.source_link_id,
        expiresAt,
        expiresInDays,
        operatorNote,
        updatedExisting: existing.status === "ready",
      },
      true,
    ),
  ] as unknown as Parameters<typeof d.batch>[0])) as readonly unknown[];

  const updated = (results[0] as RawSeparateBackupDownloadRequest[])?.[0];
  if (!updated) {
    throw new BillingError(409, "Only pending or active download requests can be fulfilled");
  }
  return mapAdminDownloadRequestRow(updated, nowIso);
}

/** Admin revokes/expires an active `ready` download link early. */
export async function expireSeparateBackupDownloadRequest(
  d1: D1Database,
  requestId: number,
  operatorNoteInput: unknown,
  actor: BillingActor,
  nowMs: number = Date.now(),
): Promise<{ id: number; status: "expired" }> {
  const hasNote = operatorNoteInput !== undefined;
  const note = hasNote
    ? parseOptionalNote(operatorNoteInput, MAX_OPERATOR_DOWNLOAD_NOTE_LEN, "note")
    : undefined;

  const existing = await d1
    .prepare("SELECT * FROM separate_backup_download_requests WHERE id = ? LIMIT 1")
    .bind(requestId)
    .first<RawSeparateBackupDownloadRequest>();
  if (!existing) {
    throw new BillingError(404, "Download request not found");
  }

  const nowIso = stamp(nowMs);
  const d = drizzle(d1);
  const noteSet = hasNote ? `, operator_note=${sqlLit(note ?? null)}` : "";
  const results = (await d.batch([
    d.run(
      sql.raw(
        `UPDATE separate_backup_download_requests
         SET status='expired'${noteSet}, updated_at='${nowIso}'
         WHERE id=${requestId} AND status='ready'`,
      ),
    ),
    auditRaw(
      d,
      actor.id,
      "separate_backup.download_expire",
      "separate_backup",
      existing.order_row_id,
      {
        downloadRequestId: requestId,
        sourceId: existing.source_link_id,
        operatorNote: note ?? null,
      },
      true,
    ),
  ] as unknown as Parameters<typeof d.batch>[0])) as readonly unknown[];

  if (((results[0] as { meta?: { changes?: number } })?.meta?.changes ?? 0) !== 1) {
    throw new BillingError(409, "Only active ready download links can be revoked");
  }
  return { id: requestId, status: "expired" };
}

/**
 * Admin cancels a pending (`requested`) download request. Cancelled requests do
 * not count against the rolling window, and if the request consumed an admin
 * bonus credit, that credit is atomically refunded in the same transaction.
 */
export async function cancelSeparateBackupDownloadRequest(
  d1: D1Database,
  requestId: number,
  operatorNoteInput: unknown,
  actor: BillingActor,
  nowMs: number = Date.now(),
): Promise<{ id: number; status: "cancelled"; refundedBonusCredit: boolean }> {
  const hasNote = operatorNoteInput !== undefined;
  const note = hasNote
    ? parseOptionalNote(operatorNoteInput, MAX_OPERATOR_DOWNLOAD_NOTE_LEN, "note")
    : undefined;

  const existing = await d1
    .prepare("SELECT * FROM separate_backup_download_requests WHERE id = ? LIMIT 1")
    .bind(requestId)
    .first<RawSeparateBackupDownloadRequest>();
  if (!existing) {
    throw new BillingError(404, "Download request not found");
  }
  if (existing.status !== "requested") {
    throw new BillingError(409, "Only pending download requests can be cancelled");
  }

  const nowIso = stamp(nowMs);
  const d = drizzle(d1);
  const noteSet = hasNote ? `, operator_note=${sqlLit(note ?? null)}` : "";
  const refundedBonusCredit = existing.used_bonus_credit === 1;

  const statements: BatchItem<"sqlite">[] = [
    d.run(
      sql.raw(
        `UPDATE separate_backup_download_requests
         SET status='cancelled'${noteSet}, updated_at='${nowIso}'
         WHERE id=${requestId} AND status='requested'`,
      ),
    ) as unknown as BatchItem<"sqlite">,
  ];

  if (refundedBonusCredit) {
    statements.push(
      d.run(
        sql.raw(
          `UPDATE separate_backup_orders
           SET extra_download_credits = extra_download_credits + 1, updated_at = '${nowIso}'
           WHERE id = ${existing.order_row_id} AND changes() > 0`,
        ),
      ) as unknown as BatchItem<"sqlite">,
    );
  }

  statements.push(
    auditRaw(
      d,
      actor.id,
      "separate_backup.download_cancel",
      "separate_backup",
      existing.order_row_id,
      {
        downloadRequestId: requestId,
        sourceId: existing.source_link_id,
        refundedBonusCredit,
        operatorNote: note ?? null,
      },
      true,
    ),
  );

  const results = (await d.batch(
    statements as unknown as Parameters<typeof d.batch>[0],
  )) as readonly unknown[];

  if (((results[0] as { meta?: { changes?: number } })?.meta?.changes ?? 0) !== 1) {
    throw new BillingError(409, "Only pending download requests can be cancelled");
  }
  return { id: requestId, status: "cancelled", refundedBonusCredit };
}

/** Admin grants extra download credit(s) on a separate backup order to bypass cooldown. */
export async function grantSeparateBackupDownloadCredit(
  d1: D1Database,
  orderId: number,
  countInput: unknown,
  noteInput: unknown,
  actor: BillingActor,
  nowMs: number = Date.now(),
): Promise<{ orderId: number; extraDownloadCredits: number }> {
  let count = 1;
  if (countInput !== undefined && countInput !== null && countInput !== "") {
    if (
      typeof countInput !== "number" ||
      !Number.isInteger(countInput) ||
      countInput < 1 ||
      countInput > 10
    ) {
      throw new BillingError(400, "count must be an integer between 1 and 10");
    }
    count = countInput;
  }
  const note = parseOptionalNote(noteInput, MAX_OPERATOR_DOWNLOAD_NOTE_LEN, "note");

  const existing = await d1
    .prepare("SELECT id, source_link_id, status FROM separate_backup_orders WHERE id = ? LIMIT 1")
    .bind(orderId)
    .first<{ id: number; source_link_id: number; status: string }>();
  if (!existing) {
    throw new BillingError(404, "Separate backup order not found");
  }
  if (existing.status !== "paid" && existing.status !== "completed") {
    throw new BillingError(
      409,
      "Download credits can only be granted on paid or archived separate backup orders",
    );
  }

  const nowIso = stamp(nowMs);
  const d = drizzle(d1);
  const results = (await d.batch([
    d.all<{ id: number; extra_download_credits: number }>(
      sql.raw(
        `UPDATE separate_backup_orders
         SET extra_download_credits = extra_download_credits + ${count}, updated_at = '${nowIso}'
         WHERE id = ${orderId} AND status IN ('paid', 'completed')
         RETURNING id, extra_download_credits`,
      ),
    ),
    auditRaw(
      d,
      actor.id,
      "separate_backup.download_credit_grant",
      "separate_backup",
      orderId,
      {
        separateBackupOrderId: orderId,
        sourceId: existing.source_link_id,
        delta: count,
        note,
      },
      true,
    ),
  ] as unknown as Parameters<typeof d.batch>[0])) as readonly unknown[];

  const updated = (results[0] as { id: number; extra_download_credits: number }[])?.[0];
  if (!updated) {
    throw new BillingError(
      409,
      "Download credits can only be granted on paid or archived separate backup orders",
    );
  }
  return {
    orderId: updated.id,
    extraDownloadCredits: Number(updated.extra_download_credits),
  };
}

/** Global FIFO queue of pending customer download requests across all albums (for Admin UI). */
export async function listPendingSeparateBackupDownloads(
  d1: D1Database,
): Promise<PendingSeparateBackupDownloadDTO[]> {
  const res = await d1
    .prepare(
      `SELECT r.id, r.order_row_id, r.source_link_id, r.customer_id,
              r.customer_note, r.used_bonus_credit, r.created_at,
              l.title AS source_title,
              u.name AS customer_name, u.email AS customer_email
       FROM separate_backup_download_requests r
       JOIN links l ON l.id = r.source_link_id
       JOIN users u ON u.id = r.customer_id
       WHERE r.status = 'requested'
       ORDER BY r.created_at ASC, r.id ASC
       LIMIT 50`,
    )
    .all<{
      id: number;
      order_row_id: number;
      source_link_id: number;
      customer_id: number;
      customer_note: string | null;
      used_bonus_credit: number;
      created_at: string;
      source_title: string;
      customer_name: string | null;
      customer_email: string | null;
    }>();

  return res.results.map((r) => ({
    id: r.id,
    orderRowId: r.order_row_id,
    sourceLinkId: r.source_link_id,
    sourceTitle: r.source_title,
    customerId: r.customer_id,
    customerName: r.customer_name,
    customerEmail: r.customer_email,
    customerNote: r.customer_note,
    usedBonusCredit: r.used_bonus_credit === 1,
    createdAt: r.created_at,
  }));
}

/** Focused operational panel for a source's separate backup archive & download links. */
export async function getAdminSeparateBackupPanel(
  d1: D1Database,
  sourceId: number,
  nowMs: number = Date.now(),
): Promise<AdminSeparateBackupPanelDTO> {
  const [ctx, orderRows, downloadRows] = await Promise.all([
    loadPaidSourceContext(d1, sourceId),
    d1
      .prepare(
        `SELECT * FROM separate_backup_orders
         WHERE source_link_id = ? ORDER BY id DESC LIMIT 20`,
      )
      .bind(sourceId)
      .all<RawSeparateBackupOrder>(),
    d1
      .prepare(
        `SELECT * FROM separate_backup_download_requests
         WHERE source_link_id = ? ORDER BY id DESC LIMIT 50`,
      )
      .bind(sourceId)
      .all<RawSeparateBackupDownloadRequest>(),
  ]);

  if (!ctx) throw new BillingError(404, "Source link not found");

  const nowStamp = stamp(nowMs);
  const orders = orderRows.results.map(mapOrderRow);
  const activeOrder =
    ctx.latestQuote
      ? orders.find(
          (o) =>
            o.baseQuoteId === ctx.latestQuote!.id &&
            (o.status === "paid" || o.status === "completed"),
        ) ?? null
      : null;

  const downloadRequests = downloadRows.results.map((r) => mapAdminDownloadRequestRow(r, nowStamp));
  const downloadQuota = activeOrder
    ? computeDownloadQuota(
        activeOrder.status,
        downloadRequests.filter((r) => r.orderRowId === activeOrder.id),
        activeOrder.extraDownloadCredits,
        nowMs,
      )
    : null;

  return {
    source: {
      id: ctx.source.id,
      title: ctx.source.title,
      status: (ctx.source.status ?? "backing_up") as SourceStatus,
    },
    activeOrder,
    downloadQuota,
    downloadRequests,
  };
}
