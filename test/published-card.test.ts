import { describe, expect, it } from "vitest";
import { computeQuoteTotals } from "../src/billing/pricing";
import {
  deriveLandingPricing,
  diffPublishedRateCard,
  formatPublishedCardSnippet,
  PUBLISHED_RATE_CARD,
} from "../src/billing/published-card";

describe("Published landing rate card", () => {
  it("defines the single flat per-GB card with Rp 5k/GB and Rp 10k minimum", () => {
    expect(PUBLISHED_RATE_CARD).toEqual({
      perGbIdr: 5_000,
      minOrderIdr: 10_000,
    });

    const quote = computeQuoteTotals(
      [
        { mime: "image/jpeg", width: 4000, height: 3000, durationMs: null, bytes: 500_000_000 },
        { mime: "video/mp4", width: 1920, height: 1080, durationMs: 60_000, bytes: 500_000_000 },
      ],
      PUBLISHED_RATE_CARD,
    );
    expect(quote.fixedFeeIdr).toBe(0);
    expect(quote.itemsIdr).toBe(0);
    expect(quote.bytesIdr).toBe(5_000);
    expect(quote.amountIdr).toBe(5_000);
  });

  it("derives flat rate and benchmark estimates via the pricing engine", () => {
    const derived = deriveLandingPricing(PUBLISHED_RATE_CARD);
    expect(derived.perGbIdr).toBe(5_000);
    expect(derived.minOrderIdr).toBe(10_000);
    expect(derived.fromAmountIdr).toBe(10_000);
    // 10 GB shoot → 50,000
    expect(derived.typicalMinIdr).toBe(50_000);
    // 30 GB shoot → 150,000
    expect(derived.typicalMaxIdr).toBe(150_000);

    const noMin = deriveLandingPricing({ ...PUBLISHED_RATE_CARD, minOrderIdr: 0 });
    expect(noMin.minOrderIdr).toBe(0);
    expect(noMin.fromAmountIdr).toBe(15_000); // 3 GB × 5,000
  });

  it("detects when the active D1 rate card matches or diverges from PUBLISHED_RATE_CARD", () => {
    expect(
      diffPublishedRateCard({
        perGbIdr: 5_000,
        minOrderIdr: 10_000,
      }),
    ).toEqual({
      inSync: true,
      diffs: [],
    });

    const modified = diffPublishedRateCard({
      perGbIdr: 4_000,
      minOrderIdr: 0,
    });
    expect(modified.inSync).toBe(false);
    expect(modified.diffs).toEqual([
      { field: "perGbIdr", adminValue: 4_000, publishedValue: 5_000 },
      { field: "minOrderIdr", adminValue: 0, publishedValue: 10_000 },
    ]);
  });

  it("formats a copyable TypeScript snippet for the published rate card", () => {
    const snippet = formatPublishedCardSnippet({
      perGbIdr: 4_500,
      minOrderIdr: 15_000,
    });
    expect(snippet).toContain("perGbIdr: 4_500,");
    expect(snippet).toContain("minOrderIdr: 15_000,");
  });
});
