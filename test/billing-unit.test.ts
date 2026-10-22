/**
 * Unit tests (task 5.1) for the pure billing functions: the Drive folder URL
 * parser and the pricing engine. No D1/network needed.
 */

import { describe, expect, it } from "vitest";
import { parseDriveFolderUrl, isDriveFolderUrl, DriveUrlError } from "../src/billing/drive-url";
import { HttpDriveClient, toRfc3339 } from "../src/billing/drive";
import {
  photoBucket,
  pricePhoto,
  priceVideo,
  billableMinutes,
  videoMultiplier,
  bytesChargeIdr,
  computeQuoteTotals,
  type RateCardPrices,
} from "../src/billing/pricing";
import {
  googleCostReference,
  breakevenMonths,
  GOOGLE_COST_LABEL,
  GOOGLE_ONE_TIERS,
} from "../src/billing/google-cost";
import { BYTES_PER_GB, BYTES_PER_TB } from "../src/billing/units";

const GB = BYTES_PER_GB;
const TB = BYTES_PER_TB;

/** v1 draft card (migration 0004 seed) — all pricing-v2 knobs zero. */
const V1_CARD: RateCardPrices = {
  photoBucket1Idr: 2000,
  photoBucket2Idr: 4000,
  photoBucket3Idr: 6000,
  videoPerMinuteIdr: 1000,
  fixedJobFeeIdr: 0,
  videoCeilingPerGbIdr: 0,
  bytesFreeGb: 0,
  bytesBracket1Gb: 30,
  bytesBracket2Gb: 100,
  bytesBracket3Gb: 400,
  bytesRate1Idr: 0,
  bytesRate2Idr: 0,
  bytesRate3Idr: 0,
  bytesRate4Idr: 0,
};

/** v2 seeded card (migration 0005) — superseded by v3, kept for history-pin tests. */
const V2_CARD: RateCardPrices = {
  photoBucket1Idr: 25,
  photoBucket2Idr: 50,
  photoBucket3Idr: 100,
  videoPerMinuteIdr: 40,
  fixedJobFeeIdr: 50_000,
  videoCeilingPerGbIdr: 3000,
  bytesFreeGb: 15,
  bytesBracket1Gb: 30,
  bytesBracket2Gb: 100,
  bytesBracket3Gb: 400,
  bytesRate1Idr: 12_000,
  bytesRate2Idr: 8000,
  bytesRate3Idr: 3000,
  bytesRate4Idr: 1250,
};

/** v3 seeded card (migration 0008) — the pure-scaling revision. */
const V3_CARD: RateCardPrices = {
  photoBucket1Idr: 25,
  photoBucket2Idr: 50,
  photoBucket3Idr: 100,
  videoPerMinuteIdr: 40,
  fixedJobFeeIdr: 0,
  videoCeilingPerGbIdr: 3000,
  bytesFreeGb: 0,
  bytesBracket1Gb: 30,
  bytesBracket2Gb: 100,
  bytesBracket3Gb: 400,
  bytesRate1Idr: 12_000,
  bytesRate2Idr: 6_000,
  bytesRate3Idr: 4_000,
  bytesRate4Idr: 1_500,
};

/** v4 seeded card (migration 0009) — every monetary rate of v3 halved. */
const V4_CARD: RateCardPrices = {
  photoBucket1Idr: 12,
  photoBucket2Idr: 25,
  photoBucket3Idr: 50,
  videoPerMinuteIdr: 20,
  fixedJobFeeIdr: 0,
  videoCeilingPerGbIdr: 1500,
  bytesFreeGb: 0,
  bytesBracket1Gb: 30,
  bytesBracket2Gb: 100,
  bytesBracket3Gb: 400,
  bytesRate1Idr: 6_000,
  bytesRate2Idr: 3_000,
  bytesRate3Idr: 2_000,
  bytesRate4Idr: 750,
};

// The old `CARD` name stays as an alias for the v1 fixtures.
const CARD = V1_CARD;
describe("Drive folder URL parser", () => {
  it("accepts /drive/folders/<id>", () => {
    expect(parseDriveFolderUrl("https://drive.google.com/drive/folders/abc123XYZ_-")).toEqual({
      kind: "folder",
      folderId: "abc123XYZ_-",
    });
  });

  it("accepts /drive/u/N/folders/<id>", () => {
    expect(parseDriveFolderUrl("https://drive.google.com/drive/u/0/folders/abc123XYZ_-")).toEqual({
      kind: "folder",
      folderId: "abc123XYZ_-",
    });
    expect(parseDriveFolderUrl("https://drive.google.com/drive/u/2/folders/abc123XYZ_-")).toEqual({
      kind: "folder",
      folderId: "abc123XYZ_-",
    });
  });

  it("accepts ?resourcekey= and strips it", () => {
    expect(
      parseDriveFolderUrl("https://drive.google.com/drive/folders/abc123XYZ_-?resourcekey=0-xyz"),
    ).toEqual({ kind: "folder", folderId: "abc123XYZ_-" });
  });

  it("accepts open?id=<id> as needing resolution", () => {
    expect(parseDriveFolderUrl("https://drive.google.com/open?id=abc123XYZ_-")).toEqual({
      kind: "open-id",
      fileId: "abc123XYZ_-",
    });
  });

  it("rejects non-https", () => {
    expect(() => parseDriveFolderUrl("http://drive.google.com/drive/folders/abc123XYZ_-")).toThrow(
      DriveUrlError,
    );
  });

  it("rejects non-Drive hosts", () => {
    expect(() => parseDriveFolderUrl("https://example.com/drive/folders/abc123XYZ_-")).toThrow(
      DriveUrlError,
    );
  });

  it("rejects file links", () => {
    expect(() => parseDriveFolderUrl("https://drive.google.com/file/d/abc123XYZ_-/view")).toThrow(
      DriveUrlError,
    );
  });

  it("accepts and strips extraneous query params like ?usp=sharing", () => {
    expect(
      parseDriveFolderUrl("https://drive.google.com/drive/folders/abc123XYZ_-?usp=sharing"),
    ).toEqual({ kind: "folder", folderId: "abc123XYZ_-" });
    expect(parseDriveFolderUrl("https://drive.google.com/open?id=abc123XYZ_-&authuser=0")).toEqual({
      kind: "open-id",
      fileId: "abc123XYZ_-",
    });
  });

  it("rejects malformed folder ids", () => {
    expect(() => parseDriveFolderUrl("https://drive.google.com/drive/folders/a")).toThrow(
      DriveUrlError,
    );
  });

  it("rejects garbage", () => {
    expect(() => parseDriveFolderUrl("not a url")).toThrow(DriveUrlError);
    expect(() => parseDriveFolderUrl("")).toThrow(DriveUrlError);
  });

  it("isDriveFolderUrl reflects parse success", () => {
    expect(isDriveFolderUrl("https://drive.google.com/drive/folders/abc123XYZ_-")).toBe(true);
    expect(isDriveFolderUrl("https://photos.app.goo.gl/xyz")).toBe(false);
  });
});

describe("incremental-pass cursor formatting (RFC 3339)", () => {
  it("converts the stored SQLite UTC stamp to RFC 3339 for the Drive query", () => {
    // The ledger stores "YYYY-MM-DD HH:MM:SS"; Drive requires RFC 3339.
    expect(toRfc3339("2026-08-01 00:00:00")).toBe("2026-08-01T00:00:00Z");
    expect(toRfc3339("2026-12-31 23:59:59")).toBe("2026-12-31T23:59:59Z");
  });

  it("HttpDriveClient emits an RFC 3339 modifiedTime filter", async () => {
    let capturedQ = "";
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      capturedQ = new URL(String(input)).searchParams.get("q") ?? "";
      return new Response(JSON.stringify({ files: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    try {
      const client = new HttpDriveClient(async () => "token");
      await client.listFiles("folderId", { incrementalCursor: "2026-08-01 00:00:00" });
      // The cursor must be RFC 3339 — a bare "YYYY-MM-DD HH:MM:SS" is a 400.
      expect(capturedQ).toContain("modifiedTime > '2026-08-01T00:00:00Z'");
      expect(capturedQ).not.toContain("2026-08-01 00:00:00");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("pricing engine — photo buckets", () => {
  it("prices exactly 12.0 MP in the (0,12] bucket", () => {
    // 4000×3000 = 12,000,000 px = exactly 12.0 MP → bucket 1.
    expect(photoBucket(4000, 3000)).toBe(1);
    expect(pricePhoto(4000, 3000, CARD)).toBe(2000);
  });

  it("prices just above 12 MP in bucket 2", () => {
    // 4001×3000 = 12,003,000 px → bucket 2.
    expect(photoBucket(4001, 3000)).toBe(2);
    expect(pricePhoto(4001, 3000, CARD)).toBe(4000);
  });

  it("prices exactly 50 MP in bucket 2", () => {
    expect(photoBucket(10000, 5000)).toBe(2); // exactly 50,000,000
    expect(pricePhoto(10000, 5000, CARD)).toBe(4000);
  });

  it("prices above 50 MP in bucket 3", () => {
    expect(photoBucket(10001, 5000)).toBe(3);
    expect(pricePhoto(10001, 5000, CARD)).toBe(6000);
  });
  it("prices 4-tier photo buckets: social (≤4MP), phone (4-14MP), pro (14-36MP), extreme (>36MP)", () => {
    const cleanCard: RateCardPrices = {
      photoBucket1Idr: 20,
      photoBucket2Idr: 35,
      photoBucket3Idr: 65,
      photoBucket4Idr: 130,
      videoPerMinuteIdr: 300,
      videoCeilingPerGbIdr: 5000,
    };
    // 2000x2000 = 4 MP -> Bucket 1 (social/web)
    expect(photoBucket(2000, 2000, 4)).toBe(1);
    expect(pricePhoto(2000, 2000, cleanCard)).toBe(20);

    // 4000x3000 = 12 MP -> Bucket 2 (phone camera)
    expect(photoBucket(4000, 3000, 4)).toBe(2);
    expect(pricePhoto(4000, 3000, cleanCard)).toBe(35);

    // 6240x4160 = 25.96 MP (Fujifilm 26MP) -> Bucket 3 (pro mirrorless)
    expect(photoBucket(6240, 4160, 4)).toBe(3);
    expect(pricePhoto(6240, 4160, cleanCard)).toBe(65);

    // 9504x6336 = 60.2 MP (Sony 61MP) -> Bucket 4 (extreme specialized)
    expect(photoBucket(9504, 6336, 4)).toBe(4);
    expect(pricePhoto(9504, 6336, cleanCard)).toBe(130);
    // Exact pixel boundaries for 4 tiers
    expect(photoBucket(4000, 1000, 4)).toBe(1); // exactly 4,000,000 px
    expect(photoBucket(4000001, 1, 4)).toBe(2); // 4,000,001 px
    expect(photoBucket(7000, 2000, 4)).toBe(2); // exactly 14,000,000 px
    expect(photoBucket(14000001, 1, 4)).toBe(3); // 14,000,001 px
    expect(photoBucket(6000, 6000, 4)).toBe(3); // exactly 36,000,000 px
    expect(photoBucket(36000001, 1, 4)).toBe(4); // 36,000,001 px

    // 4-tier card with photoBucket4Idr = 0 (free tier 4) still operates in 4-tier mode
    expect(pricePhoto(36000001, 1, { ...cleanCard, photoBucket4Idr: 0 })).toBe(0);
  });

  it("4-tier card ignores fee and storage even if present on card object", () => {
    const cleanCardWithFee: RateCardPrices = {
      photoBucket1Idr: 20,
      photoBucket2Idr: 35,
      photoBucket3Idr: 65,
      photoBucket4Idr: 130,
      videoPerMinuteIdr: 300,
      videoCeilingPerGbIdr: 5000,
      fixedJobFeeIdr: 50_000,
      bytesRate1Idr: 6_000,
    };
    const totals = computeQuoteTotals([
      { mime: "image/jpeg", width: 2000, height: 2000, durationMs: null, bytes: 10 * GB },
    ], cleanCardWithFee);
    expect(totals.fixedFeeIdr).toBe(0);
    expect(totals.bytesIdr).toBe(0);
    expect(totals.amountIdr).toBe(20);
  });

  it("3-tier card (omitting photoBucket4Idr) still charges fee and storage", () => {
    const threeTierCard: RateCardPrices = {
      photoBucket1Idr: 25,
      photoBucket2Idr: 50,
      photoBucket3Idr: 100,
      videoPerMinuteIdr: 40,
      videoCeilingPerGbIdr: 3000,
      fixedJobFeeIdr: 50_000,
      bytesFreeGb: 15,
      bytesBracket1Gb: 30,
      bytesBracket2Gb: 100,
      bytesBracket3Gb: 400,
      bytesRate1Idr: 12_000,
      bytesRate2Idr: 8000,
      bytesRate3Idr: 3000,
      bytesRate4Idr: 1250,
    };
    const totals = computeQuoteTotals([
      { mime: "image/jpeg", width: 4000, height: 3000, durationMs: null, bytes: 20 * GB },
    ], threeTierCard);
    expect(totals.fixedFeeIdr).toBe(50_000);
    expect(totals.bytesIdr).toBe(60_000); // (20-15) * 12,000 = 60,000
    expect(totals.itemsIdr).toBe(25);
    expect(totals.amountIdr).toBe(50_000 + 60_000 + 25);
  });
});

describe("pricing engine — video minutes and tiers", () => {
  it("60s bills as 1 minute", () => {
    expect(billableMinutes(60_000)).toBe(1);
  });
  it("61s bills as 2 minutes", () => {
    expect(billableMinutes(61_000)).toBe(2);
  });
  it("1ms bills as 1 minute (minimum)", () => {
    expect(billableMinutes(1)).toBe(1);
  });

  it("tiers at the 720 boundary → ×1", () => {
    expect(videoMultiplier(1280, 720)).toEqual({ num: 1, den: 1 }); // 720p
    expect(videoMultiplier(720, 720)).toEqual({ num: 1, den: 1 });
  });
  it("tiers at the 721 boundary → ×1.5", () => {
    expect(videoMultiplier(721, 721)).toEqual({ num: 3, den: 2 });
    expect(videoMultiplier(1282, 721)).toEqual({ num: 3, den: 2 });
  });
  it("tiers at the 2159 boundary → ×1.5", () => {
    expect(videoMultiplier(2159, 2159)).toEqual({ num: 3, den: 2 });
    expect(videoMultiplier(3839, 2159)).toEqual({ num: 3, den: 2 });
  });
  it("tiers at the 2160 boundary → ×2", () => {
    expect(videoMultiplier(3840, 2160)).toEqual({ num: 2, den: 1 }); // 4K
    expect(videoMultiplier(2160, 2160)).toEqual({ num: 2, den: 1 });
  });

  it("handles vertical video via the short dimension (normative example)", () => {
    // 1080×2400 vertical, 95,000 ms → minutes 2, short side 1080 → tier 721–2159 → ×1.5.
    expect(billableMinutes(95_000)).toBe(2);
    expect(videoMultiplier(1080, 2400)).toEqual({ num: 3, den: 2 });
    // ceil(2 × 1000 × 1.5) = 3000
    expect(priceVideo(1080, 2400, 95_000, CARD)).toBe(3000);
  });

  it("odd unit price at ×1.5 is exact (no float drift)", () => {
    const odd: RateCardPrices = { ...CARD, videoPerMinuteIdr: 1001 };
    // 2 minutes, tier ×1.5 → ceil(2 × 1001 × 1.5) = ceil(3003.0) = 3003.
    expect(priceVideo(1280, 721, 120_000, odd)).toBe(3003);
  });

  it("base tier has no multiplier", () => {
    // 640×480, 90,000 ms → minutes 2, ×1 → 2 × 1000 = 2000.
    expect(priceVideo(640, 480, 90_000, CARD)).toBe(2000);
  });

  it("4K tier doubles", () => {
    // 3840×2160, 60,000 ms → minutes 1, ×2 → 2000.
    expect(priceVideo(3840, 2160, 60_000, CARD)).toBe(2000);
  });
});

describe("pricing engine — totals", () => {
  it("sums exact integer totals across photos and videos (v1 zero-knob card)", () => {
    const totals = computeQuoteTotals(
      [
        { mime: "image/jpeg", width: 4000, height: 3000, durationMs: null, bytes: 100 }, // 2000
        { mime: "image/png", width: 10001, height: 5000, durationMs: null, bytes: 200 }, // 6000
        { mime: "video/mp4", width: 1080, height: 2400, durationMs: 95_000, bytes: 300 }, // 3000
      ],
      V1_CARD,
    );
    expect(totals).toEqual({
      photoCount: 2,
      videoCount: 1,
      bytes: 600,
      amountIdr: 11000,
      fixedFeeIdr: 0,
      itemsIdr: 11000,
      bytesIdr: 0,
    });
    // Component invariant: the total is the exact component sum.
    expect(totals.amountIdr).toBe(totals.fixedFeeIdr + totals.itemsIdr + totals.bytesIdr);
  });
  it("clean-room 4-tier pricing: sums exact photo + video charges with no fixed fee and no storage tier", () => {
    const cleanCard: RateCardPrices = {
      photoBucket1Idr: 20,
      photoBucket2Idr: 35,
      photoBucket3Idr: 65,
      photoBucket4Idr: 130,
      videoPerMinuteIdr: 300,
      videoCeilingPerGbIdr: 5000,
    };
    const totals = computeQuoteTotals(
      [
        { mime: "image/jpeg", width: 2000, height: 2000, durationMs: null, bytes: 1_000_000 }, // Tier 1 (4MP): 20
        { mime: "image/jpeg", width: 4000, height: 3000, durationMs: null, bytes: 4_000_000 }, // Tier 2 (12MP): 35
        { mime: "image/jpeg", width: 6240, height: 4160, durationMs: null, bytes: 20_000_000 }, // Tier 3 (26MP Fuji): 65
        { mime: "image/jpeg", width: 9504, height: 6336, durationMs: null, bytes: 60_000_000 }, // Tier 4 (60MP): 130
        { mime: "video/mp4", width: 1080, height: 1920, durationMs: 120_000, bytes: 500_000_000 }, // 2 min 1080p: 2 * 300 * 1.5 = 900 (ceiling 2500 does not bind)
      ],
      cleanCard,
    );
    expect(totals).toEqual({
      photoCount: 4,
      videoCount: 1,
      bytes: 585_000_000,
      amountIdr: 1150, // 20 + 35 + 65 + 130 + 900 = 1150
      fixedFeeIdr: 0,
      itemsIdr: 1150,
      bytesIdr: 0,
    });
    expect(totals.amountIdr).toBe(totals.itemsIdr);
  });

  it("empty ledger totals zero", () => {
    expect(computeQuoteTotals([], V1_CARD)).toEqual({
      photoCount: 0,
      videoCount: 0,
      bytes: 0,
      amountIdr: 0,
      fixedFeeIdr: 0,
      itemsIdr: 0,
      bytesIdr: 0,
    });
  });

  it("rejects non-priceable mimes", () => {
    expect(() =>
      computeQuoteTotals(
        [{ mime: "application/pdf", width: 1, height: 1, durationMs: null, bytes: 1 }],
        V1_CARD,
      ),
    ).toThrow();
  });
});

describe("pricing engine — per-video byte ceiling", () => {
  it("caps a low-bitrate clip: 200 min × 0.5 GB → 1,500 not 8,000", () => {
    // Duration amount 200 × 40 × 1 = 8,000; ceiling ceil(3000 × 0.5) = 1,500.
    expect(priceVideo(1280, 720, 200 * 60_000, V2_CARD, 0.5 * GB)).toBe(1500);
  });

  it("ceiling 0 disables the cap (v1 semantics)", () => {
    expect(priceVideo(1280, 720, 200 * 60_000, V1_CARD, 0.5 * GB)).toBe(200_000); // 200 × 1000
  });

  it("null bytes prices at the duration amount only (ceiling not applied)", () => {
    expect(priceVideo(1280, 720, 200 * 60_000, V2_CARD, null)).toBe(8000); // 200 × 40, uncapped
  });

  it("high-bitrate clips stay at their duration amount (ceiling does not bind)", () => {
    // 1 min 1080p, 2 GB → ceiling ceil(3000×2) = 6,000 > duration 60 → 60.
    expect(priceVideo(1280, 721, 60_000, V2_CARD, 2 * GB)).toBe(60);
  });

  it("a null-bytes video contributes 0 to the quote's total bytes", () => {
    const totals = computeQuoteTotals(
      [
        { mime: "video/mp4", width: 1280, height: 720, durationMs: 60_000, bytes: null },
        { mime: "image/jpeg", width: 100, height: 100, durationMs: null, bytes: 5 * GB },
      ],
      V2_CARD,
    );
    expect(totals.bytes).toBe(5 * GB);
  });
});

describe("pricing engine — bytes brackets (bytesChargeIdr)", () => {
  it("spec scenario: 42 GB → 276,000", () => {
    // (15,30] at 12,000 = 180,000 + (30,42] at 8,000 = 96,000 → 276,000.
    expect(bytesChargeIdr(42 * GB, V2_CARD)).toBe(276_000);
  });

  it("spec scenario: 60 GB with a zero rate 1 → 240,000", () => {
    const card: RateCardPrices = { ...V2_CARD, bytesRate1Idr: 0 };
    // (15,30] free (rate 0) + (30,60] at 8,000 = 240,000.
    expect(bytesChargeIdr(60 * GB, card)).toBe(240_000);
  });

  it("free band past a boundary empties lower brackets: free=50, 60 GB → 80,000", () => {
    const card: RateCardPrices = { ...V2_CARD, bytesFreeGb: 50 };
    // Bracket 1 (upper 30 ≤ 50) empty; bracket 2 charges (50,60] → 10 × 8,000.
    expect(bytesChargeIdr(60 * GB, card)).toBe(80_000);
  });

  it("within the free band → 0 (8 GB, free 15)", () => {
    expect(bytesChargeIdr(8 * GB, V2_CARD)).toBe(0);
  });

  it("exactly 15 GB (free band boundary) → 0", () => {
    expect(bytesChargeIdr(15 * GB, V2_CARD)).toBe(0);
  });

  it("exactly 30 GB → only bracket 1 charged", () => {
    expect(bytesChargeIdr(30 * GB, V2_CARD)).toBe(180_000); // 15 × 12,000
  });

  it("exactly 100 GB → brackets 1+2", () => {
    expect(bytesChargeIdr(100 * GB, V2_CARD)).toBe(180_000 + 70 * 8000); // 740,000
  });

  it("exactly 400 GB → brackets 1+2+3", () => {
    expect(bytesChargeIdr(400 * GB, V2_CARD)).toBe(180_000 + 560_000 + 300 * 3000); // 1,640,000
  });

  it("per-bracket ceil exactness: 1.5 GB in bracket 1 at a rate of 1 → 2", () => {
    const card: RateCardPrices = { ...V2_CARD, bytesFreeGb: 0, bytesRate1Idr: 1 };
    expect(bytesChargeIdr(1.5 * GB, card)).toBe(2); // ceil(1 × 1.5)
  });

  it("zero rates make every bracket free", () => {
    const allZero: RateCardPrices = {
      ...V2_CARD,
      bytesRate1Idr: 0,
      bytesRate2Idr: 0,
      bytesRate3Idr: 0,
      bytesRate4Idr: 0,
    };
    expect(bytesChargeIdr(1e15, allZero)).toBe(0);
  });

  it("zero bytes costs zero; negative bytes are rejected", () => {
    expect(bytesChargeIdr(0, V2_CARD)).toBe(0);
    expect(() => bytesChargeIdr(-5, V2_CARD)).toThrow(/safe integer/);
  });

  it("boundary invariant: every exact tier fill ≤ 30 months of that tier (seeded v3 rates)", () => {
    // bytes charge at the exact purchasable-tier fills must stay within 30
    // months of that tier's monthly Google price. The bound is a regression
    // guard against drift, not a marketing claim — quote views compute
    // per-quote break-even months from the live card.
    const fills: Array<{ bytes: number; monthlyIdr: number }> = [
      { bytes: 30 * GB, monthlyIdr: 14_500 },
      { bytes: 100 * GB, monthlyIdr: 32_000 },
      { bytes: 400 * GB, monthlyIdr: 75_000 },
      { bytes: 2 * TB, monthlyIdr: 158_000 },
      { bytes: 5 * TB, monthlyIdr: 309_000 },
    ];
    for (const { bytes, monthlyIdr } of fills) {
      const charge = bytesChargeIdr(bytes, V3_CARD);
      expect(charge, `fill ${(bytes / GB).toFixed(0)} GB`).toBeLessThanOrEqual(30 * monthlyIdr);
    }
    // Spot-check the documented check-table values (v3 seed, free band 0):
    // 30 GB → 360,000 (24.8 mo); 100 GB → 780,000 (24.4 mo);
    // 400 GB → 1,980,000 (26.4 mo); 2 TB → 4,380,000 (27.7 mo);
    // 5 TB → 8,880,000 (28.7 mo).
    expect(bytesChargeIdr(30 * GB, V3_CARD)).toBe(360_000); // ≤ 435,000
    expect(bytesChargeIdr(100 * GB, V3_CARD)).toBe(780_000); // ≤ 960,000
    expect(bytesChargeIdr(400 * GB, V3_CARD)).toBe(1_980_000); // ≤ 2,250,000
    expect(bytesChargeIdr(2 * TB, V3_CARD)).toBe(4_380_000); // ≤ 4,740,000
    expect(bytesChargeIdr(5 * TB, V3_CARD)).toBe(8_880_000); // ≤ 9,270,000
  });

  it("v3 seed: no free band — every GB charges from the first byte", () => {
    expect(bytesChargeIdr(1.9 * GB, V3_CARD)).toBe(22_800); // ceil(1.9 × 12,000)
    expect(bytesChargeIdr(8 * GB, V3_CARD)).toBe(96_000);
    expect(bytesChargeIdr(15 * GB, V3_CARD)).toBe(180_000); // was 0 on the v2 seed
  });

  it("boundary invariant: every exact tier fill ≤ 30 months of that tier (seeded v4 rates)", () => {
    // v4 (migration 0009) halves every v3 monetary rate; the guard bound is
    // unchanged and every fill now sits far inside it.
    const fills: Array<{ bytes: number; monthlyIdr: number }> = [
      { bytes: 30 * GB, monthlyIdr: 14_500 },
      { bytes: 100 * GB, monthlyIdr: 32_000 },
      { bytes: 400 * GB, monthlyIdr: 75_000 },
      { bytes: 2 * TB, monthlyIdr: 158_000 },
      { bytes: 5 * TB, monthlyIdr: 309_000 },
    ];
    for (const { bytes, monthlyIdr } of fills) {
      const charge = bytesChargeIdr(bytes, V4_CARD);
      expect(charge, `fill ${(bytes / GB).toFixed(0)} GB`).toBeLessThanOrEqual(30 * monthlyIdr);
    }
    // Spot-check the documented v4 check-table values (migration 0009 header):
    // 30 GB → 180,000 (12.4 mo); 100 GB → 390,000 (12.2 mo);
    // 400 GB → 990,000 (13.2 mo); 2 TB → 2,190,000 (13.9 mo);
    // 5 TB → 4,440,000 (14.4 mo).
    expect(bytesChargeIdr(30 * GB, V4_CARD)).toBe(180_000);
    expect(bytesChargeIdr(100 * GB, V4_CARD)).toBe(390_000);
    expect(bytesChargeIdr(400 * GB, V4_CARD)).toBe(990_000);
    expect(bytesChargeIdr(2 * TB, V4_CARD)).toBe(2_190_000);
    expect(bytesChargeIdr(5 * TB, V4_CARD)).toBe(4_440_000);
  });

  it("v4 seed: halved items — photo-heavy folder (1,400 × 26 MP, 15 GB)", () => {
    // 26 MP → bucket 2 (12-50]: items 1,400 × 25 = 35,000;
    // bytes ceil(6,000 × 15) = 90,000 → 125,000.
    const rows = Array.from({ length: 1400 }, () => ({
      mime: "image/jpeg",
      width: 4160,
      height: 6240, // 25.96 MP → bucket 2
      durationMs: null,
      bytes: Math.floor((15 * GB) / 1400),
    }));
    const totals = computeQuoteTotals(rows, V4_CARD);
    expect(totals.photoCount).toBe(1400);
    expect(totals.itemsIdr).toBe(35_000);
    expect(totals.bytesIdr).toBe(90_000);
    expect(totals.amountIdr).toBe(125_000);
  });

  it("bracket upper bounds are rate-card data (custom bounds)", () => {
    // Move the bounds to 20 / 50 / 400 GB; the four rates are unchanged.
    const card: RateCardPrices = {
      ...V2_CARD,
      bytesBracket1Gb: 20,
      bytesBracket2Gb: 50,
      bytesBracket3Gb: 400,
    };
    // (15,20] = 5 GB × 12,000 = 60,000; (20,40] = 20 GB × 8,000 = 160,000.
    expect(bytesChargeIdr(40 * GB, card)).toBe(60_000 + 160_000);
  });
});

describe("pricing engine — components + fixed fee", () => {
  it("adds the fixed fee exactly once and returns the component split", () => {
    const totals = computeQuoteTotals(
      [
        { mime: "image/jpeg", width: 4000, height: 3000, durationMs: null, bytes: 4 * GB },
        { mime: "video/mp4", width: 1280, height: 720, durationMs: 200 * 60_000, bytes: 0.5 * GB },
      ],
      V2_CARD,
    );
    // items: photo 25 + video min(8,000, 1,500) = 1,525; bytes: 4.5 GB ≤ 15 free.
    expect(totals.fixedFeeIdr).toBe(50_000);
    expect(totals.itemsIdr).toBe(1525);
    expect(totals.bytesIdr).toBe(0);
    expect(totals.amountIdr).toBe(51_525);
  });

  it("test-folder worked example: 6 videos, 1.9 GB, ~127 min each — pure scaling (v3)", () => {
    const rows = Array.from({ length: 6 }, () => ({
      mime: "video/mp4",
      width: 1280,
      height: 720,
      durationMs: 127 * 60_000,
      bytes: Math.round((1.9 * GB) / 6),
    }));
    const totals = computeQuoteTotals(rows, V3_CARD);
    // v3: fee 0 (removed); items 6 × min(127×40=5,080, ceil(3000×0.3167 GB)=951) = 5,706;
    // bytes: 6 × 316,666,667 = 1,900,000,002 B → ceil(12000 × 1.900000002) = 22,801.
    expect(totals.fixedFeeIdr).toBe(0);
    expect(totals.amountIdr).toBe(totals.fixedFeeIdr + totals.itemsIdr + totals.bytesIdr);
    expect(totals.bytesIdr).toBe(22_801);
    expect(totals.itemsIdr).toBe(5_706);
    expect(totals.amountIdr).toBe(28_507);
    expect(totals.amountIdr).toBeGreaterThan(0);
    expect(totals.amountIdr).toBeLessThan(762_000); // versus the v1 disaster price
  });
});

describe("backward-compat invariance (zero-knob card reproduces v1)", () => {
  it("v1 amounts on identical fixtures: photos, vertical video, odd-unit ×1.5 → 3003", () => {
    const rows = [
      { mime: "image/jpeg", width: 4000, height: 3000, durationMs: null, bytes: 3_000_000 },
      { mime: "image/png", width: 10001, height: 5000, durationMs: null, bytes: 9_000_000 },
      { mime: "video/mp4", width: 1080, height: 2400, durationMs: 95_000, bytes: 10_000_000 },
    ];
    // Old engine's outputs for the same fixtures: 2000 + 6000 + 3000 = 11,000.
    const totals = computeQuoteTotals(rows, V1_CARD);
    expect(totals.amountIdr).toBe(11_000);
    expect(totals.fixedFeeIdr).toBe(0);
    expect(totals.bytesIdr).toBe(0);
    expect(totals.itemsIdr).toBe(11_000);
  });

  it("odd unit price at ×1.5 still yields exactly 3003 with the ceiling disabled", () => {
    const odd: RateCardPrices = { ...V1_CARD, videoPerMinuteIdr: 1001 };
    expect(priceVideo(1280, 721, 120_000, odd, null)).toBe(3003);
    // Zero ceiling rate means the explicit bytes input must not change it.
    expect(priceVideo(1280, 721, 120_000, odd, 123_456)).toBe(3003);
  });

  it("a v1-pinned card with bytes present never charges bytes and never caps", () => {
    const rows = [
      { mime: "video/mp4", width: 1280, height: 720, durationMs: 500 * 60_000, bytes: 600 * GB },
    ];
    const totals = computeQuoteTotals(rows, V1_CARD);
    expect(totals.amountIdr).toBe(500_000); // 500 min × 1000, uncapped
    expect(totals.bytesIdr).toBe(0); // all rates 0
    expect(totals.fixedFeeIdr).toBe(0);
  });
});

describe("Google One tier reference", () => {
  it("exposes the July-2026 Indonesian tier table", () => {
    expect(GOOGLE_ONE_TIERS.map((t) => t.monthlyIdr)).toEqual([
      0, 14_500, 32_000, 75_000, 158_000, 309_000,
    ]);
    expect(GOOGLE_ONE_TIERS.map((t) => t.bytes)).toEqual([
      15 * GB,
      30 * GB,
      100 * GB,
      400 * GB,
      2 * TB,
      5 * TB,
    ]);
  });

  it("1.9 GB → Free tier Rp 0, no break-even", () => {
    expect(googleCostReference(1.9 * GB)).toEqual({
      monthlyIdr: 0,
      label: "Google One Free 15 GB",
    });
    expect(breakevenMonths(400_000, 0)).toBeNull();
  });

  it("42 GB → 100 GB tier at 32,000", () => {
    expect(googleCostReference(42 * GB).monthlyIdr).toBe(32_000);
    expect(googleCostReference(42 * GB).label).toContain("100 GB");
  });

  it("250 GB → 400 GB tier at 75,000", () => {
    expect(googleCostReference(250 * GB).monthlyIdr).toBe(75_000);
  });

  it("3 TB → min(2×158,000, 1×309,000) = 309,000", () => {
    expect(googleCostReference(3 * TB).monthlyIdr).toBe(309_000);
  });

  it("12 TB → min(6×158,000, 3×309,000) = 927,000", () => {
    expect(googleCostReference(12 * TB).monthlyIdr).toBe(927_000);
  });

  it("non-positive bytes → free tier", () => {
    expect(googleCostReference(0).monthlyIdr).toBe(0);
    expect(googleCostReference(-5).monthlyIdr).toBe(0);
  });

  it("breakevenMonths rounds up to whole months (400,000/32,000 → 13)", () => {
    expect(breakevenMonths(400_000, 32_000)).toBe(13);
    expect(breakevenMonths(32_000, 32_000)).toBe(1);
    expect(breakevenMonths(32_001, 32_000)).toBe(2);
  });

  it("breakevenMonths is null without an amount or with a zero monthly cost", () => {
    expect(breakevenMonths(null, 32_000)).toBeNull();
    expect(breakevenMonths(undefined, 32_000)).toBeNull();
    expect(breakevenMonths(0, 32_000)).toBeNull();
    expect(breakevenMonths(400_000, 0)).toBeNull();
  });

  it("label text carries the tiered wording, not the old Rp 90.000/TB text", () => {
    expect(GOOGLE_COST_LABEL).toContain("Google One");
    expect(GOOGLE_COST_LABEL).toContain("one-time service price");
    expect(GOOGLE_COST_LABEL).not.toContain("90.000");
  });
});
