import { describe, expect, it, vi } from "vitest";
import { classifyDriveError, classifyFile, FILE_FIELDS, HttpDriveClient } from "../src/billing/drive";
import { computeQuotePrice, parseItemBreakdown, bytesChargeIdr, PricingError, type RateCardPrices } from "../src/billing/pricing";
import { deriveQuotationState } from "../src/billing/quotation-state";

const card: RateCardPrices = {
  photoBucket1Idr: 12, photoBucket2Idr: 25, photoBucket3Idr: 50,
  videoPerMinuteIdr: 1, videoCeilingPerGbIdr: 1, fixedJobFeeIdr: 0,
  bytesFreeGb: 0, bytesBracket1Gb: 30, bytesBracket2Gb: 100, bytesBracket3Gb: 400,
  bytesRate1Idr: 0, bytesRate2Idr: 0, bytesRate3Idr: 0, bytesRate4Idr: 0,
};

describe("exact arithmetic and frozen explanation", () => {
  it("stores sums of individually rounded/capped video charges, not rounded aggregate minutes", () => {
    const result = computeQuotePrice([
      { mime: "video/mp4", width: 1920, height: 1080, durationMs: 60_000, bytes: 2_000_000_000 },
      { mime: "video/mp4", width: 1920, height: 1080, durationMs: 60_000, bytes: 2_000_000_000 },
      { mime: "video/mp4", width: 1920, height: 1080, durationMs: 60_000, bytes: 1 },
    ], card);
    expect(result.breakdown.videoMinutes).toEqual([0, 3, 0]);
    expect(result.breakdown.videoDurationIdr).toEqual([0, 6, 0]); // 2 + 2 + 2, not ceil(3×1.5)=5
    expect(result.breakdown.videoChargedIdr).toEqual([0, 5, 0]);
    expect(result.breakdown.videoCeilingBound).toBe(1);
    expect(result.totals.itemsIdr).toBe(5);
    expect(parseItemBreakdown(JSON.stringify(result.breakdown))).toEqual(result.breakdown);
    const fourTierBreakdown = {
      ...result.breakdown,
      photos: [1, 2, 3, 4],
      rateCard: { ...result.breakdown.rateCard, photoBucket4Idr: 100 },
    };
    expect(parseItemBreakdown(JSON.stringify(fourTierBreakdown))).toEqual(fourTierBreakdown);
    expect(parseItemBreakdown(JSON.stringify({ ...result.breakdown, photos: [1, 2, 3, 4] }))).toBeNull();
    expect(parseItemBreakdown(JSON.stringify({ ...fourTierBreakdown, rateCard: { ...fourTierBreakdown.rateCard, photoBucket4Idr: -5 } }))).toBeNull();
    expect(parseItemBreakdown(JSON.stringify({ ...fourTierBreakdown, rateCard: { ...fourTierBreakdown.rateCard, bytesBracket1Gb: 200, bytesBracket2Gb: 100 } }))).toBeNull();
    expect(parseItemBreakdown(JSON.stringify({ ...result.breakdown, videoChargedIdr: [0, 7, 0] }))).toBeNull();
    expect(parseItemBreakdown(null)).toBeNull();
    expect(parseItemBreakdown('{"v":99}')).toBeNull();
  });

  it("keeps products above 2^53 exact when their final amount is safe", () => {
    const bytes = Number.MAX_SAFE_INTEGER;
    const rate = 123_457;
    const wide = { ...card, bytesBracket1Gb: bytes, bytesBracket2Gb: bytes, bytesBracket3Gb: bytes, bytesRate1Idr: rate };
    const expected = Number((BigInt(bytes) * BigInt(rate) + 999_999_999n) / 1_000_000_000n);
    expect(bytesChargeIdr(bytes, wide)).toBe(expected);
    expect(() => bytesChargeIdr(bytes + 1, wide)).toThrow(PricingError);
    expect(() => computeQuotePrice([
      { mime: "image/jpeg", width: 1, height: 1, durationMs: null, bytes },
      { mime: "image/jpeg", width: 1, height: 1, durationMs: null, bytes: 1 },
    ], card)).toThrow(PricingError);
  });
});

describe("Drive request and error contract", () => {
  it.each(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyLimitExceeded"])("403 %s is transient, not a sharing failure", (reason) => {
    expect(classifyDriveError(403, { error: { errors: [{ reason }] } })).toBe("transient");
  });
  it("distinguishes permissions, auth, and invalid requests", () => {
    expect(classifyDriveError(403, { error: { errors: [{ reason: "insufficientFilePermissions" }] } })).toBe("permission");
    expect(classifyDriveError(404, {})).toBe("permission");
    expect(classifyDriveError(401, {})).toBe("token");
    expect(classifyDriveError(400, {})).toBe("invalid");
    expect(classifyDriveError(503, {})).toBe("transient");
  });
  it("requests valid metadata fields for files.get (no files wrapper) and counts token minting", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ id: "video" }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const drive = new HttpDriveClient(async (count) => { count?.(); return "test-token"; });
      await drive.getFileMeta("video");
      const url = new URL(fetchMock.mock.calls[0][0]);
      expect(url.searchParams.get("fields")).toBe(FILE_FIELDS);
      expect(FILE_FIELDS).not.toContain("files(");
      expect(drive.subrequests).toBe(2);
    } finally { vi.unstubAllGlobals(); }
  });
  it("missing/unsafe required non-media values need review rather than a partial price", () => {
    const media = { id: "p", name: "p.jpg", mimeType: "image/jpeg", modifiedTime: "2026-08-01", imageMediaMetadata: { width: 100, height: 100 } };
    for (const size of [undefined, "-1", "9007199254740992", "garbage"]) expect(classifyFile({ ...media, size })?.kind).toBe("needs_review");
    expect(classifyFile({ ...media, size: "1000" })?.kind).toBe("billable");
  });
});

describe("admin quotation states", () => {
  const base = { sourceStatus: "backing_up", billingOk: false, billingUnsettled: false, hasCompletedInspection: false, activeIssued: false, latestStatus: null, pending: 0, billable: 0 };
  it("separates cancelled, settled, uninspected, empty, holding, and payable sources", () => {
    expect(deriveQuotationState(base)).toBeNull();
    expect(deriveQuotationState({ ...base, hasCompletedInspection: true })).toBe("nothing_to_bill");
    expect(deriveQuotationState({ ...base, sourceStatus: "cancelled", pending: 1 })).toBe("cancelled");
    expect(deriveQuotationState({ ...base, billingOk: true })).toBe("settled");
    expect(deriveQuotationState({ ...base, billable: 1 })).toBe("awaiting_quote");
    expect(deriveQuotationState({ ...base, pending: 1 })).toBe("holding");
    expect(deriveQuotationState({ ...base, activeIssued: true })).toBe("issued");
    expect(deriveQuotationState({ ...base, activeIssued: true, pending: 1 })).toBe("issued");
  });
  it("stale and paid-unsettled are not payable", () => {
    expect(deriveQuotationState({ ...base, latestStatus: "stale" })).toBe("awaiting_updated_quote");
    expect(deriveQuotationState({ ...base, latestStatus: "paid", billingUnsettled: true })).toBe("awaiting_updated_quote");
  });
});
