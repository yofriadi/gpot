import { useCallback, useEffect, useState } from "react";
import type { Album } from "../api";
import { api } from "../api";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ScrollRegion } from "@/components/ui/scroll-region";
import { ErrorState, LoadingState } from "@/components/ui/state-view";
import { monthYearLabel } from "@/components/ui/sticky-month-header";

/**
 * Album detail page (album-portal spec): deep-linkable per-album view —
 * full-bleed illustration (~38% height), date-and-price row, title,
 * description, independently scrollable price breakdown, and a single
 * status-as-action button. No back/close control in v1 (browser back
 * suffices).
 *
 * Data is fetched client-side (`api.mySources()`, like every customer page)
 * and the album selected by numeric id: a non-numeric, unknown, or
 * foreign-owned id renders not-found without revealing existence.
 */
export function AlbumDetailPage({ id }: { id: string }) {
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    return api
      .mySources()
      .then((res) => setAlbums(res.sources))
      .catch(() => setError("Could not load this album"));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Strict decimal ids only — Number("1e3")/Number(" 12 ") would otherwise
  // pass; any non-conforming id is rejected without waiting for data.
  const numericId = /^\d+$/.test(id) ? Number(id) : NaN;
  if (!Number.isInteger(numericId) || numericId <= 0) return <NotFoundView />;

  if (error) {
    return (
      <div className="grid min-h-screen place-items-center bg-background">
        <ErrorState message={error} onRetry={() => void load()} />
      </div>
    );
  }
  if (albums === null) {
    return (
      <div className="grid min-h-screen place-items-center bg-background">
        <LoadingState message="Loading album…" />
      </div>
    );
  }

  // Unknown or foreign id → the same not-found view (no existence leak).
  const album = albums.find((a) => a.id === numericId);
  if (!album) return <NotFoundView />;

  return <AlbumDetailView album={album} />;
}

/** Mirrors the router's root not-found presentation. */
function NotFoundView() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 text-muted-foreground">
      Not found.
    </div>
  );
}

// ---------------------------------------------------------------------------
// Illustration
// ---------------------------------------------------------------------------

/** Deterministic 0..1 PRNG (mulberry32) seeded by the album id. */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ILLUSTRATION_BACKGROUNDS = [
  "fill-secondary-container",
  "fill-tertiary-container",
  "fill-accent",
  "fill-muted",
] as const;

const ILLUSTRATION_SHAPES = [
  "fill-primary",
  "fill-tertiary-container",
  "fill-secondary",
  "fill-error-container-muted",
] as const;

/**
 * Full-bleed top area (~38% of the viewport height): a deterministic
 * M3-toned SVG illustration derived from the album id — same id, same
 * artwork. Real album photos are not Worker-fetchable (deferred, backlog).
 */
function AlbumIllustration({ id }: { id: number }) {
  const rand = seededRandom(id * 2654435761);
  const background = ILLUSTRATION_BACKGROUNDS[id % ILLUSTRATION_BACKGROUNDS.length];
  const blobs = Array.from({ length: 5 }, (_, i) => ({
    cx: 8 + rand() * 84,
    cy: 6 + rand() * 60,
    r: 9 + rand() * 17,
    fill: ILLUSTRATION_SHAPES[(id + i) % ILLUSTRATION_SHAPES.length],
    opacity: 0.35 + rand() * 0.4,
  }));
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 70"
      preserveAspectRatio="xMidYMid slice"
      className="h-[38dvh] w-full shrink-0"
    >
      <rect x="0" y="0" width="100" height="70" className={cn(background)} />
      {blobs.map((b, i) => (
        <circle
          key={i}
          cx={b.cx}
          cy={b.cy}
          r={b.r}
          fillOpacity={b.opacity}
          className={b.fill}
        />
      ))}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Price breakdown
// ---------------------------------------------------------------------------

const PHOTO_TIERS = ["≤12MP", "12–50MP", ">50MP"] as const;
const VIDEO_TIERS = ["≤720p", "721–2159px", "≥2160px"] as const;

/** Same GB formatting the admin panel renders (billing-panel). */
function formatBytesGb(bytes: number): string {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return "—";
  const value = BigInt(bytes);
  const scale = 10n ** 9n;
  const fraction = (value % scale).toString().padStart(9, "0").replace(/0+$/, "");
  return `${value / scale}${fraction ? `.${fraction}` : ""} GB`;
}

function formatIdr(amount: number): string {
  return `Rp ${amount.toLocaleString("id-ID")}`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function BreakdownRow({ label, charge }: { label: string; charge?: number }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <span className="text-sm">{label}</span>
      {charge !== undefined && (
        <span className="text-sm font-medium whitespace-nowrap">{formatIdr(charge)}</span>
      )}
    </div>
  );
}

/**
 * Price breakdown from the latest issued quote's frozen item breakdown (the
 * same data the admin panel shows), in the independently scrollable region.
 * States: v2 → per-tier counts + charges; v1 → tier counts with a honesty
 * caption; no breakdown → quote-total counts with the same caption; no issued
 * quote → the not-quoted-yet state only. The flat fixed-fee/items/bytes
 * component split is never shown.
 */
function PriceBreakdown({ album }: { album: Album }) {
  if (!album.stats) {
    return (
      <p className="text-sm text-muted-foreground">
        Not quoted yet — your price will appear here once the backup has been inspected.
      </p>
    );
  }

  const detail = album.breakdown;

  if (detail?.v === 2) {
    const card = detail.rateCard;
    const photoUnit = [card.photoBucket1Idr, card.photoBucket2Idr, card.photoBucket3Idr];
    return (
      <div className="divide-y divide-border/40">
        {detail.photos.map((count, i) =>
          count > 0 ? (
            <BreakdownRow
              key={`photo-${i}`}
              label={`${plural(count, "photo")} ${PHOTO_TIERS[i]}`}
              charge={count * photoUnit[i]}
            />
          ) : null,
        )}
        {detail.videos.map((count, i) =>
          count > 0 ? (
            <BreakdownRow
              key={`video-${i}`}
              label={`${plural(count, "video")} ${VIDEO_TIERS[i]} (${detail.videoMinutes[i]} min)`}
              charge={detail.videoChargedIdr[i]}
            />
          ) : null,
        )}
        {detail.bytesBrackets.some((b) => b > 0) && (
          <BreakdownRow
            label={`Bytes per bracket: ${detail.bytesBrackets.map(formatBytesGb).join(" / ")}`}
          />
        )}
      </div>
    );
  }

  if (detail) {
    // v1: quantities were frozen, per-item charges were not.
    return (
      <div className="space-y-1 text-sm">
        <p>
          Photos: {detail.photos[0]} ≤12MP · {detail.photos[1]} 12–50MP · {detail.photos[2]} &gt;50MP
        </p>
        <p>
          Videos: {detail.videos[0]} ≤720p ({detail.videoMinutes[0]} min) · {detail.videos[1]}{" "}
          721–2159px ({detail.videoMinutes[1]} min) · {detail.videos[2]} ≥2160px (
          {detail.videoMinutes[2]} min)
        </p>
        <p className="pt-2 text-xs text-muted-foreground">
          Per-item charges were not recorded for this quote.
        </p>
      </div>
    );
  }

  // Legacy pre-freeze quote: only the quote totals are known.
  return (
    <div className="space-y-1 text-sm">
      <p>
        {plural(album.stats.photoCount, "photo")} · {plural(album.stats.videoCount, "video")}
      </p>
      <p className="pt-2 text-xs text-muted-foreground">
        Per-item charges were not recorded for this quote.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Status-as-action button
// ---------------------------------------------------------------------------

type AlbumAction =
  | { kind: "open"; url: string }
  | { kind: "pay" }
  | { kind: "cancelled" }
  | { kind: "progress" };

/**
 * The action button encodes the album status (no separate status text).
 * Keys off share presence, billing settlement, and cancellation:
 *  - cancelled → disabled (cancelled albums expose no share URLs)
 *  - payment due → "Pay" — regardless of share delivery
 *  - share delivered (completed, or delivered-but-not-quoted) → open Google
 *    Photos at the primary (latest) share URL
 *  - otherwise → non-link "Backing up…" progress state
 */
function albumAction(album: Album): AlbumAction {
  if (album.status === "cancelled") return { kind: "cancelled" };
  if (album.status === "awaiting_payment") return { kind: "pay" };
  if (album.shareLinks.length > 0) return { kind: "open", url: album.shareLinks[0].url };
  return { kind: "progress" };
}

const PILL =
  "inline-flex h-14 items-center justify-center rounded-full px-8 font-heading text-base font-medium";

function AlbumActionButton({ album }: { album: Album }) {
  const action = albumAction(album);
  switch (action.kind) {
    case "open":
      return (
        <a
          href={action.url}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(PILL, "bg-primary text-primary-foreground shadow-lg transition-transform active:scale-95")}
        >
          Open in Google Photos
        </a>
      );
    case "pay":
      // Open Question #1, resolved for v1 (task 5.6): the Pay button renders
      // the owed state but performs no action — there is no customer payment
      // flow (payments are admin-recorded; the customer settles with the
      // admin directly). A destination (contact link, instructions sheet, …)
      // is backlog.
      return (
        <Button className={cn(PILL, "bg-primary text-primary-foreground shadow-lg")}>
          Pay
        </Button>
      );
    case "cancelled":
      return (
        <Button isDisabled className={cn(PILL, "bg-muted text-muted-foreground")}>
          Cancelled
        </Button>
      );
    case "progress":
      return (
        <Button isDisabled aria-live="polite" className={cn(PILL, "bg-secondary-container text-on-secondary-container")}>
          <span className="animate-pulse">Backing up…</span>
        </Button>
      );
  }
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

function AlbumDetailView({ album }: { album: Album }) {
  return (
    <div className="flex h-dvh flex-col bg-background">
      <AlbumIllustration id={album.id} />

      <div className="max-h-[40dvh] shrink-0 overflow-y-auto px-6 pt-4">
        {/* Date left, total price right — latest issued quote amount. */}
        <div className="flex items-baseline justify-between gap-4">
          <p className="text-sm text-muted-foreground">{monthYearLabel(album.createdAt)}</p>
          {album.stats && (
            <p className="font-heading text-lg font-semibold text-foreground">
              {formatIdr(album.stats.amountIdr)}
            </p>
          )}
        </div>
        <h1 className="pt-1 font-heading text-2xl font-semibold text-foreground">
          {album.title}
        </h1>
        {album.description && (
          <p className="pt-1 text-sm leading-snug whitespace-pre-line text-foreground/80">
            {album.description}
          </p>
        )}
      </div>

      {/* Only this region scrolls — the rest of the page fits one screen. */}
      <ScrollRegion
        className="mt-4 min-h-0 flex-1 px-6 pb-1"
        role="region"
        tabIndex={0}
        aria-label="Price breakdown"
      >
        <p className="pb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Price breakdown
        </p>
        <PriceBreakdown album={album} />
      </ScrollRegion>

      <div className="flex shrink-0 justify-center px-6 py-4">
        <AlbumActionButton album={album} />
      </div>
    </div>
  );
}
