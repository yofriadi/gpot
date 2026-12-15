import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Album } from "../src/app/api";
import { I18nProvider } from "../src/app/i18n";
import { AlbumDetailView, computeHeroShrink } from "../src/app/pages/AlbumDetailPage";
import { computeQuotePrice } from "../src/billing/pricing";
import { PUBLISHED_RATE_CARD } from "../src/billing/published-card";

function makeAlbum(overrides: Partial<Album> = {}): Album {
  const { totals, breakdown } = computeQuotePrice(
    [{ mime: "video/mp4", bytes: 500_000_000 }],
    PUBLISHED_RATE_CARD,
  );
  return {
    id: 42,
    title: "Short FHD Clip",
    description: null,
    createdAt: "2026-12-13 10:00:00",
    status: "awaiting_payment",
    canPay: true,
    belowMinOrder: true,
    minOrderIdr: PUBLISHED_RATE_CARD.minOrderIdr,
    shareLinks: [],
    stats: {
      photoCount: totals.photoCount,
      videoCount: totals.videoCount,
      amountIdr: totals.amountIdr,
    },
    breakdown,
    ...overrides,
  };
}

describe("AlbumDetailView pricing breakdown & Pay CTA", () => {
  it("keeps Pay CTA enabled and notes minimum payment when quote is below minimum order (en & id)", () => {
    const album = makeAlbum();
    const htmlEn = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView album={album} onChanged={() => {}} />
      </I18nProvider>,
    );
    // Flat breakdown rows: 1 video (0.5 GB) + Total (0.5 GB × Rp 5.000/GB) = Rp 2.500
    expect(htmlEn).toContain("1 video");
    expect(htmlEn).toContain("0.5 GB");
    expect(htmlEn).toContain("Total (0.5 GB × Rp 5.000/GB)");
    expect(htmlEn).toContain("Rp 2.500");
    // Enabled Pay button linked to minimum-payment note
    expect(htmlEn).toMatch(/<button[^>]*aria-describedby="below-min-order-note"[^>]*>Pay<\/button>/);
    expect(htmlEn).not.toMatch(/<button[^>]*disabled=""[^>]*>Pay<\/button>/);
    expect(htmlEn).toContain('id="below-min-order-note"');
    expect(htmlEn).toContain("Minimum payment of Rp 10.000 applies.");

    const htmlId = renderToStaticMarkup(
      <I18nProvider initialLocale="id">
        <AlbumDetailView album={album} onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(htmlId).toMatch(/<button[^>]*aria-describedby="below-min-order-note"[^>]*>Bayar<\/button>/);
    expect(htmlId).not.toMatch(/<button[^>]*disabled=""[^>]*>Bayar<\/button>/);
    expect(htmlId).toContain("Berlaku pembayaran minimum Rp 10.000.");
  });

  it("shows Confirming payment on return from checkout even when quote is below minimum order", () => {
    const album = makeAlbum();
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView album={album} paymentReturn="success" onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(html).toContain("Confirming payment…");
    expect(html).not.toContain('id="below-min-order-note"');
  });

  it("enables Pay CTA and omits minimum-order note when quote meets minimum", () => {
    const { totals, breakdown } = computeQuotePrice(
      Array.from({ length: 10 }, () => ({ mime: "image/jpeg", bytes: 1_000_000_000 })),
      PUBLISHED_RATE_CARD,
    );
    const album = makeAlbum({
      canPay: true,
      belowMinOrder: false,
      stats: {
        photoCount: totals.photoCount,
        videoCount: totals.videoCount,
        amountIdr: totals.amountIdr,
      },
      breakdown,
    });
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView album={album} onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(html).toContain("10 photos");
    expect(html).toContain("Total (10 GB × Rp 5.000/GB)");
    expect(html).toContain("Rp 50.000");
    expect(html).toContain(">Pay</button>");
    expect(html).not.toContain('id="below-min-order-note"');
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Pay<\/button>/);
  });

  it("renders combined storage total for mixed photo and video albums", () => {
    const { totals, breakdown } = computeQuotePrice(
      [
        { mime: "image/jpeg", bytes: 1_000_000_000 },
        { mime: "image/jpeg", bytes: 1_000_000_000 },
        { mime: "video/mp4", bytes: 1_000_000_000 },
      ],
      PUBLISHED_RATE_CARD,
    );
    const album = makeAlbum({
      canPay: true,
      belowMinOrder: false,
      stats: {
        photoCount: totals.photoCount,
        videoCount: totals.videoCount,
        amountIdr: totals.amountIdr,
      },
      breakdown,
    });
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView album={album} onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(html).toContain("2 photos");
    expect(html).toContain("2 GB");
    expect(html).toContain("1 video");
    expect(html).toContain("1 GB");
    expect(html).toContain("Total (3 GB × Rp 5.000/GB)");
    expect(html).toContain("Rp 15.000");
  });

  it("shows Updating quote when stale (canPay=false, belowMinOrder=false)", () => {
    const album = makeAlbum({ canPay: false, belowMinOrder: false });
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView album={album} onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(html).toContain("Updating quote…");
    expect(html).not.toContain('id="below-min-order-note"');
  });

  it("renders thorough media formats, resolutions, durations, per-media subtotals, and excluded count", () => {
    const { totals, breakdown } = computeQuotePrice(
      [
        { mime: "image/x-nikon-nef", bytes: 2_000_000_000 },
        { mime: "image/jpeg", bytes: 500_000_000 },
        { mime: "video/quicktime", bytes: 1_500_000_000 },
      ],
      PUBLISHED_RATE_CARD,
    );
    const album = makeAlbum({
      canPay: true,
      belowMinOrder: false,
      stats: {
        photoCount: totals.photoCount,
        videoCount: totals.videoCount,
        amountIdr: totals.amountIdr,
      },
      breakdown,
    });
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView
          album={album}
          onChanged={() => {}}
          mediaBreakdown={{
            matchesQuote: true,
            formats: [
              { mime: "image/x-nikon-nef", kind: "photo", count: 1, bytes: 2_000_000_000, totalDurationMs: 0 },
              { mime: "video/quicktime", kind: "video", count: 1, bytes: 1_500_000_000, totalDurationMs: 185_000 },
              { mime: "image/jpeg", kind: "photo", count: 1, bytes: 500_000_000, totalDurationMs: 0 },
            ],
            photoResolutions: [
              { tier: "high", count: 1, bytes: 2_000_000_000 },
              { tier: "standard", count: 1, bytes: 500_000_000 },
            ],
            videoResolutions: [
              { tier: "hd", count: 1, bytes: 1_500_000_000, totalDurationMs: 185_000 },
            ],
            excludedCount: 2,
          }}
        />
      </I18nProvider>,
    );
    expect(html).toContain("Nikon RAW (NEF)");
    expect(html).toContain("QuickTime (MOV)");
    expect(html).toContain("JPEG");
    expect(html).toContain("14–36 MP (High-res)");
    expect(html).toContain("4–14 MP (Standard)");
    expect(html).toContain("1080p–2K (Full HD)");
    expect(html).toContain("3m 5s");
    expect(html).toContain("Flat storage rate");
    expect(html).toContain("Photos (2.5 GB × Rp 5.000/GB)");
    expect(html).toContain("Rp 12.500");
    expect(html).toContain("Videos (1.5 GB × Rp 5.000/GB)");
    expect(html).toContain("Rp 7.500");
    expect(html).toContain("2 non-media/system files ignored (Rp 0)");
  });

  it("renders live upload percentage, fill bar, and ETA caption while backing up (en & id)", () => {
    const album = makeAlbum({
      status: "backing_up",
      canPay: false,
      belowMinOrder: false,
      uploadProgress: {
        status: "running",
        percent: 64,
        totalItems: 650,
        completedItems: 412,
        failedItems: 0,
        totalBytes: 2_800_000_000,
        completedBytes: 1_800_000_000,
        bytesPerSec: 2_000_000,
        etaSeconds: 480,
        startedAt: "2026-12-15T06:00:00Z",
        updatedAt: "2026-12-15T06:05:00Z",
        stale: false,
      },
    });

    const htmlEn = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView album={album} onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(htmlEn).toContain("Backing up · 64%");
    expect(htmlEn).toContain('width:64%');
    expect(htmlEn).toContain('id="upload-progress-note"');
    expect(htmlEn).toContain("~8 min left · 412 / 650 files · 1.8 GB / 2.8 GB");

    const htmlId = renderToStaticMarkup(
      <I18nProvider initialLocale="id">
        <AlbumDetailView album={album} onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(htmlId).toContain("Mencadangkan · 64%");
    expect(htmlId).toContain("~8 mnt tersisa · 412 / 650 file · 1.8 GB / 2.8 GB");
  });

  it("omits ETA when upload heartbeat is stale and shows finishing state at 100%", () => {
    const staleAlbum = makeAlbum({
      status: "backing_up",
      canPay: false,
      belowMinOrder: false,
      uploadProgress: {
        status: "running",
        percent: 40,
        totalItems: 100,
        completedItems: 40,
        failedItems: 0,
        totalBytes: 1_000_000_000,
        completedBytes: 400_000_000,
        bytesPerSec: null,
        etaSeconds: null,
        startedAt: "2026-12-15T06:00:00Z",
        updatedAt: "2026-12-15T06:01:00Z",
        stale: true,
      },
    });
    const staleHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView album={staleAlbum} onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(staleHtml).toContain("Backing up · 40%");
    expect(staleHtml).toContain(">40 / 100 files · 400 MB / 1 GB</p>");
    expect(staleHtml).not.toContain("min left");

    const finishingAlbum = makeAlbum({
      status: "backing_up",
      canPay: false,
      belowMinOrder: false,
      uploadProgress: {
        status: "completed",
        percent: 100,
        totalItems: 100,
        completedItems: 100,
        failedItems: 0,
        totalBytes: 1_000_000_000,
        completedBytes: 1_000_000_000,
        bytesPerSec: null,
        etaSeconds: null,
        startedAt: "2026-12-15T06:00:00Z",
        updatedAt: "2026-12-15T06:10:00Z",
        stale: false,
      },
    });
    const finishingHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView album={finishingAlbum} onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(finishingHtml).toContain("Finishing backup…");
    expect(finishingHtml).toContain('width:100%');
    expect(finishingHtml).toContain("100 / 100 files uploaded · preparing album link");
  });

  it("renders separate backup completed indicator when archivedAt is set (en & id) and falls back otherwise", () => {
    const archivedAlbum = makeAlbum({
      status: "completed",
      canPay: false,
      belowMinOrder: false,
      shareLinks: [{ id: 9, title: "GP", url: "https://photos.app.goo.gl/done" }],
      archivedAt: "2026-12-15T06:30:00Z",
    });

    const htmlEn = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView album={archivedAlbum} onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(htmlEn).toContain('data-slot="separate-backup-completed"');
    expect(htmlEn).toContain("Separate backup completed");
    expect(htmlEn).toContain("ready for link recovery");
    expect(htmlEn).not.toContain("One price covers both your Google Photos album");

    const htmlId = renderToStaticMarkup(
      <I18nProvider initialLocale="id">
        <AlbumDetailView album={archivedAlbum} onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(htmlId).toContain('data-slot="separate-backup-completed"');
    expect(htmlId).toContain("Cadangan terpisah selesai");
    expect(htmlId).toContain("siap untuk pemulihan tautan");

    const pendingAlbum = makeAlbum({
      status: "completed",
      canPay: false,
      belowMinOrder: false,
      shareLinks: [{ id: 9, title: "GP", url: "https://photos.app.goo.gl/done" }],
      archivedAt: null,
    });
    const pendingHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView album={pendingAlbum} onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(pendingHtml).not.toContain('data-slot="separate-backup-completed"');
    expect(pendingHtml).toContain("One price covers both your Google Photos album");

    const cancelledAlbum = makeAlbum({
      status: "cancelled",
      canPay: false,
      belowMinOrder: false,
      archivedAt: "2026-12-15T06:30:00Z",
    });
    const cancelledHtml = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView album={cancelledAlbum} onChanged={() => {}} />
      </I18nProvider>,
    );
    expect(cancelledHtml).not.toContain('data-slot="separate-backup-completed"');
  });

  it("mounts the sticky hero illustration inside the scroll region for shrink-on-scroll", () => {
    const album = makeAlbum();
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <AlbumDetailView album={album} onChanged={() => {}} />
      </I18nProvider>,
    );
    const scrollRegionIdx = html.indexOf('data-slot="scroll-region"');
    const heroIdx = html.indexOf('data-slot="album-hero"');
    expect(scrollRegionIdx).toBeGreaterThan(-1);
    expect(heroIdx).toBeGreaterThan(scrollRegionIdx);
    expect(html).toContain("sticky top-0");
    expect(html).toContain("view-transition-name:album-surface-42");
  });

  it("computes 1:1 scroll-linked hero shrink metrics without altering flow height", () => {
    const rest = computeHeroShrink(844, 0);
    expect(rest.maxHeight).toBe(321);
    expect(rest.minHeight).toBe(80);
    expect(rest.height).toBe(321);
    expect(rest.marginBottom).toBe(0);
    expect(rest.blobScale).toBe(1);
    expect(rest.stuck).toBe(false);

    const mid = computeHeroShrink(844, 120);
    expect(mid.height).toBe(201);
    expect(mid.marginBottom).toBe(120);
    expect(mid.height + mid.marginBottom).toBe(rest.maxHeight);
    expect(mid.blobScale).toBeCloseTo(Math.sqrt(201 / 321), 5);
    expect(mid.stuck).toBe(false);

    const past = computeHeroShrink(844, 300);
    expect(past.height).toBe(80);
    expect(past.marginBottom).toBe(241);
    expect(past.height + past.marginBottom).toBe(rest.maxHeight);
    expect(past.blobScale).toBeCloseTo(Math.sqrt(80 / 321), 5);
    expect(past.stuck).toBe(true);

    // Clamps negative overscroll cleanly and adapts minHeight on smaller viewports
    const overscroll = computeHeroShrink(667, -20);
    expect(overscroll.height).toBe(253);
    expect(overscroll.marginBottom).toBe(0);
    expect(overscroll.blobScale).toBe(1);
    expect(overscroll.stuck).toBe(false);

    const smallViewport = computeHeroShrink(667, 250);
    expect(smallViewport.minHeight).toBe(67);
    expect(smallViewport.height).toBe(67);
    expect(smallViewport.height + smallViewport.marginBottom).toBe(253);
    expect(smallViewport.stuck).toBe(true);
  });
});
