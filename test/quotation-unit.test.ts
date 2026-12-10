import { describe, expect, it, vi } from "vitest";
import { classifyDriveError, classifyFile, FILE_FIELDS, HttpDriveClient, isIgnoredSystemFile } from "../src/billing/drive";
import { parseImageDimensions, probeImageDimensions } from "../src/billing/image-header";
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
  it("ignores non-media files without flagging them for manual review", () => {
    const modifiedTime = "2026-08-01";
    for (const file of [
      { id: "d1", name: "notes.gdoc", mimeType: "application/vnd.google-apps.document", modifiedTime },
      { id: "sc1", name: "link", mimeType: "application/vnd.google-apps.shortcut", modifiedTime },
      { id: "pdf", name: "guide.pdf", mimeType: "application/pdf", size: "1234", modifiedTime },
      { id: "zip", name: "archive.zip", mimeType: "application/zip", size: "1234", modifiedTime },
      { id: "bin", name: "mystery.bin", mimeType: "application/octet-stream", size: "1234", modifiedTime },
      { id: "txt", name: "readme.txt", mimeType: "text/plain", size: "1234", modifiedTime },
      { id: "empty", name: "no-mime", mimeType: "", size: "1234", modifiedTime },
    ]) {
      expect(classifyFile(file)).toBeNull();
    }
  });
  it("ignores OS junk files and non-media files while keeping incomplete media as needs_review", () => {
    const base = { id: "f1", mimeType: "application/octet-stream", size: "6148", modifiedTime: "2026-08-01T00:00:00Z" };
    for (const name of [".DS_Store", ".ds_store", "Thumbs.db", "desktop.ini", "._DSC_5176.NEF"]) {
      expect(isIgnoredSystemFile(name)).toBe(true);
      expect(classifyFile({ ...base, name })).toBeNull();
    }
    expect(isIgnoredSystemFile("RAW_001.CR3")).toBe(false);
    expect(classifyFile({ ...base, name: "RAW_001.CR3" })).toBeNull();
    expect(classifyFile({ ...base, name: "archive.bin" })).toBeNull();
    expect(classifyFile({ id: "d1", name: "notes.gdoc", mimeType: "application/vnd.google-apps.document", modifiedTime: "2026-08-01T00:00:00Z" })).toBeNull();
    expect(classifyFile({ id: "m1", name: "missing-size.jpg", mimeType: "image/jpeg", modifiedTime: "2026-08-01T00:00:00Z" })?.kind).toBe("needs_review");
  });
  it("getFileHeaderRange sends alt=media with a bounded Range header and handles 416", async () => {
    const payload = new Uint8Array([0xff, 0xd8, 0xff, 0xc0]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(payload, { status: 206 }))
      .mockResolvedValueOnce(new Response(null, { status: 416 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const drive = new HttpDriveClient(async () => "tok");
      const bytes = await drive.getFileHeaderRange("file-1", 65536);
      expect(bytes).toEqual(payload);
      const url = new URL(fetchMock.mock.calls[0][0]);
      expect(url.searchParams.get("alt")).toBe("media");
      expect(url.searchParams.get("supportsAllDrives")).toBe("true");
      expect(fetchMock.mock.calls[0][1].headers.Range).toBe("bytes=0-65535");
      expect(await drive.getFileHeaderRange("empty", 65536)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("image/RAW header dimension parser", () => {
  function makeJpeg(width: number, height: number, app1PadBytes = 0): Uint8Array {
    const app1Len = app1PadBytes > 0 ? 2 + app1PadBytes : 0;
    const total = 2 + (app1Len ? 2 + app1Len : 0) + 2 + 11 + 2;
    const buf = new Uint8Array(total);
    let p = 0;
    buf[p++] = 0xff; buf[p++] = 0xd8; // SOI
    if (app1Len) {
      buf[p++] = 0xff; buf[p++] = 0xe1; // APP1
      buf[p++] = (app1Len >> 8) & 0xff; buf[p++] = app1Len & 0xff;
      p += app1PadBytes;
    }
    buf[p++] = 0xff; buf[p++] = 0xc0; // SOF0
    buf[p++] = 0x00; buf[p++] = 0x0b; // len = 11
    buf[p++] = 8; // precision
    buf[p++] = (height >> 8) & 0xff; buf[p++] = height & 0xff;
    buf[p++] = (width >> 8) & 0xff; buf[p++] = width & 0xff;
    buf[p++] = 3; // components
    buf[total - 2] = 0xff; buf[total - 1] = 0xd9; // EOI
    return buf;
  }

  function makeNikonNefTiff(thumbW: number, thumbH: number, fullW: number, fullH: number, le = true): Uint8Array {
    // TIFF layout:
    //   0..7:   header (II/MM, 42, ifd0=8)
    //   8..61:  IFD0 (4 entries: NewSubfileType=1, Width=thumbW, Height=thumbH, SubIFDs=[64]) + nextIfd=0
    //   64..105: SubIFD0 (3 entries: NewSubfileType=0, Width=fullW, Height=fullH) + nextIfd=0
    const buf = new Uint8Array(128);
    const dv = new DataView(buf.buffer);
    buf[0] = le ? 0x49 : 0x4d;
    buf[1] = le ? 0x49 : 0x4d;
    dv.setUint16(2, 42, le);
    dv.setUint32(4, 8, le);

    const writeEntry = (pos: number, tag: number, type: number, count: number, val: number) => {
      dv.setUint16(pos, tag, le);
      dv.setUint16(pos + 2, type, le);
      dv.setUint32(pos + 4, count, le);
      if (type === 3) dv.setUint16(pos + 8, val, le);
      else dv.setUint32(pos + 8, val, le);
    };

    // IFD0 at 8 (thumbnail 160x120 + SubIFD pointer 64)
    dv.setUint16(8, 4, le);
    writeEntry(10, 0x00fe, 4, 1, 1);
    writeEntry(22, 0x0100, 3, 1, thumbW);
    writeEntry(34, 0x0101, 3, 1, thumbH);
    writeEntry(46, 0x014a, 4, 1, 64);
    dv.setUint32(58, 0, le);

    // SubIFD at 64 (full-res 6016x4016)
    dv.setUint16(64, 3, le);
    writeEntry(66, 0x00fe, 4, 1, 0);
    writeEntry(78, 0x0100, 4, 1, fullW);
    writeEntry(90, 0x0101, 4, 1, fullH);
    dv.setUint32(102, 0, le);
    return buf;
  }

  it("parses JPEG (including after large APP1/EXIF), PNG, GIF, WebP, TIFF/NEF SubIFD, and HEIC ispe", () => {
    expect(parseImageDimensions(makeJpeg(4512, 3008, 2048))).toEqual({ width: 4512, height: 3008 });

    // PNG IHDR
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(png.buffer).setUint32(16, 1920, false);
    new DataView(png.buffer).setUint32(20, 1080, false);
    expect(parseImageDimensions(png)).toEqual({ width: 1920, height: 1080 });

    // GIF89a
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xf0, 0x00]);
    expect(parseImageDimensions(gif)).toEqual({ width: 320, height: 240 });

    // WebP VP8X
    const webp = new Uint8Array(30);
    webp.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
    // 4000x3000 stored as (w-1, h-1) 24-bit LE
    webp[24] = 3999 & 0xff; webp[25] = (3999 >> 8) & 0xff; webp[26] = (3999 >> 16) & 0xff;
    webp[27] = 2999 & 0xff; webp[28] = (2999 >> 8) & 0xff; webp[29] = (2999 >> 16) & 0xff;
    expect(parseImageDimensions(webp)).toEqual({ width: 4000, height: 3000 });

    // Nikon NEF-style TIFF (little-endian and big-endian): prefers full-res SubIFD over thumbnail IFD0
    expect(parseImageDimensions(makeNikonNefTiff(160, 120, 6016, 4016, true))).toEqual({ width: 6016, height: 4016 });
    expect(parseImageDimensions(makeNikonNefTiff(160, 120, 6048, 4024, false))).toEqual({ width: 6048, height: 4024 });

    // ISOBMFF (HEIC/AVIF/CR3) ftyp + meta/iprp/ipco/ispe
    const ispe = new Uint8Array(20);
    new DataView(ispe.buffer).setUint32(0, 20, false);
    ispe.set([0x69, 0x73, 0x70, 0x65], 4); // 'ispe'
    new DataView(ispe.buffer).setUint32(12, 4032, false);
    new DataView(ispe.buffer).setUint32(16, 3024, false);
    const wrap = (type: string, body: Uint8Array, fullBox = false) => {
      const head = fullBox ? 12 : 8;
      const out = new Uint8Array(head + body.length);
      new DataView(out.buffer).setUint32(0, out.length, false);
      for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
      out.set(body, head);
      return out;
    };
    const ftyp = wrap("ftyp", new Uint8Array([0x68, 0x65, 0x69, 0x63]));
    const meta = wrap("meta", wrap("iprp", wrap("ipco", ispe)), true);
    const heic = new Uint8Array(ftyp.length + meta.length);
    heic.set(ftyp, 0);
    heic.set(meta, ftyp.length);
    expect(parseImageDimensions(heic)).toEqual({ width: 4032, height: 3024 });

    // Corrupt / truncated / empty return null
    expect(parseImageDimensions(new Uint8Array(0))).toBeNull();
    expect(parseImageDimensions(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]))).toBeNull();
    expect(parseImageDimensions(makeJpeg(4512, 3008, 2048).subarray(0, 100))).toBeNull();
  });

  it("never falls back to a 160x120 TIFF thumbnail; follows out-of-range Nikon NEF SubIFD offsets", async () => {
    // Build a realistic Nikon NEF where IFD0 (160x120 thumbnail, NewSubfileType=1)
    // points to SubIFD1 at offset 200,000 (beyond the 128 KiB initial read).
    const SUBIFD_OFFSET = 200_000;
    const buf = new Uint8Array(SUBIFD_OFFSET + 128);
    const dv = new DataView(buf.buffer);
    buf[0] = 0x49; buf[1] = 0x49; // II
    dv.setUint16(2, 42, true);
    dv.setUint32(4, 8, true);
    const writeEntry = (pos: number, tag: number, type: number, count: number, val: number) => {
      dv.setUint16(pos, tag, true);
      dv.setUint16(pos + 2, type, true);
      dv.setUint32(pos + 4, count, true);
      if (type === 3) dv.setUint16(pos + 8, val, true);
      else dv.setUint32(pos + 8, val, true);
    };
    // IFD0: NewSubfileType=1, 160x120 thumbnail, SubIFDs=[SUBIFD_OFFSET]
    dv.setUint16(8, 4, true);
    writeEntry(10, 0x00fe, 4, 1, 1);
    writeEntry(22, 0x0100, 3, 1, 160);
    writeEntry(34, 0x0101, 3, 1, 120);
    writeEntry(46, 0x014a, 4, 1, SUBIFD_OFFSET);
    dv.setUint32(58, 0, true);
    // SubIFD at offset 200,000: NewSubfileType=0, 6016x4016 full-res RAW
    dv.setUint16(SUBIFD_OFFSET, 3, true);
    writeEntry(SUBIFD_OFFSET + 2, 0x00fe, 4, 1, 0);
    writeEntry(SUBIFD_OFFSET + 14, 0x0100, 4, 1, 6016);
    writeEntry(SUBIFD_OFFSET + 26, 0x0101, 4, 1, 4016);
    dv.setUint32(SUBIFD_OFFSET + 38, 0, true);

    // Single-buffer parse of first 128 KiB MUST return null (never 160x120 thumbnail!)
    expect(parseImageDimensions(buf.subarray(0, 131_072))).toBeNull();

    // Multi-range probe follows SubIFD offset 200,000 and extracts exact 6016x4016.
    const ranges: [number, number][] = [];
    const dims = await probeImageDimensions(async (start, length) => {
      ranges.push([start, length]);
      return buf.subarray(start, Math.min(buf.length, start + length));
    });
    expect(dims).toEqual({ width: 6016, height: 4016 });
    expect(ranges).toEqual([
      [0, 131_072],
      [SUBIFD_OFFSET, 4_096],
    ]);
  });
});

describe("admin quotation states", () => {
  const base = { sourceStatus: "backing_up", billingOk: false, billingUnsettled: false, hasCompletedInspection: false, activeIssued: false, latestStatus: null, pending: 0, needsReview: 0, billable: 0 };
  it("separates cancelled, settled, uninspected, empty, holding, awaiting_review, and payable sources", () => {
    expect(deriveQuotationState(base)).toBeNull();
    expect(deriveQuotationState({ ...base, hasCompletedInspection: true })).toBe("nothing_to_bill");
    expect(deriveQuotationState({ ...base, sourceStatus: "cancelled", pending: 1 })).toBe("cancelled");
    expect(deriveQuotationState({ ...base, billingOk: true })).toBe("settled");
    expect(deriveQuotationState({ ...base, billable: 1 })).toBe("awaiting_quote");
    expect(deriveQuotationState({ ...base, pending: 1 })).toBe("holding");
    expect(deriveQuotationState({ ...base, needsReview: 1, billable: 1 })).toBe("awaiting_review");
    expect(deriveQuotationState({ ...base, pending: 1, needsReview: 1 })).toBe("holding");
    expect(deriveQuotationState({ ...base, activeIssued: true })).toBe("issued");
    expect(deriveQuotationState({ ...base, activeIssued: true, pending: 1 })).toBe("issued");
  });
  it("stale and paid-unsettled are not payable", () => {
    expect(deriveQuotationState({ ...base, latestStatus: "stale" })).toBe("awaiting_updated_quote");
    expect(deriveQuotationState({ ...base, latestStatus: "paid", billingUnsettled: true })).toBe("awaiting_updated_quote");
  });
});
