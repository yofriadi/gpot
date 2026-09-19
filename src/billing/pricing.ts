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
 *    (0, bytes_free_gb] free, then (max(free, 0), b1] / (max(b1, free), b2] /
 *    (max(b2, free), b3] / (b3, ∞) GB at bytes_rate_1..4_idr per GB, each as
 *    ceil(rate × bytes / 10⁹) with integer byte counts. The bracket upper
 *    bounds b1/b2/b3 are rate-card columns (bytes_bracket_1..3_gb).
 *  - Fixed job fee: added once per quote.
 *  - Quote total = exact integer sum of fixed fee + items + bytes. No
 *    fractional IDR anywhere.
 */

import { BYTES_PER_GB } from "./units";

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
  /** Upper bound of bytes bracket 1, in GB (the (free, b1] bracket). */
  bytesBracket1Gb: number;
  /** Upper bound of bytes bracket 2, in GB (the (b1, b2] bracket). */
  bytesBracket2Gb: number;
  /** Upper bound of bytes bracket 3, in GB (the (b2, b3] bracket). */
  bytesBracket3Gb: number;
  /** Per-GB rate for the (free,b1] GB bracket; 0 = free bracket. */
  bytesRate1Idr: number;
  /** Per-GB rate for the (b1,b2] GB bracket; 0 = free bracket. */
  bytesRate2Idr: number;
  /** Per-GB rate for the (b2,b3] GB bracket; 0 = free bracket. */
  bytesRate3Idr: number;
  /** Per-GB rate for the (b3,∞) GB bracket; 0 = free bracket. */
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

/** Photo bucket by megapixels: (0,12] → 1, (12,50] → 2, (50,∞) → 3. */
export function photoBucket(width: number, height: number): 1 | 2 | 3 {
  const pixels = integer(width, "width", 1) * integer(height, "height", 1);
  if (pixels <= 12_000_000n) return 1;
  if (pixels <= 50_000_000n) return 2;
  return 3;
}

export function pricePhoto(width: number, height: number, card: RateCardPrices): number {
  const prices = [card.photoBucket1Idr, card.photoBucket2Idr, card.photoBucket3Idr];
  return persistedInteger(integer(prices[photoBucket(width, height) - 1], "photo price"), "photo price");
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
  integer(width, "width", 1);
  integer(height, "height", 1);
  const shortest = Math.min(width, height);
  if (shortest <= 720) return { num: 1, den: 1 };
  if (shortest <= 2159) return { num: 3, den: 2 };
  return { num: 2, den: 1 };
}

/** Billable minutes: max(1, ceil(duration_ms / 60,000)). */
export function billableMinutes(durationMs: number): number {
  const minutes = ceilDivide(integer(durationMs, "duration_ms"), 60_000n);
  return persistedInteger(minutes > 0n ? minutes : 1n, "billable minutes");
}

function byteCeiling(bytes: number | null, card: RateCardPrices): bigint | null {
  const rate = integer(card.videoCeilingPerGbIdr, "video ceiling rate");
  const size = bytes === null ? null : integer(bytes, "bytes");
  return rate === 0n || size === null ? null : ceilDivide(rate * size, BigInt(BYTES_PER_GB));
}

/** Null means the ceiling is disabled or the file has no byte measurement. */
export function videoByteCeiling(bytes: number | null, card: RateCardPrices): number | null {
  const ceiling = byteCeiling(bytes, card);
  return ceiling === null ? null : persistedInteger(ceiling, "video byte ceiling");
}

function videoAmounts(
  width: number,
  height: number,
  durationMs: number,
  card: RateCardPrices,
  bytes: number | null,
): { minutes: number; durationIdr: bigint; chargedIdr: bigint; ceilingBound: boolean } {
  const minutes = billableMinutes(durationMs);
  const { num, den } = videoMultiplier(width, height);
  // Products may exceed 2^53 even when the final IDR charge is small.
  const durationIdr = ceilDivide(
    BigInt(minutes) * integer(card.videoPerMinuteIdr, "video minute price") * BigInt(num),
    BigInt(den),
  );
  const ceiling = byteCeiling(bytes, card);
  const ceilingBound = ceiling !== null && ceiling < durationIdr;
  return { minutes, durationIdr, chargedIdr: ceilingBound ? ceiling! : durationIdr, ceilingBound };
}

export function priceVideo(
  width: number,
  height: number,
  durationMs: number,
  card: RateCardPrices,
  bytes: number | null = null,
): number {
  return persistedInteger(videoAmounts(width, height, durationMs, card, bytes).chargedIdr, "video charge");
}

/** Byte allocations exclude the free band; even zero-rate bands retain quantities. */
export function bytesPerBracket(
  bytes: number,
  card: RateCardPrices,
): [number, number, number, number] {
  const size = integer(bytes, "billable bytes");
  const gb = BigInt(BYTES_PER_GB);
  const free = integer(card.bytesFreeGb, "free GB") * gb;
  const bounds = [card.bytesBracket1Gb, card.bytesBracket2Gb, card.bytesBracket3Gb].map(
    (value) => integer(value, "bracket GB") * gb,
  );
  if (bounds[0] > bounds[1] || bounds[1] > bounds[2]) {
    throw new PricingError("bytes bracket bounds must be non-decreasing");
  }
  const allocations: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < 4; i += 1) {
    const lower = i === 0 ? 0n : bounds[i - 1];
    const lo = lower > free ? lower : free;
    const upper = i === 3 || bounds[i] > size ? size : bounds[i];
    allocations[i] = persistedInteger(upper > lo ? upper - lo : 0n, "bracket bytes");
  }
  return allocations;
}

/** One exact ceil per progressive bracket, never floating-point products. */
export function bytesChargeIdr(bytes: number, card: RateCardPrices): number {
  const rates = [card.bytesRate1Idr, card.bytesRate2Idr, card.bytesRate3Idr, card.bytesRate4Idr];
  const allocations = bytesPerBracket(bytes, card);
  let total = 0n;
  for (let i = 0; i < 4; i += 1) {
    total += ceilDivide(integer(rates[i], "bracket rate") * BigInt(allocations[i]), BigInt(BYTES_PER_GB));
  }
  return persistedInteger(total, "bytes charge");
}

/** True when the mime prefix is a priced media kind. */
export function isPhotoMime(mime: string): boolean {
  return mime.startsWith("image/");
}
export function isVideoMime(mime: string): boolean {
  return mime.startsWith("video/");
}

interface QuoteItemQuantities {
  /** Photo counts: (0,12] / (12,50] / (50,∞) MP. */
  photos: [number, number, number];
  /** Video counts and billable minutes: ≤720 / 721–2159 / ≥2160 (short side). */
  videos: [number, number, number];
  videoMinutes: [number, number, number];
  videoCeilingBound: number;
  /** Decimal bytes, not GB, in the four priced brackets. */
  bytesBrackets: [number, number, number, number];
}

/**
 * v1 quantities remain readable but cannot reconstruct per-video rounding/caps.
 * v2 also freezes the pinned prices and sums of individually rounded duration
 * charges and final capped charges per tier. Photos × pinned prices +
 * videoChargedIdr reproduces items_idr. Historical JSON is never backfilled.
 */
export type QuoteItemBreakdown = QuoteItemQuantities & (
  | { v: 1 }
  | {
      v: 2;
      rateCard: RateCardPrices;
      videoDurationIdr: [number, number, number];
      videoChargedIdr: [number, number, number];
    }
);

function numberTuple(values: [bigint, bigint, bigint], label: string): [number, number, number] {
  return values.map((value) => persistedInteger(value, label)) as [number, number, number];
}

/** One calculation supplies both frozen totals and their item explanation. */
export function computeQuotePrice(
  rows: PriceableEntry[],
  card: RateCardPrices,
): { totals: QuoteTotals; breakdown: QuoteItemBreakdown & { v: 2 } } {
  for (const [key, value] of Object.entries(card)) integer(value, key);
  const photos: [bigint, bigint, bigint] = [0n, 0n, 0n];
  const videos: [bigint, bigint, bigint] = [0n, 0n, 0n];
  const videoMinutes: [bigint, bigint, bigint] = [0n, 0n, 0n];
  const videoDurationIdr: [bigint, bigint, bigint] = [0n, 0n, 0n];
  const videoChargedIdr: [bigint, bigint, bigint] = [0n, 0n, 0n];
  let videoCeilingBound = 0n;
  let bytes = 0n;
  let itemsIdr = 0n;
  for (const row of rows) {
    bytes += row.bytes === null ? 0n : integer(row.bytes, "bytes");
    if (isPhotoMime(row.mime)) {
      photos[photoBucket(row.width, row.height) - 1] += 1n;
      itemsIdr += BigInt(pricePhoto(row.width, row.height, card));
    } else if (isVideoMime(row.mime)) {
      if (row.durationMs === null) throw new PricingError("video entry missing duration_ms is not priceable");
      const amounts = videoAmounts(row.width, row.height, row.durationMs, card, row.bytes);
      const shortest = Math.min(row.width, row.height);
      const tier = shortest <= 720 ? 0 : shortest <= 2159 ? 1 : 2;
      videos[tier] += 1n;
      videoMinutes[tier] += BigInt(amounts.minutes);
      videoDurationIdr[tier] += amounts.durationIdr;
      videoChargedIdr[tier] += amounts.chargedIdr;
      if (amounts.ceilingBound) videoCeilingBound += 1n;
      itemsIdr += amounts.chargedIdr;
    } else {
      throw new PricingError(`entry with mime ${row.mime} is not priceable`);
    }
  }
  const billableBytes = persistedInteger(bytes, "billable bytes");
  const fixedFeeIdr = integer(card.fixedJobFeeIdr, "fixed fee");
  const bytesIdr = bytesChargeIdr(billableBytes, card);
  return {
    totals: {
      photoCount: persistedInteger(photos.reduce((sum, value) => sum + value, 0n), "photo count"),
      videoCount: persistedInteger(videos.reduce((sum, value) => sum + value, 0n), "video count"),
      bytes: billableBytes,
      fixedFeeIdr: persistedInteger(fixedFeeIdr, "fixed fee"),
      itemsIdr: persistedInteger(itemsIdr, "items charge"),
      bytesIdr,
      amountIdr: persistedInteger(fixedFeeIdr + itemsIdr + BigInt(bytesIdr), "quote amount"),
    },
    breakdown: {
      v: 2,
      rateCard: { ...card },
      photos: numberTuple(photos, "photo count"),
      videos: numberTuple(videos, "video count"),
      videoMinutes: numberTuple(videoMinutes, "video minutes"),
      videoDurationIdr: numberTuple(videoDurationIdr, "video duration charge"),
      videoChargedIdr: numberTuple(videoChargedIdr, "video charge"),
      videoCeilingBound: persistedInteger(videoCeilingBound, "ceiling count"),
      bytesBrackets: bytesPerBracket(billableBytes, card),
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
    const tuple = (value: unknown, length: number): value is number[] =>
      Array.isArray(value) && value.length === length && value.every(safe);
    if (!b || (b.v !== 1 && b.v !== 2)) return null;
    if (!tuple(b.photos, 3) || !tuple(b.videos, 3) || !tuple(b.videoMinutes, 3)) return null;
    if (!tuple(b.bytesBrackets, 4) || !safe(b.videoCeilingBound)) return null;
    if (b.v === 2) {
      if (!tuple(b.videoDurationIdr, 3) || !tuple(b.videoChargedIdr, 3)) return null;
      if (b.videoChargedIdr.some((value: number, i: number) => value > b.videoDurationIdr[i])) return null;
      const rateKeys: (keyof RateCardPrices)[] = [
        "photoBucket1Idr", "photoBucket2Idr", "photoBucket3Idr", "videoPerMinuteIdr",
        "fixedJobFeeIdr", "videoCeilingPerGbIdr", "bytesFreeGb", "bytesBracket1Gb",
        "bytesBracket2Gb", "bytesBracket3Gb", "bytesRate1Idr", "bytesRate2Idr",
        "bytesRate3Idr", "bytesRate4Idr",
      ];
      if (!b.rateCard || !rateKeys.every((key) => safe(b.rateCard[key]))) return null;
      if (b.rateCard.bytesBracket1Gb > b.rateCard.bytesBracket2Gb ||
          b.rateCard.bytesBracket2Gb > b.rateCard.bytesBracket3Gb) return null;
    }
    return b as QuoteItemBreakdown;
  } catch {
    return null;
  }
}
