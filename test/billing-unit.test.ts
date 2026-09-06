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
  computeQuoteTotals,
  type RateCardPrices,
} from "../src/billing/pricing";
import { googleCostReferenceIdr } from "../src/billing/google-cost";

// Draft defaults mirror migration 0004's seed.
const CARD: RateCardPrices = {
  photoBucket1Idr: 2000,
  photoBucket2Idr: 4000,
  photoBucket3Idr: 6000,
  videoPerMinuteIdr: 1000,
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
    expect(
      parseDriveFolderUrl("https://drive.google.com/open?id=abc123XYZ_-&authuser=0"),
    ).toEqual({ kind: "open-id", fileId: "abc123XYZ_-" });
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
  it("sums exact integer totals across photos and videos", () => {
    const totals = computeQuoteTotals(
      [
        { mime: "image/jpeg", width: 4000, height: 3000, durationMs: null, bytes: 100 }, // 2000
        { mime: "image/png", width: 10001, height: 5000, durationMs: null, bytes: 200 }, // 6000
        { mime: "video/mp4", width: 1080, height: 2400, durationMs: 95_000, bytes: 300 }, // 3000
      ],
      CARD,
    );
    expect(totals).toEqual({ photoCount: 2, videoCount: 1, bytes: 600, amountIdr: 11000 });
  });

  it("empty ledger totals zero", () => {
    expect(computeQuoteTotals([], CARD)).toEqual({
      photoCount: 0,
      videoCount: 0,
      bytes: 0,
      amountIdr: 0,
    });
  });

  it("rejects non-priceable mimes", () => {
    expect(() =>
      computeQuoteTotals([{ mime: "application/pdf", width: 1, height: 1, durationMs: null, bytes: 1 }], CARD),
    ).toThrow();
  });
});

describe("google-cost reference", () => {
  it("estimates Rp 90.000 per TB-month", () => {
    expect(googleCostReferenceIdr(1e12)).toBe(90_000);
    expect(googleCostReferenceIdr(5e11)).toBe(45_000);
    expect(googleCostReferenceIdr(0)).toBe(0);
    expect(googleCostReferenceIdr(-5)).toBe(0);
  });
});
