/**
 * Pricing engine (billing spec: "Pricing calculation").
 *
 * NORMATIVE, PURE: computes exact integer IDR amounts entirely from stored
 * ledger columns (width, height, duration_ms, bytes) and a rate card. Never
 * reads, never writes — quote creation calls it on billable ledger rows only.
 *
 *  - Photo: megapixels = width × height / 1,000,000 with buckets
 *    (0,12] / (12,50] / (50,∞); amount = unit_price[bucket]. Bucket
 *    comparison happens in the integer pixel domain (w×h) so the 12.0 MP
 *    boundary is exact.
 *  - Video: minutes = max(1, ceil(duration_ms / 60,000)); tier by
 *    min(width, height): ≤720 → ×1, 721–2159 → ×1.5, ≥2160 → ×2;
 *    duration amount = ceil(minutes × unit_price_per_minute × multiplier),
 *    computed with exact rational integer arithmetic (multipliers as num/den).
 *    The item amount is capped at the per-video byte ceiling
 *    ceil(video_ceiling_per_gb_idr × bytes / 10⁹) — 0 disables the cap;
 *    a null-bytes row prices at its duration amount only.
 *  - Bytes: progressive brackets over the quote's total billable bytes —
 *    (0, bytes_free_gb] free, then (max(free, 0), 30] / (max(30, free), 100] /
 *    (100,400] / (400,∞) GB at bytes_rate_1..4_idr per GB, each as
 *    ceil(rate × bytes / 10⁹) with integer byte counts. Bracket boundaries
 *    are spec constants.
 *  - Fixed job fee: added once per quote.
 *  - Quote total = exact integer sum of fixed fee + items + bytes. No
 *    fractional IDR anywhere.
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
  /** Fixed job fee per quote; 0 = disabled. */
  fixedJobFeeIdr: number;
  /** Per-video byte ceiling rate, IDR per GB; 0 = uncapped. */
  videoCeilingPerGbIdr: number;
  /** Free bytes band in GB before the brackets start. */
  bytesFreeGb: number;
  /** Per-GB rate for the (free,30] GB bracket; 0 = free bracket. */
  bytesRate1Idr: number;
  /** Per-GB rate for the (30,100] GB bracket; 0 = free bracket. */
  bytesRate2Idr: number;
  /** Per-GB rate for the (100,400] GB bracket; 0 = free bracket. */
  bytesRate3Idr: number;
  /** Per-GB rate for the (400,∞) GB bracket; 0 = free bracket. */
  bytesRate4Idr: number;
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
  /** Sum of bytes ?? 0 over priced rows (the quote's billable bytes). */
  bytes: number;
  /** Total = fixedFeeIdr + itemsIdr + bytesIdr (exact integer sum). */
  amountIdr: number;
  /** Fixed job fee component (once per quote). */
  fixedFeeIdr: number;
  /** Photo + video item charges (videos at min(duration, ceiling)). */
  itemsIdr: number;
  /** Progressive bytes-bracket charge over the billable bytes. */
  bytesIdr: number;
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

/**
 * Per-video byte ceiling: ceil(rate × bytes / 10⁹), exact integers.
 * Returns null when the cap is disabled (rate 0) or bytes is null — the
 * caller then prices at the duration amount alone.
 */
export function videoByteCeiling(bytes: number | null, card: RateCardPrices): number | null {
  if (card.videoCeilingPerGbIdr === 0 || bytes === null) return null;
  return Math.trunc((card.videoCeilingPerGbIdr * bytes + 1e9 - 1) / 1e9);
}

export function priceVideo(
  width: number,
  height: number,
  durationMs: number,
  card: RateCardPrices,
  bytes: number | null = null,
): number {
  const minutes = billableMinutes(durationMs);
  const { num, den } = videoMultiplier(width, height);
  // ceil(minutes × unit × num / den) in the integer domain — exact for
  // odd unit prices (e.g. 1001 × 1.5 → 3003, no float drift).
  const units = minutes * card.videoPerMinuteIdr * num;
  const durationAmount = Math.trunc((units + den - 1) / den);
  // Item amount = min(duration amount, byte ceiling). A 0 rate disables the
  // cap; a null-bytes row prices at its duration amount (ceiling not applied).
  const ceiling = videoByteCeiling(bytes, card);
  return ceiling === null ? durationAmount : Math.min(durationAmount, ceiling);
}

/**
 * Progressive bytes charge (billing spec: "Pricing calculation"), exact
 * integers only. Free band `bytes_free_gb` GB, then four fixed brackets
 * (boundaries are spec constants, decimal GB):
 *   rate 1 → (max(free, 0), 30]  GB   rate 2 → (max(30, free), 100] GB
 *   rate 3 → (max(100, free), 400] GB rate 4 → (max(400, free), ∞)  GB
 * A bracket whose upper boundary is ≤ the free band is EMPTY (charges 0).
 * Per bracket: ceil(rate × bytes_in_bracket / 10⁹) with integer byte
 * counts — one ceil per bracket, no float accumulation. A zero rate makes
 * the bracket free.
 */
export function bytesChargeIdr(bytes: number, card: RateCardPrices): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  const free = Math.max(card.bytesFreeGb, 0) * 1e9;
  if (bytes <= free) return 0;
  const brackets: Array<{ lower: number; upper: number; rate: number }> = [
    { lower: 0, upper: 30e9, rate: card.bytesRate1Idr },
    { lower: 30e9, upper: 100e9, rate: card.bytesRate2Idr },
    { lower: 100e9, upper: 400e9, rate: card.bytesRate3Idr },
    { lower: 400e9, upper: Number.POSITIVE_INFINITY, rate: card.bytesRate4Idr },
  ];
  let total = 0;
  for (const { lower, upper, rate } of brackets) {
    // Empty bracket: upper boundary at/below the free band, or no overlap.
    if (upper <= free) continue;
    const lo = Math.max(lower, free);
    if (bytes <= lo) continue; // bracket starts beyond the billable bytes
    const inBracket = Math.min(bytes, upper) - lo;
    if (inBracket <= 0 || rate === 0) continue;
    total += Math.trunc((rate * inBracket + 1e9 - 1) / 1e9);
  }
  return total;
}

/** True when the mime prefix is a priced media kind. */
export function isPhotoMime(mime: string): boolean {
  return mime.startsWith("image/");
}
export function isVideoMime(mime: string): boolean {
  return mime.startsWith("video/");
}

/**
 * Quote totals as the exact integer sum over fully-priceable rows:
 * amount = fixed fee + items (photos + capped videos) + bytes charge.
 * Throws on incomplete rows — callers must filter flags before pricing.
 */
export function computeQuoteTotals(rows: PriceableEntry[], card: RateCardPrices): QuoteTotals {
  let photoCount = 0;
  let videoCount = 0;
  let bytes = 0;
  let itemsIdr = 0;
  for (const row of rows) {
    if (isPhotoMime(row.mime)) {
      photoCount += 1;
      itemsIdr += pricePhoto(row.width, row.height, card);
    } else if (isVideoMime(row.mime)) {
      if (row.durationMs === null) {
        throw new Error("video entry missing duration_ms is not priceable");
      }
      videoCount += 1;
      itemsIdr += priceVideo(row.width, row.height, row.durationMs, card, row.bytes);
    } else {
      throw new Error(`entry with mime ${row.mime} is not priceable`);
    }
    // Null-bytes rows contribute 0 to the billable total (spec).
    bytes += row.bytes ?? 0;
  }
  const fixedFeeIdr = card.fixedJobFeeIdr;
  const bytesIdr = bytesChargeIdr(bytes, card);
  return {
    photoCount,
    videoCount,
    bytes,
    fixedFeeIdr,
    itemsIdr,
    bytesIdr,
    amountIdr: fixedFeeIdr + itemsIdr + bytesIdr,
  };
}
