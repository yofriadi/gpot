/**
 * Pricing engine (billing spec: "Pricing calculation").
 *
 * NORMATIVE, PURE: computes exact integer IDR amounts entirely from stored
 * ledger columns (width, height, duration_ms) and a rate card. Never reads,
 * never writes — quote creation calls it on billable ledger rows only.
 *
 *  - Photo: megapixels = width × height / 1,000,000 with buckets
 *    (0,12] / (12,50] / (50,∞); amount = unit_price[bucket]. Bucket
 *    comparison happens in the integer pixel domain (w×h) so the 12.0 MP
 *    boundary is exact.
 *  - Video: minutes = max(1, ceil(duration_ms / 60,000)); tier by
 *    max(width, height): ≤720 → ×1, 721–2159 → ×1.5, ≥2160 → ×2;
 *    amount = ceil(minutes × unit_price_per_minute × multiplier), computed
 *    with exact rational integer arithmetic (multipliers as num/den).
 *  - Quote total = exact integer sum. No fractional IDR anywhere.
 */

export interface RateCardPrices {
  /** Photos (0,12] MP. */
  photoBucket1Idr: number;
  /** Photos (12,50] MP. */
  photoBucket2Idr: number;
  /** Photos (50,∞) MP. */
  photoBucket3Idr: number;
  /** Video, per billable minute (before the resolution multiplier). */
  videoPerMinuteIdr: number;
}

/** A fully-priceable ledger row (no pending/needs_review/excluded flags). */
export interface PriceableEntry {
  mime: string;
  width: number;
  height: number;
  durationMs: number | null;
  bytes: number | null;
}

export interface QuoteTotals {
  photoCount: number;
  videoCount: number;
  bytes: number;
  amountIdr: number;
}

/** Photo bucket by megapixels: (0,12] → 1, (12,50] → 2, (50,∞) → 3. */
export function photoBucket(width: number, height: number): 1 | 2 | 3 {
  const pixels = width * height;
  if (pixels <= 12_000_000) return 1;
  if (pixels <= 50_000_000) return 2;
  return 3;
}

export function pricePhoto(width: number, height: number, card: RateCardPrices): number {
  const bucket = photoBucket(width, height);
  return bucket === 1
    ? card.photoBucket1Idr
    : bucket === 2
      ? card.photoBucket2Idr
      : card.photoBucket3Idr;
}

/**
 * Video resolution tier, as an exact num/den multiplier.
 *
 * Spec reconciliation (add-billing-and-metering): the requirement text names
 * the tier key as "max(width, height)", but the normative vertical-video
 * scenario (1080×2400 → 721–2159 tier → ×1.5 → 3000) is only satisfiable by
 * keying on the SHORTER dimension — min(1080, 2400) = 1080. Tiering by the
 * shorter side also matches how video resolution is conventionally classed
 * (720p/1080p/4K name the short side) and keeps 1280×720 at the base tier.
 * We therefore key on min(width, height); the concrete example is the
 * authoritative, testable contract.
 */
export function videoMultiplier(width: number, height: number): { num: number; den: number } {
  const shortest = Math.min(width, height);
  if (shortest <= 720) return { num: 1, den: 1 };
  if (shortest <= 2159) return { num: 3, den: 2 }; // ×1.5 exactly
  return { num: 2, den: 1 };
}

/** Billable minutes: max(1, ceil(duration_ms / 60,000)) — exact integer math. */
export function billableMinutes(durationMs: number): number {
  return Math.max(1, Math.trunc((durationMs + 59_999) / 60_000));
}

export function priceVideo(
  width: number,
  height: number,
  durationMs: number,
  card: RateCardPrices,
): number {
  const minutes = billableMinutes(durationMs);
  const { num, den } = videoMultiplier(width, height);
  // ceil(minutes × unit × num / den) in the integer domain — exact for
  // odd unit prices (e.g. 1001 × 1.5 → 3003, no float drift).
  const units = minutes * card.videoPerMinuteIdr * num;
  return Math.trunc((units + den - 1) / den);
}

/** True when the mime prefix is a priced media kind. */
export function isPhotoMime(mime: string): boolean {
  return mime.startsWith("image/");
}
export function isVideoMime(mime: string): boolean {
  return mime.startsWith("video/");
}

/**
 * Quote totals as the exact integer sum over fully-priceable rows.
 * Throws on incomplete rows — callers must filter flags before pricing.
 */
export function computeQuoteTotals(rows: PriceableEntry[], card: RateCardPrices): QuoteTotals {
  let photoCount = 0;
  let videoCount = 0;
  let bytes = 0;
  let amountIdr = 0;
  for (const row of rows) {
    if (isPhotoMime(row.mime)) {
      photoCount += 1;
      amountIdr += pricePhoto(row.width, row.height, card);
    } else if (isVideoMime(row.mime)) {
      if (row.durationMs === null) {
        throw new Error("video entry missing duration_ms is not priceable");
      }
      videoCount += 1;
      amountIdr += priceVideo(row.width, row.height, row.durationMs, card);
    } else {
      throw new Error(`entry with mime ${row.mime} is not priceable`);
    }
    bytes += row.bytes ?? 0;
  }
  return { photoCount, videoCount, bytes, amountIdr };
}
