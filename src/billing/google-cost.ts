/**
 * Google-cost reference (billing spec: "Admin-editable rate card").
 *
 * Display-only margin reference shown next to every quote: what the same
 * bytes would cost as Google One storage per month (≈ Rp 90.000 per TB per
 * month) versus the one-time service price. Labeled "monthly (Google) vs
 * one-time (service)" in the UI — never part of the charged amount.
 */

export const GOOGLE_COST_PER_TB_MONTH_IDR = 90_000;
const BYTES_PER_TB = 1e12; // decimal TB, as Google One markets it

/** Estimated monthly Google storage cost for `bytes`, rounded to whole IDR. */
export function googleCostReferenceIdr(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.round((bytes / BYTES_PER_TB) * GOOGLE_COST_PER_TB_MONTH_IDR);
}

/** The fixed label pairing every quote view must carry. */
export const GOOGLE_COST_LABEL =
  "Estimated Google storage cost ≈ Rp 90.000 / TB / month (monthly, Google) vs one-time service price";
