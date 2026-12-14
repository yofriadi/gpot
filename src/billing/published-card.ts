/**
 * Canonical published pricing snapshot for the build-time prerendered landing
 * page (`/`), plus pure diff helpers used by the Admin Dashboard to detect
 * when live D1 rate cards diverge from what the landing page currently displays.
 */

import { priceBytes, type RateCardPrices } from "./pricing";
import { BYTES_PER_GB } from "./units";

/**
 * Published main rate card, snapshotted for the prerendered `/` landing page.
 *
 * Keep aligned with the active rate card in D1 whenever prices change,
 * then rebuild/redeploy (`pnpm run deploy`).
 */
export const PUBLISHED_RATE_CARD: RateCardPrices = {
  perGbIdr: 5_000,
  minOrderIdr: 10_000,
};

export interface LandingPricing {
  perGbIdr: number;
  minOrderIdr: number;
  /** Minimum album charge (or representative small delivery when minOrderIdr is 0). */
  fromAmountIdr: number;
  /** Representative 10 GB shoot delivery. */
  typicalMinIdr: number;
  /** Representative 30 GB shoot delivery. */
  typicalMaxIdr: number;
}

/** Computes all landing-page rates and representative examples through the real pricing engine. */
export function deriveLandingPricing(card: RateCardPrices = PUBLISHED_RATE_CARD): LandingPricing {
  const perGbIdr = priceBytes(BYTES_PER_GB, card.perGbIdr);
  const smallDelivery = priceBytes(3 * BYTES_PER_GB, card.perGbIdr);
  const typicalMinIdr = priceBytes(10 * BYTES_PER_GB, card.perGbIdr);
  const typicalMaxIdr = priceBytes(30 * BYTES_PER_GB, card.perGbIdr);

  return {
    perGbIdr,
    minOrderIdr: card.minOrderIdr,
    fromAmountIdr: card.minOrderIdr > 0 ? card.minOrderIdr : smallDelivery,
    typicalMinIdr,
    typicalMaxIdr,
  };
}

export type RateCardFieldKey = "perGbIdr" | "minOrderIdr";

export interface RateCardDiffEntry {
  field: RateCardFieldKey;
  adminValue: number;
  publishedValue: number;
}

export interface RateCardSyncResult {
  inSync: boolean;
  diffs: RateCardDiffEntry[];
}

export interface ActiveRateCardComparable {
  perGbIdr: number;
  minOrderIdr: number;
}

const RATE_CARD_FIELDS: readonly RateCardFieldKey[] = ["perGbIdr", "minOrderIdr"];

/** Compares the active D1 rate card against `PUBLISHED_RATE_CARD`. */
export function diffPublishedRateCard(
  activeCard: ActiveRateCardComparable,
  published: RateCardPrices = PUBLISHED_RATE_CARD,
): RateCardSyncResult {
  const diffs: RateCardDiffEntry[] = [];

  for (const field of RATE_CARD_FIELDS) {
    const adminValue = activeCard[field];
    const publishedValue = published[field];
    if (adminValue !== publishedValue) {
      diffs.push({ field, adminValue, publishedValue });
    }
  }

  return {
    inSync: diffs.length === 0,
    diffs,
  };
}

function formatNumLiteral(value: number): string {
  return value.toLocaleString("en-US").replace(/,/g, "_");
}

/** Formats a copy-ready `PUBLISHED_RATE_CARD` snippet for `src/billing/published-card.ts`. */
export function formatPublishedCardSnippet(activeCard: ActiveRateCardComparable): string {
  return [
    "export const PUBLISHED_RATE_CARD: RateCardPrices = {",
    `  perGbIdr: ${formatNumLiteral(activeCard.perGbIdr)},`,
    `  minOrderIdr: ${formatNumLiteral(activeCard.minOrderIdr)},`,
    "};",
  ].join("\n");
}
