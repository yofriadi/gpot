/**
 * Pricing engine (single flat per-GB model).
 *
 * NORMATIVE, PURE: computes exact integer IDR amounts entirely from stored
 * ledger columns (`mime`, `bytes`) and a rate card. Never reads, never writes —
 * quote creation calls it on billable ledger rows only.
 *
 *  - Storage rate: `ceil(per_gb_idr × sum(billable bytes) / 10⁹)`
 *  - Minimum order: `min_order_idr` (0 disables the minimum; enforced at payment
 *    time by raising below-minimum payments to `min_order_idr` rather than
 *    inflating the quote amount so the displayed breakdown always matches the
 *    billable media)
 *  - Quote total: `amount_idr = bytes_idr` (`fixed_fee_idr = 0`, `items_idr = 0`).
 *    Exact integer arithmetic; no fractional IDR anywhere.
 */

import { BYTES_PER_GB } from "./units";

export interface RateCardPrices {
  /** Flat storage rate for photos and videos, IDR per decimal GB (10⁹ bytes). */
  perGbIdr: number;
  /** Minimum payment amount, IDR; 0 disables the minimum. */
  minOrderIdr: number;
}

/** A fully-priceable ledger row (no pending/needs_review/excluded flags). */
export interface PriceableEntry {
  mime: string;
  bytes: number | null;
  width?: number | null;
  height?: number | null;
  durationMs?: number | null;
}

export interface QuoteTotals {
  photoCount: number;
  videoCount: number;
  /** Sum of bytes ?? 0 over priced rows (the quote's billable bytes). */
  bytes: number;
  /** Total = fixedFeeIdr + itemsIdr + bytesIdr (exact integer sum). */
  amountIdr: number;
  /** Always 0 under the flat per-GB model. */
  fixedFeeIdr: number;
  /** Always 0 under the flat per-GB model. */
  itemsIdr: number;
  /** Media storage charge: ceil(perGbIdr × totalBytes / 10⁹). */
  bytesIdr: number;
}

/** Pricing inputs and persisted outputs must remain exact JSON/SQLite integers. */
export class PricingError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = "PricingError";
  }
}

function integer(value: number, label: string, minimum = 0): bigint {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new PricingError(`${label} must be a safe integer >= ${minimum}`);
  }
  return BigInt(value);
}

function persistedInteger(value: bigint, label: string): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new PricingError(`${label} exceeds the safe integer range`);
  }
  return Number(value);
}

function ceilDivide(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - 1n) / denominator;
}

/** Exact integer byte charge: ceil(ratePerGbIdr × bytes / 10⁹). */
export function priceBytes(bytes: number, ratePerGbIdr: number): number {
  const charge = ceilDivide(
    integer(ratePerGbIdr, "rate per GB") * integer(bytes, "bytes"),
    BigInt(BYTES_PER_GB),
  );
  return persistedInteger(charge, "bytes charge");
}

/** True when a minimum order is active (> 0) and the quote amount falls below it. */
export function isBelowMinOrder(amountIdr: number, minOrderIdr: number): boolean {
  return minOrderIdr > 0 && amountIdr < minOrderIdr;
}

/**
 * Effective payment amount in IDR: raises positive below-minimum quotes to
 * `minOrderIdr` when a minimum order is active (> 0); otherwise returns `amountIdr`.
 */
export function effectivePaymentAmountIdr(amountIdr: number, minOrderIdr: number): number {
  return amountIdr > 0 && isBelowMinOrder(amountIdr, minOrderIdr) ? minOrderIdr : amountIdr;
}

/** True when the mime prefix is a priced media kind. */
export function isPhotoMime(mime: string): boolean {
  return mime.startsWith("image/");
}

export function isVideoMime(mime: string): boolean {
  return mime.startsWith("video/");
}

/**
 * Frozen breakdown stored on quotes (`item_breakdown_json`).
 *
 * Self-contained and auditable:
 *  - `photoBytes + videoBytes === totalBytes`
 *  - `bytesIdr === ceil(rateCard.perGbIdr × totalBytes / 10⁹) === amountIdr`
 */
export interface QuoteItemBreakdown {
  v: 4;
  rateCard: RateCardPrices;
  photoCount: number;
  videoCount: number;
  photoBytes: number;
  videoBytes: number;
  totalBytes: number;
  bytesIdr: number;
}

/** One calculation supplies both frozen totals and their item explanation. */
export function computeQuotePrice(
  rows: PriceableEntry[],
  card: RateCardPrices,
): { totals: QuoteTotals; breakdown: QuoteItemBreakdown } {
  const perGb = integer(card.perGbIdr, "perGbIdr");
  integer(card.minOrderIdr, "minOrderIdr");

  let photoCount = 0n;
  let videoCount = 0n;
  let photoBytes = 0n;
  let videoBytes = 0n;

  for (const row of rows) {
    const rowBytes = row.bytes === null ? 0n : integer(row.bytes, "bytes");
    if (isPhotoMime(row.mime)) {
      photoCount += 1n;
      photoBytes += rowBytes;
    } else if (isVideoMime(row.mime)) {
      videoCount += 1n;
      videoBytes += rowBytes;
    } else {
      throw new PricingError(`entry with mime ${row.mime} is not priceable`);
    }
  }

  const totalBytes = photoBytes + videoBytes;
  const bytesIdr = ceilDivide(perGb * totalBytes, BigInt(BYTES_PER_GB));

  const normalizedCard: RateCardPrices = {
    perGbIdr: card.perGbIdr,
    minOrderIdr: card.minOrderIdr,
  };

  const persistedTotalBytes = persistedInteger(totalBytes, "billable bytes");
  const persistedBytesIdr = persistedInteger(bytesIdr, "bytes charge");

  return {
    totals: {
      photoCount: persistedInteger(photoCount, "photo count"),
      videoCount: persistedInteger(videoCount, "video count"),
      bytes: persistedTotalBytes,
      fixedFeeIdr: 0,
      itemsIdr: 0,
      bytesIdr: persistedBytesIdr,
      amountIdr: persistedBytesIdr,
    },
    breakdown: {
      v: 4,
      rateCard: normalizedCard,
      photoCount: persistedInteger(photoCount, "photo count"),
      videoCount: persistedInteger(videoCount, "video count"),
      photoBytes: persistedInteger(photoBytes, "photo bytes"),
      videoBytes: persistedInteger(videoBytes, "video bytes"),
      totalBytes: persistedTotalBytes,
      bytesIdr: persistedBytesIdr,
    },
  };
}

export function computeQuoteTotals(rows: PriceableEntry[], card: RateCardPrices): QuoteTotals {
  return computeQuotePrice(rows, card).totals;
}

export function buildItemBreakdown(rows: PriceableEntry[], card: RateCardPrices): QuoteItemBreakdown {
  return computeQuotePrice(rows, card).breakdown;
}

/** Null/unknown/malformed payloads are absent detail, never a guessed explanation. */
export function parseItemBreakdown(raw: string | null): QuoteItemBreakdown | null {
  if (raw === null) return null;
  try {
    const b = JSON.parse(raw);
    const safe = (value: unknown): value is number =>
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
    if (!b || b.v !== 4 || !b.rateCard || typeof b.rateCard !== "object") return null;

    const rc = b.rateCard as Record<string, unknown>;
    if (!safe(rc.perGbIdr) || !safe(rc.minOrderIdr)) {
      return null;
    }
    if (
      !safe(b.photoCount) ||
      !safe(b.videoCount) ||
      !safe(b.photoBytes) ||
      !safe(b.videoBytes) ||
      !safe(b.totalBytes) ||
      !safe(b.bytesIdr)
    ) {
      return null;
    }

    const expectedTotalBytes = BigInt(b.photoBytes) + BigInt(b.videoBytes);
    const expectedBytesIdr = ceilDivide(
      BigInt(rc.perGbIdr) * expectedTotalBytes,
      BigInt(BYTES_PER_GB),
    );
    if (
      BigInt(b.totalBytes) !== expectedTotalBytes ||
      BigInt(b.bytesIdr) !== expectedBytesIdr
    ) {
      return null;
    }

    return {
      v: 4,
      rateCard: {
        perGbIdr: rc.perGbIdr,
        minOrderIdr: rc.minOrderIdr,
      },
      photoCount: b.photoCount,
      videoCount: b.videoCount,
      photoBytes: b.photoBytes,
      videoBytes: b.videoBytes,
      totalBytes: b.totalBytes,
      bytesIdr: b.bytesIdr,
    };
  } catch {
    return null;
  }
}
