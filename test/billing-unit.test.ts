/**
 * Unit tests for the pure billing functions: the Drive folder URL parser,
 * the single flat per-GB pricing engine, and the Google One reference.
 * No D1/network needed.
 */

import { describe, expect, it } from "vitest";
import { parseDriveFolderUrl, isDriveFolderUrl, DriveUrlError } from "../src/billing/drive-url";
import { HttpDriveClient, toRfc3339 } from "../src/billing/drive";
import {
  priceBytes,
  isBelowMinOrder,
  effectivePaymentAmountIdr,
  computeQuoteTotals,
  computeQuotePrice,
  PricingError,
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

const DEFAULT_CARD: RateCardPrices = {
  perGbIdr: 5_000,
  minOrderIdr: 10_000,
};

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
      expect(capturedQ).toContain("modifiedTime > '2026-08-01T00:00:00Z'");
      expect(capturedQ).not.toContain("2026-08-01 00:00:00");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("pricing engine — single flat per-GB", () => {
  it("prices bytes at perGbIdr per decimal GB with exact ceil rounding", () => {
    expect(priceBytes(0, DEFAULT_CARD.perGbIdr)).toBe(0);
    expect(priceBytes(1, DEFAULT_CARD.perGbIdr)).toBe(1);
    expect(priceBytes(0.5 * GB, DEFAULT_CARD.perGbIdr)).toBe(2_500);
    expect(priceBytes(1 * GB, DEFAULT_CARD.perGbIdr)).toBe(5_000);
    expect(priceBytes(10 * GB, DEFAULT_CARD.perGbIdr)).toBe(50_000);
  });

  it("prices 0.5 GB video and 0.5 GB photos identically regardless of duration, resolution, or file count", () => {
    const shortVideo = computeQuoteTotals(
      [{ mime: "video/mp4", width: 1920, height: 1080, durationMs: 60_000, bytes: 0.5 * GB }],
      DEFAULT_CARD,
    );
    expect(shortVideo).toEqual({
      photoCount: 0,
      videoCount: 1,
      bytes: 0.5 * GB,
      fixedFeeIdr: 0,
      itemsIdr: 0,
      bytesIdr: 2_500,
      amountIdr: 2_500,
    });

    const longVideo = computeQuoteTotals(
      [{ mime: "video/mp4", width: 1280, height: 720, durationMs: 200 * 60_000, bytes: 0.5 * GB }],
      DEFAULT_CARD,
    );
    expect(longVideo.amountIdr).toBe(shortVideo.amountIdr);

    const photos = computeQuoteTotals(
      Array.from({ length: 100 }, () => ({ mime: "image/jpeg", bytes: 5_000_000 })),
      DEFAULT_CARD,
    );
    expect(photos).toEqual({
      photoCount: 100,
      videoCount: 0,
      bytes: 0.5 * GB,
      fixedFeeIdr: 0,
      itemsIdr: 0,
      bytesIdr: 2_500,
      amountIdr: 2_500,
    });
  });

  it("sums all billable photo and video bytes together in computeQuotePrice", () => {
    const { totals, breakdown } = computeQuotePrice(
      [
        { mime: "image/jpeg", width: 2000, height: 2000, durationMs: null, bytes: 200_000_000 },
        { mime: "image/png", width: 9504, height: 6336, durationMs: null, bytes: 800_000_000 },
        { mime: "video/mp4", width: 3840, height: 2160, durationMs: 120_000, bytes: 2 * GB },
      ],
      DEFAULT_CARD,
    );
    // 3 GB total × 5,000/GB = 15,000
    expect(totals).toEqual({
      photoCount: 2,
      videoCount: 1,
      bytes: 3 * GB,
      fixedFeeIdr: 0,
      itemsIdr: 0,
      bytesIdr: 15_000,
      amountIdr: 15_000,
    });
    expect(totals.amountIdr).toBe(totals.fixedFeeIdr + totals.itemsIdr + totals.bytesIdr);
    expect(breakdown).toEqual({
      v: 4,
      rateCard: DEFAULT_CARD,
      photoCount: 2,
      videoCount: 1,
      photoBytes: 1 * GB,
      videoBytes: 2 * GB,
      totalBytes: 3 * GB,
      bytesIdr: 15_000,
    });
  });

  it("handles zero rates and null bytes cleanly", () => {
    const freeCard: RateCardPrices = {
      perGbIdr: 0,
      minOrderIdr: 0,
    };
    const totals = computeQuoteTotals(
      [
        { mime: "image/jpeg", bytes: 5 * GB },
        { mime: "video/mp4", bytes: null },
      ],
      freeCard,
    );
    expect(totals).toEqual({
      photoCount: 1,
      videoCount: 1,
      bytes: 5 * GB,
      fixedFeeIdr: 0,
      itemsIdr: 0,
      bytesIdr: 0,
      amountIdr: 0,
    });
  });

  it("empty ledger totals zero", () => {
    expect(computeQuoteTotals([], DEFAULT_CARD)).toEqual({
      photoCount: 0,
      videoCount: 0,
      bytes: 0,
      amountIdr: 0,
      fixedFeeIdr: 0,
      itemsIdr: 0,
      bytesIdr: 0,
    });
  });

  it("rejects non-priceable mimes and negative inputs", () => {
    expect(() =>
      computeQuoteTotals([{ mime: "application/pdf", bytes: 1 }], DEFAULT_CARD),
    ).toThrow(PricingError);
    expect(() => priceBytes(-5, 3_000)).toThrow(PricingError);
    expect(() => priceBytes(1_000, -1)).toThrow(PricingError);
  });

  it("evaluates isBelowMinOrder and effectivePaymentAmountIdr accurately", () => {
    expect(isBelowMinOrder(9_999, 10_000)).toBe(true);
    expect(isBelowMinOrder(10_000, 10_000)).toBe(false);
    expect(isBelowMinOrder(10_001, 10_000)).toBe(false);
    expect(isBelowMinOrder(0, 10_000)).toBe(true);
    // minOrderIdr = 0 disables the minimum check
    expect(isBelowMinOrder(1, 0)).toBe(false);
    expect(isBelowMinOrder(0, 0)).toBe(false);

    expect(effectivePaymentAmountIdr(2_510, 10_000)).toBe(10_000);
    expect(effectivePaymentAmountIdr(9_999, 10_000)).toBe(10_000);
    expect(effectivePaymentAmountIdr(10_000, 10_000)).toBe(10_000);
    expect(effectivePaymentAmountIdr(25_000, 10_000)).toBe(25_000);
    expect(effectivePaymentAmountIdr(0, 10_000)).toBe(0);
    expect(effectivePaymentAmountIdr(2_510, 0)).toBe(2_510);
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
