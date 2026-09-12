/**
 * Google-cost reference (billing spec: "Admin-editable rate card").
 *
 * Display-only reference shown next to every quote: what the same bytes would
 * cost per month as the CHEAPEST COVERING real Google One Indonesia plan,
 * versus the one-time service price — never part of the charged amount.
 *
 * Tier table (monthly prices, decimal GB/TB as Google One markets them —
 * 1 GB = 10⁹ bytes, 1 TB = 10¹² bytes). Provenance and as-of date:
 * docs/pricing-reference.md (July 2026 Indonesian lineup; Google's official
 * plans page is the source of truth and prices may shift — they did in
 * April 2025, when the 200 GB Standard tier was retired and the 400 GB /
 * 5 TB tiers were added in 2025–2026).
 *
 * Above 2 TB the reference is the cheaper of stacking 2 TB plans or stacking
 * 5 TB plans: min(ceil(bytes/2 TB) × 158.000, ceil(bytes/5 TB) × 309.000).
 */

import { BYTES_PER_GB, BYTES_PER_TB } from "./units";

/** One purchasable Google One tier: capacity in bytes, monthly IDR, label. */
export interface GoogleOneTier {
  /** Capacity in bytes (decimal GB/TB, as Google One markets them). */
  bytes: number;
  /** Monthly price in IDR (whole). */
  monthlyIdr: number;
  /** Human tier label, e.g. "Google One 100 GB". */
  label: string;
}


/** The real Google One Indonesia monthly tier table (constants; see header). */
export const GOOGLE_ONE_TIERS: readonly GoogleOneTier[] = [
  { bytes: 15 * BYTES_PER_GB, monthlyIdr: 0, label: "Google One Free 15 GB" },
  { bytes: 30 * BYTES_PER_GB, monthlyIdr: 14_500, label: "Google One 30 GB (Basic)" },
  { bytes: 100 * BYTES_PER_GB, monthlyIdr: 32_000, label: "Google One 100 GB (Lite)" },
  { bytes: 400 * BYTES_PER_GB, monthlyIdr: 75_000, label: "Google One 400 GB (AI Plus)" },
  { bytes: 2 * BYTES_PER_TB, monthlyIdr: 158_000, label: "Google One 2 TB" },
  { bytes: 5 * BYTES_PER_TB, monthlyIdr: 309_000, label: "Google One 5 TB (AI Pro)" },
];

const ceilDiv = (a: number, b: number) => Math.trunc((a + b - 1) / b);

/**
 * The cheapest covering Google One reference for `bytes`: the covering
 * single tier's monthly price, or — above 2 TB — the cheaper of ceil-stacked
 * 2 TB or 5 TB plans. Returns the monthly amount plus the tier label.
 * Non-positive/invalid bytes → the free tier (Rp 0).
 */
export function googleCostReference(bytes: number): { monthlyIdr: number; label: string } {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return { monthlyIdr: 0, label: GOOGLE_ONE_TIERS[0].label };
  }
  // Single covering tier, cheapest that still covers.
  for (const tier of GOOGLE_ONE_TIERS) {
    if (bytes <= tier.bytes) return { monthlyIdr: tier.monthlyIdr, label: tier.label };
  }
  // Above 5 TB: the cheaper of stacking 2 TB or 5 TB plans.
  const via2tb = ceilDiv(bytes, 2 * BYTES_PER_TB) * 158_000;
  const via5tb = ceilDiv(bytes, 5 * BYTES_PER_TB) * 309_000;
  return via5tb <= via2tb
    ? { monthlyIdr: via5tb, label: `${ceilDiv(bytes, 5 * BYTES_PER_TB)} × Google One 5 TB` }
    : { monthlyIdr: via2tb, label: `${ceilDiv(bytes, 2 * BYTES_PER_TB)} × Google One 2 TB` };
}

/**
 * Break-even months = ceil(service amount ÷ referenced monthly cost), whole
 * months (always rounds up: 400.000 ÷ 32.000 = 12.5 → 13). Null when the
 * monthly cost is 0 (the free band — Google is free there; no break-even to
 * show) or when no quote amount exists (live-ledger reference).
 */
export function breakevenMonths(amountIdr: number | null | undefined, monthlyCost: number): number | null {
  if (amountIdr === null || amountIdr === undefined || !Number.isFinite(amountIdr) || amountIdr <= 0) return null;
  if (!Number.isFinite(monthlyCost) || monthlyCost <= 0) return null;
  return Math.trunc((amountIdr + monthlyCost - 1) / monthlyCost);
}

/** The label pairing every quote view must carry (tier price + framing). */
export const GOOGLE_COST_LABEL =
  "Estimated Google One storage cost (monthly) vs one-time service price — not part of the charged amount";
