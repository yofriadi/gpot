import { ILLUSTRATION_BACKGROUNDS, ILLUSTRATION_SHAPES, seededRandom } from "../lib/illustration";
import { FormEvent, useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { IconShieldCheck } from "@tabler/icons-react";
import type { Album, AlbumMediaBreakdown, UploadProgress } from "../api";
import { ApiError, api } from "../api";
import type { AlbumPaymentReturn } from "../routes/albums.$id";
import { readAlbums, writeAlbums } from "../albums-cache";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { useI18n, type Messages } from "../i18n";
import { useAlbumRevalidation } from "../use-album-revalidation";
import { albumSurfaceTransition, albumTitleTransition } from "../view-transition";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollRegion } from "@/components/ui/scroll-region";
import { ErrorState, LoadingState } from "@/components/ui/state-view";
import { fullDateLabel } from "@/components/ui/sticky-month-header";

/**
 * Album detail page (album-portal spec): deep-linkable per-album view —
 * full-bleed illustration (~38% height), date-and-price row, title,
 * description, independently scrollable price breakdown, and a single
 * status-as-action button. No back/close control in v1 (browser back
 * suffices).
 *
 * Data is read synchronously from the client-side album cache and revalidated
 * in the background (`api.mySources()`, like every customer page), so arriving
 * here from the list renders real content in the same commit as the navigation
 * — a view transition snapshots the committed DOM, so a `LoadingState` here is
 * what would animate. The album is selected by numeric id: a non-numeric,
 * unknown, or foreign-owned id renders not-found without revealing existence.
 */
export function AlbumDetailPage({
  id,
  paymentReturn,
}: {
  id: string;
  paymentReturn?: AlbumPaymentReturn;
}) {
  const { t } = useI18n();
  // See `albums-cache.ts`: the cache is navigation continuity, not a source of
  // truth, and the fetch below still runs as a background revalidation.
  const [albums, setAlbums] = useState<Album[] | null>(() => readAlbums());
  const [loadFailed, setLoadFailed] = useState(false);
  // Whether the first background revalidation has settled. Needed because a
  // NON-EMPTY cache that lacks this id must not render not-found immediately:
  // the album may have been created on another device, or the cache may be from
  // an earlier session. Small integer ids collide easily, and showing not-found
  // then swapping to content is worse than a spinner.
  const [revalidated, setRevalidated] = useState(false);

  // `silent` is for the background poll in `useAlbumRevalidation`. A silent
  // revalidation only ever swaps in a successfully fetched list, and it never
  // RESETS `revalidated`: doing so would drop a confirmed not-found (or error)
  // back to the loading spinner on every tick. It resolves `true` when the
  // request succeeded and `false` when it did not, which is what the hook counts
  // to back off after repeated failures.
  const load = useCallback((opts?: { silent?: boolean }): Promise<boolean> => {
    const silent = opts?.silent === true;
    if (!silent) {
      setLoadFailed(false);
      // Reset alongside the error. Without this, a Retry from the "warm cache
      // lacks this id and the fetch failed" state falls straight through to the
      // not-found view: `revalidated` is still true from the attempt that failed
      // and `error` was just cleared, so neither the loading guard nor the error
      // branch catches the render, and an unconfirmed not-found is asserted while
      // the retry is still in flight.
      setRevalidated(false);
    }
    return api
      .mySources()
      .then((res) => {
        setAlbums(res.sources);
        // A success is authoritative whether the load was silent or not: it
        // confirms the list, and it clears an error left by an earlier failure.
        // Without the clear, a silent poll that succeeds over a failed mount
        // load leaves "Could not load this album" on screen for an id the fresh
        // list provably lacks — the error branch outranks the confirmed-absent
        // one, so the customer keeps getting a Retry for a not-found.
        setRevalidated(true);
        setLoadFailed(false);
        return true;
      })
      .catch(() => {
        if (!silent) setLoadFailed(true);
        return false;
      })
      .finally(() => {
        if (!silent) setRevalidated(true);
      });
  }, []);

  const silentReload = useCallback(() => load({ silent: true }), [load]);

  useEffect(() => {
    void load();
  }, [load]);

  // Strict decimal ids only — Number("1e3")/Number(" 12 ") would otherwise
  // pass; any non-conforming id is rejected without waiting for data.
  const numericId = /^\d+$/.test(id) ? Number(id) : NaN;

  // Keep polling while returning from a completed SumoPod checkout and the
  // webhook has not flipped the album out of `awaiting_payment` yet.
  const currentAlbum = Number.isInteger(numericId) && numericId > 0
    ? albums?.find((a) => a.id === numericId)
    : undefined;
  const awaitingPaymentConfirmation =
    paymentReturn === "success" && currentAlbum?.status === "awaiting_payment";

  // The submission kick can quote a folder seconds after the POST, and a
  // SumoPod webhook can land seconds after return; see `use-album-revalidation.ts`.
  useAlbumRevalidation(albums, silentReload, awaitingPaymentConfirmation);

  // The single place the cache is written: an effect, so it runs only after
  // commit and only on the client. Never inside a state updater, which can run
  // during render.
  useEffect(() => {
    if (albums !== null) writeAlbums(albums);
  }, [albums]);

  if (!Number.isInteger(numericId) || numericId <= 0) return <NotFoundView />;

  const retry = () => void load();

  // Cold load with an empty cache: the error state with retry, or the loading
  // state — exactly as before this change. The error branch is gated on
  // `albums === null` on purpose. Now that the state is cache-initialized, an
  // unguarded `if (error)` would let one transient revalidation failure replace
  // already-rendered content with a full-page error; the list page guards the
  // same way. Revalidation therefore never flashes a loading state over
  // content, because `albums` stays non-null throughout.
  if (albums === null) {
    return (
      <StateFrame>
        {loadFailed ? (
          <ErrorState message={t.portal.loadAlbumError} onRetry={retry} />
        ) : (
          <LoadingState message={t.portal.loadingAlbum} />
        )}
      </StateFrame>
    );
  }

  // Unknown or foreign id → the same not-found view (no existence leak).
  const album = albums.find((a) => a.id === numericId);
  if (!album) {
    // Stale cache without this id: hold the loading state until the first
    // revalidation settles rather than asserting a not-found we have not
    // confirmed.
    if (!revalidated) {
      return (
        <StateFrame>
          <LoadingState message={t.portal.loadingAlbum} />
        </StateFrame>
      );
    }
    // The revalidation failed and the cache has nothing for this id, so "not
    // yours" and "could not check" are indistinguishable — offer a retry rather
    // than a not-found view the data does not support.
    if (loadFailed) {
      return (
        <StateFrame>
          <ErrorState message={t.portal.loadAlbumError} onRetry={retry} />
        </StateFrame>
      );
    }
    return <NotFoundView />;
  }

  return (
    <AlbumDetailView
      album={album}
      paymentReturn={paymentReturn}
      onChanged={silentReload}
    />
  );
}

/**
 * Centered full-viewport frame for the loading and error states. These keep
 * `min-h-screen` rather than `dvh` deliberately: none of them has bottom-fixed
 * UI, so the largest-viewport unit is the correct one there. The bottom inset is
 * here because `viewport-fit=cover` is document-level and this frame manages no
 * insets of its own — same reasoning as the four page roots.
 */
function StateFrame({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-screen place-items-center bg-background pb-[env(safe-area-inset-bottom)]">
      {children}
    </div>
  );
}

/** Mirrors the router's root not-found presentation, inset padding included. */
function NotFoundView() {
  const { t } = useI18n();
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 pb-[env(safe-area-inset-bottom)] text-muted-foreground">
      {t.meta.notFound}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Illustration
// ---------------------------------------------------------------------------

// The PRNG and palettes live in `lib/illustration.ts`, shared with the
// no-albums empty state (design D2 of add-empty-state-example-flow).

const HERO_EXPANDED_RATIO = 0.38; // matches h-[38dvh]
const HERO_COLLAPSED_RATIO = 0.1;
const HERO_MIN_HEIGHT_PX = 56;
const HERO_MAX_COLLAPSED_HEIGHT_PX = 80;

export interface HeroShrinkMetrics {
  maxHeight: number;
  minHeight: number;
  collapseRange: number;
  height: number;
  marginBottom: number;
  blobScale: number;
  stuck: boolean;
}

/**
 * Pure scroll-linked hero sizing math: keeps `height + marginBottom === maxHeight`
 * so the scroller's `scrollHeight` stays invariant as the hero collapses.
 */
export function computeHeroShrink(
  viewportHeight: number,
  scrollTop: number,
): HeroShrinkMetrics {
  if (viewportHeight <= 0) {
    return {
      maxHeight: 0,
      minHeight: 0,
      collapseRange: 0,
      height: 0,
      marginBottom: 0,
      blobScale: 1,
      stuck: false,
    };
  }
  const maxHeight = Math.round(viewportHeight * HERO_EXPANDED_RATIO);
  const minHeight = Math.min(
    maxHeight,
    Math.round(
      Math.min(
        HERO_MAX_COLLAPSED_HEIGHT_PX,
        Math.max(HERO_MIN_HEIGHT_PX, viewportHeight * HERO_COLLAPSED_RATIO),
      ),
    ),
  );
  const collapseRange = Math.max(0, maxHeight - minHeight);
  const clampedScroll = Math.max(0, scrollTop);
  const collapsed = Math.min(collapseRange, clampedScroll);
  const height = maxHeight - collapsed;
  const blobScale = collapsed === 0 ? 1 : Math.sqrt(height / maxHeight);

  return {
    maxHeight,
    minHeight,
    collapseRange,
    height,
    marginBottom: collapsed,
    blobScale,
    stuck: collapseRange > 0 && clampedScroll > collapseRange,
  };
}

/**
 * Drives the sticky hero's 1:1 shrink-on-scroll directly on the DOM nodes so
 * scrolling never triggers React re-renders or shifts the scroller's scrollHeight.
 */
function useShrinkingHero(albumId: number) {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLDivElement>(null);
  const blobsRef = useRef<SVGGElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const scroller = scrollRef.current;
    const hero = heroRef.current;
    if (!root || !scroller || !hero) return;

    const motionQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;

    let viewportHeight = root.clientHeight;

    const apply = () => {
      const metrics = computeHeroShrink(viewportHeight, scroller.scrollTop);
      if (metrics.maxHeight <= 0) return;

      if (metrics.marginBottom === 0) {
        hero.style.height = "";
        hero.style.marginBottom = "";
      } else {
        hero.style.height = `${metrics.height}px`;
        hero.style.marginBottom = `${metrics.marginBottom}px`;
      }

      if (metrics.stuck) {
        hero.dataset.stuck = "true";
      } else {
        delete hero.dataset.stuck;
      }

      const blobs = blobsRef.current;
      if (blobs) {
        if (metrics.marginBottom === 0 || motionQuery?.matches) {
          blobs.removeAttribute("transform");
        } else {
          blobs.setAttribute(
            "transform",
            `translate(50 35) scale(${metrics.blobScale.toFixed(4)}) translate(-50 -35)`,
          );
        }
      }
    };

    const sync = () => {
      viewportHeight = root.clientHeight;
      apply();
    };

    scroller.scrollTop = 0;
    sync();

    scroller.addEventListener("scroll", apply, { passive: true });
    motionQuery?.addEventListener("change", apply);
    const observer =
      typeof ResizeObserver === "function" ? new ResizeObserver(sync) : null;
    observer?.observe(root);

    return () => {
      scroller.removeEventListener("scroll", apply);
      motionQuery?.removeEventListener("change", apply);
      observer?.disconnect();
    };
  }, [albumId]);

  return { rootRef, scrollRef, heroRef, blobsRef };
}

/**
 * Full-bleed top area (~38% of the viewport height): a deterministic
 * M3-toned SVG illustration derived from the album id — same id, same
 * artwork. Real album photos are not Worker-fetchable (deferred, backlog).
 */
function AlbumIllustration({
  id,
  blobsRef,
}: {
  id: number;
  blobsRef?: Ref<SVGGElement>;
}) {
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
      className="h-full w-full"
    >
      <rect x="0" y="0" width="100" height="70" className={cn(background)} />
      <g ref={blobsRef}>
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
      </g>
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Price breakdown
// ---------------------------------------------------------------------------

/** Same GB formatting the admin panel renders (billing-panel). */
function formatBytesGb(bytes: number): string {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return "—";
  const value = BigInt(bytes);
  const scale = 10n ** 9n;
  const fraction = (value % scale).toString().padStart(9, "0").replace(/0+$/, "");
  return `${value / scale}${fraction ? `.${fraction}` : ""} GB`;
}
function formatCompactBytes(bytes: number): string {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return "—";
  if (bytes >= 1_000_000_000) {
    return `${Number((bytes / 1_000_000_000).toFixed(2))} GB`;
  }
  if (bytes >= 1_000_000) {
    return `${Number((bytes / 1_000_000).toFixed(1))} MB`;
  }
  if (bytes >= 1_000) {
    return `${Math.round(bytes / 1_000)} KB`;
  }
  return `${bytes} B`;
}
function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const totalSec = Math.round(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}
const MIME_LABELS: Record<string, string> = {
  "image/jpeg": "JPEG",
  "image/png": "PNG",
  "image/heic": "HEIC",
  "image/heif": "HEIF",
  "image/webp": "WebP",
  "image/gif": "GIF",
  "image/tiff": "TIFF",
  "image/x-nikon-nef": "Nikon RAW (NEF)",
  "image/x-canon-cr2": "Canon RAW (CR2)",
  "image/x-canon-cr3": "Canon RAW (CR3)",
  "image/x-sony-arw": "Sony RAW (ARW)",
  "image/x-adobe-dng": "Adobe DNG",
  "image/dng": "Adobe DNG",
  "image/x-fuji-raf": "Fujifilm RAW (RAF)",
  "image/x-olympus-orf": "Olympus RAW (ORF)",
  "image/x-pentax-pef": "Pentax RAW (PEF)",
  "video/mp4": "MP4",
  "video/quicktime": "QuickTime (MOV)",
};
function formatMimeLabel(mime: string): string {
  return MIME_LABELS[mime.toLowerCase()] ?? mime.replace(/^(image|video)\/(x-)?/i, "").toUpperCase();
}
function ceilStorageCharge(bytes: number, perGbIdr: number): number {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || perGbIdr <= 0) return 0;
  return Number((BigInt(perGbIdr) * BigInt(bytes) + 999_999_999n) / 1_000_000_000n);
}
function formatIdr(amount: number): string {
  if (amount < 0) return `-${formatIdr(-amount)}`;
  return `Rp ${amount.toLocaleString("id-ID")}`;
}
function formatPercent(part: number, total: number): string {
  if (total <= 0 || part <= 0) return "0%";
  const pct = (part / total) * 100;
  return pct >= 10 || Number.isInteger(pct) ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`;
}

function BreakdownSectionLabel({ children }: { children: string }) {
  return (
    <p className="pt-3 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground/80 uppercase first:pt-0">
      {children}
    </p>
  );
}

function BreakdownRow({
  label,
  sublabel,
  value,
  charge,
  emphasize = false,
}: {
  label: string;
  sublabel?: string;
  value?: string;
  charge?: number;
  emphasize?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <div className="min-w-0">
        <span className={cn("text-sm", emphasize && "font-medium text-foreground")}>{label}</span>
        {sublabel && <p className="text-xs text-muted-foreground">{sublabel}</p>}
      </div>
      {charge !== undefined ? (
        <span
          className={cn(
            "text-sm whitespace-nowrap",
            emphasize ? "font-semibold text-foreground" : "font-medium",
          )}
        >
          {formatIdr(charge)}
        </span>
      ) : value !== undefined ? (
        <span className="text-sm text-muted-foreground whitespace-nowrap">{value}</span>
      ) : null}
    </div>
  );
}

function PriceBreakdownSkeleton() {
  const rows = [
    { label: "w-36", charge: "w-20" },
    { label: "w-44", charge: "w-16" },
    { label: "w-28", charge: "w-20" },
  ];
  return (
    <div aria-hidden="true" className="divide-y divide-border/40">
      {rows.map((row, i) => (
        <div key={i} className="flex items-center justify-between gap-4 py-2">
          <span className={cn("animate-pulse h-4 rounded-md bg-muted", row.label)} />
          <span className={cn("animate-pulse h-4 rounded-md bg-muted", row.charge)} />
        </div>
      ))}
    </div>
  );
}

/**
 * Price breakdown from the latest issued quote's frozen item breakdown (the
 * same data the admin panel shows), in the independently scrollable region.
 * States: v4 → photo/video size counts + total storage charge; no breakdown →
 * quote-total counts with an honesty caption; no issued quote → actionable
 * notices for `attention_needed` / `nothing_to_bill`, or a skeleton while
 * inspection/quoting is in progress (status lives on the action button).
 */
function PriceBreakdown({
  album,
  mediaBreakdown,
}: {
  album: Album;
  mediaBreakdown?: AlbumMediaBreakdown | null;
}) {
  const { t, localeTag } = useI18n();
  const bd = t.portal.detail.breakdown;

  if (!album.stats) {
    const progress = album.quoteProgress;
    if (progress?.stage === "nothing_to_bill") {
      return (
        <p className="text-sm text-muted-foreground">{t.portal.detail.notQuotedNothingToBill}</p>
      );
    }
    if (progress?.stage === "attention_needed") {
      return (
        <p className="text-sm text-destructive">{t.portal.detail.notQuotedAttentionNeeded}</p>
      );
    }
    return <PriceBreakdownSkeleton />;
  }

  const detail = album.breakdown;

  if (detail?.v === 4) {
    const hasBoth = detail.photoCount > 0 && detail.videoCount > 0;
    const rate = detail.rateCard.perGbIdr;
    const photoCharge = ceilStorageCharge(detail.photoBytes, rate);
    const videoCharge = ceilStorageCharge(detail.videoBytes, rate);
    const roundingDelta = detail.bytesIdr - (photoCharge + videoCharge);
    const showMinOrderPayable =
      detail.rateCard.minOrderIdr > 0 &&
      detail.bytesIdr > 0 &&
      detail.bytesIdr < detail.rateCard.minOrderIdr;

    const totalVideoDurationMs = mediaBreakdown?.matchesQuote
      ? mediaBreakdown.formats
          .filter((f) => f.kind === "video")
          .reduce((sum, f) => sum + f.totalDurationMs, 0)
      : 0;
    const videoDurationText = formatDuration(totalVideoDurationMs);

    const photoSubParts: string[] = [];
    if (detail.photoCount > 0) {
      photoSubParts.push(bd.avgSizePerFile(formatCompactBytes(Math.round(detail.photoBytes / detail.photoCount))));
      if (hasBoth) photoSubParts.push(formatPercent(detail.photoBytes, detail.totalBytes));
    }

    const videoSubParts: string[] = [];
    if (detail.videoCount > 0) {
      videoSubParts.push(bd.avgSizePerFile(formatCompactBytes(Math.round(detail.videoBytes / detail.videoCount))));
      if (videoDurationText) videoSubParts.push(videoDurationText);
      if (hasBoth) videoSubParts.push(formatPercent(detail.videoBytes, detail.totalBytes));
    }

    const hasFormats = Boolean(mediaBreakdown?.matchesQuote && mediaBreakdown.formats.length > 0);
    const hasResolutions = Boolean(
      mediaBreakdown?.matchesQuote &&
        (mediaBreakdown.photoResolutions.length > 0 || mediaBreakdown.videoResolutions.length > 0),
    );

    return (
      <div className="space-y-1 pb-2">
        <BreakdownSectionLabel>{bd.mediaHeading}</BreakdownSectionLabel>
        <div className="divide-y divide-border/40">
          {detail.photoCount > 0 && (
            <BreakdownRow
              label={t.common.photosCount(detail.photoCount)}
              sublabel={photoSubParts.join(" · ")}
              value={formatBytesGb(detail.photoBytes)}
            />
          )}
          {detail.videoCount > 0 && (
            <BreakdownRow
              label={t.common.videosCount(detail.videoCount)}
              sublabel={videoSubParts.join(" · ")}
              value={formatBytesGb(detail.videoBytes)}
            />
          )}
        </div>

        {hasFormats && mediaBreakdown && (
          <>
            <BreakdownSectionLabel>{bd.formatsHeading}</BreakdownSectionLabel>
            <div className="divide-y divide-border/40">
              {mediaBreakdown.formats.map((f) => {
                const countText =
                  f.kind === "video"
                    ? t.common.videosCount(f.count)
                    : t.common.photosCount(f.count);
                const dur = f.kind === "video" ? formatDuration(f.totalDurationMs) : "";
                const avg = formatCompactBytes(Math.round(f.bytes / Math.max(1, f.count)));
                const sub = [countText, dur, bd.avgSizePerFile(avg)].filter(Boolean).join(" · ");
                const share =
                  mediaBreakdown.formats.length > 1
                    ? ` (${formatPercent(f.bytes, detail.totalBytes)})`
                    : "";
                return (
                  <BreakdownRow
                    key={f.mime}
                    label={formatMimeLabel(f.mime)}
                    sublabel={sub}
                    value={`${formatCompactBytes(f.bytes)}${share}`}
                  />
                );
              })}
            </div>
          </>
        )}

        {hasResolutions && mediaBreakdown && (
          <>
            <BreakdownSectionLabel>{bd.resolutionsHeading}</BreakdownSectionLabel>
            <div className="divide-y divide-border/40">
              {mediaBreakdown.photoResolutions.map((r) => (
                <BreakdownRow
                  key={`photo-${r.tier}`}
                  label={bd.photoTiers[r.tier]}
                  sublabel={t.common.photosCount(r.count)}
                  value={formatCompactBytes(r.bytes)}
                />
              ))}
              {mediaBreakdown.videoResolutions.map((r) => {
                const dur = formatDuration(r.totalDurationMs);
                const sub = [t.common.videosCount(r.count), dur].filter(Boolean).join(" · ");
                return (
                  <BreakdownRow
                    key={`video-${r.tier}`}
                    label={bd.videoTiers[r.tier]}
                    sublabel={sub}
                    value={formatCompactBytes(r.bytes)}
                  />
                );
              })}
            </div>
          </>
        )}

        <BreakdownSectionLabel>{bd.chargesHeading}</BreakdownSectionLabel>
        <div className="divide-y divide-border/40">
          <BreakdownRow
            label={bd.storageRateLabel}
            value={bd.storageRateValue(formatIdr(rate))}
          />
          {hasBoth && (
            <>
              <BreakdownRow
                label={bd.photoStorageLine(formatCompactBytes(detail.photoBytes), formatIdr(rate))}
                charge={photoCharge}
              />
              <BreakdownRow
                label={bd.videoStorageLine(formatCompactBytes(detail.videoBytes), formatIdr(rate))}
                charge={videoCharge}
              />
              {roundingDelta !== 0 && (
                <BreakdownRow label={bd.roundingAdjustment} charge={roundingDelta} />
              )}
            </>
          )}
          <BreakdownRow
            label={t.portal.detail.storageChargeLine(
              formatBytesGb(detail.totalBytes),
              formatIdr(rate),
            )}
            charge={detail.bytesIdr}
            emphasize
          />
          {showMinOrderPayable && (
            <BreakdownRow
              label={bd.minOrderPayableLabel}
              charge={detail.rateCard.minOrderIdr}
              emphasize
            />
          )}
        </div>

        {mediaBreakdown?.matchesQuote && mediaBreakdown.excludedCount > 0 && (
          <p className="pt-2 text-xs text-muted-foreground" data-locale={localeTag}>
            {bd.excludedFilesNote(mediaBreakdown.excludedCount)}
          </p>
        )}
      </div>
    );
  }

  // Fallback when no frozen breakdown JSON was recorded: only quote totals are known.
  return (
    <div className="space-y-1 text-sm">
      <p>
        {t.common.photosCount(album.stats.photoCount)} ·{" "}
        {t.common.videosCount(album.stats.videoCount)}
      </p>
      <p className="pt-2 text-xs text-muted-foreground">{t.portal.detail.perItemNotRecorded}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Status-as-action button
// ---------------------------------------------------------------------------

type AlbumAction =
  | { kind: "open"; url: string }
  | { kind: "pay"; state: "ready" | "updating" }
  | { kind: "cancelled" }
  | { kind: "progress"; status: "preparing_quote" | "backing_up" };

/**
 * The action button encodes the album status (no separate status text).
 * Keys off share presence, billing settlement, and cancellation:
 *  - cancelled → disabled (cancelled albums expose no share URLs)
 *  - payment due → "Pay" (initiates SumoPod checkout when `canPay` is true,
 *    with a minimum-payment note below when `belowMinOrder` is true, or
 *    disabled "Updating quote…" while a stale quote awaits re-pricing)
 *  - share delivered (completed, or delivered-but-not-quoted) → open Google
 *    Photos at the primary (latest) share URL
 *  - preparing_quote → non-link "Checking & preparing quote…" progress state
 *  - otherwise → non-link "Backing up…" progress state
 */
function albumAction(album: Album): AlbumAction {
  if (album.status === "cancelled") return { kind: "cancelled" };
  if (album.status === "awaiting_payment") {
    return { kind: "pay", state: album.canPay ? "ready" : "updating" };
  }
  if (album.shareLinks.length > 0) return { kind: "open", url: album.shareLinks[0].url };
  return {
    kind: "progress",
    status: album.status === "preparing_quote" ? "preparing_quote" : "backing_up",
  };
}

function formatUploadEta(etaSeconds: number, t: Messages): string {
  if (etaSeconds < 60) return t.portal.detail.uploadEtaLessThanMinute;
  const totalMinutes = Math.round(etaSeconds / 60);
  if (totalMinutes < 60) return t.portal.detail.uploadEtaMinutes(totalMinutes);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0
    ? t.portal.detail.uploadEtaHoursMinutes(hours, minutes)
    : t.portal.detail.uploadEtaHours(hours);
}

function formatUploadProgressCaption(progress: UploadProgress, t: Messages): string | null {
  if (progress.status === "completed") {
    return progress.totalItems > 0
      ? t.portal.detail.uploadFinishingNote(progress.completedItems, progress.totalItems)
      : t.portal.detail.uploadFinishingGenericNote;
  }
  const parts: string[] = [];
  if (progress.etaSeconds !== null && !progress.stale) {
    parts.push(formatUploadEta(progress.etaSeconds, t));
  }
  if (progress.totalItems > 0) {
    parts.push(t.portal.detail.uploadFilesProgress(progress.completedItems, progress.totalItems));
  }
  if (progress.totalBytes > 0) {
    parts.push(
      `${formatCompactBytes(progress.completedBytes)} / ${formatCompactBytes(progress.totalBytes)}`,
    );
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

const PILL =
  "inline-flex h-14 items-center justify-center rounded-full px-8 font-heading text-base font-medium";

function AlbumActionButton({
  album,
  paymentReturn,
  paying,
  isBelowMinOrder,
  hasUploadProgressNote,
  onPayClick,
}: {
  album: Album;
  paymentReturn?: AlbumPaymentReturn;
  paying: boolean;
  isBelowMinOrder: boolean;
  hasUploadProgressNote: boolean;
  onPayClick: () => void;
}) {
  const { t } = useI18n();
  const action = albumAction(album);

  switch (action.kind) {
    case "open":
      return (
        <a
          href={action.url}
          target="_blank"
          rel="noopener noreferrer"
          // Marks this anchor as a control rather than a content link: the base
          // layer's `user-select: none` / `-webkit-touch-callout: none` rule
          // selects `a[data-slot]`, so the admin tables' links stay selectable
          // and keep iOS's long-press "Copy Link", while this pill does not.
          data-slot="album-action-link"
          // `active:translate-y-px`, not `scale-95`. The three `Button` variants
          // of this control already inherit the 1px press nudge from
          // `button.tsx`, and a 5% scale on a pill this wide reads as a large
          // jump rather than as feedback. All four states therefore share one
          // idiom, and only this raw `<a>` needed changing — the Buttons need
          // nothing, the nudge being in their base. `transition-transform`
          // covers it: Tailwind v4 expands that utility to
          // `transform, translate, scale, rotate`.
          className={cn(
            PILL,
            "bg-primary text-primary-foreground shadow-lg transition-transform duration-(--duration-press) ease-(--ease-out) active:translate-y-px",
          )}
        >
          {t.portal.detail.actionOpen}
        </a>
      );
    case "pay":
      if (action.state === "updating") {
        return (
          <Button
            disabled
            aria-live="polite"
            className={cn(PILL, "bg-tertiary-container text-on-tertiary-container")}
          >
            <span className="animate-pulse">{t.portal.detail.actionUpdatingQuote}</span>
          </Button>
        );
      }
      if (paymentReturn === "success") {
        return (
          <Button
            disabled
            aria-live="polite"
            className={cn(PILL, "bg-tertiary-container text-on-tertiary-container")}
          >
            <span className="animate-pulse">{t.portal.detail.actionConfirmingPayment}</span>
          </Button>
        );
      }
      return (
        <Button
          disabled={paying}
          aria-describedby={isBelowMinOrder ? "below-min-order-note" : undefined}
          onClick={onPayClick}
          className={cn(PILL, "bg-primary text-primary-foreground shadow-lg")}
        >
          {paying ? t.portal.detail.actionPaying : t.portal.detail.actionPay}
        </Button>
      );
    case "cancelled":
      return (
        <Button disabled className={cn(PILL, "bg-muted text-muted-foreground")}>
          {t.portal.detail.actionCancelled}
        </Button>
      );
    case "progress":
      if (
        action.status === "preparing_quote" &&
        album.quoteProgress?.stage === "attention_needed"
      ) {
        return (
          <Button disabled className={cn(PILL, "bg-muted text-muted-foreground")}>
            {t.portal.detail.actionAttentionNeeded}
          </Button>
        );
      }
      if (
        action.status === "preparing_quote" &&
        album.quoteProgress?.stage === "nothing_to_bill"
      ) {
        return (
          <Button disabled className={cn(PILL, "bg-muted text-muted-foreground")}>
            {t.portal.detail.actionNothingToBill}
          </Button>
        );
      }
      if (action.status === "backing_up" && album.uploadProgress) {
        const progress = album.uploadProgress;
        const pct = Math.min(100, Math.max(0, Math.round(progress.percent)));
        const isFinishing = progress.status === "completed";
        return (
          <Button
            disabled
            aria-live="polite"
            aria-describedby={hasUploadProgressNote ? "upload-progress-note" : undefined}
            className={cn(
              PILL,
              "relative overflow-hidden bg-tertiary-container text-on-tertiary-container",
            )}
          >
            <span
              aria-hidden="true"
              data-slot="upload-progress-fill"
              style={{ width: `${pct}%` }}
              className="pointer-events-none absolute inset-y-0 left-0 bg-on-tertiary-container/15 transition-[width] duration-(--duration-page) ease-(--ease-out)"
            />
            <span className={cn("relative z-10 tabular-nums", pct === 0 && !isFinishing && "animate-pulse")}>
              {isFinishing
                ? t.portal.detail.actionFinishingBackup
                : t.portal.detail.actionBackingUpPercent(pct)}
            </span>
          </Button>
        );
      }
      return (
        <Button
          disabled
          aria-live="polite"
          className={cn(PILL, "bg-tertiary-container text-on-tertiary-container")}
        >
          {/* DECISION (task 7.3): the 2s pulse is KEPT. It is the only signal
              that a backup is still in progress — the button is disabled and
              its label is static — so removing it would leave this state with
              no cue at all. A slow looping oscillation is a vestibular trigger,
              so the single reduced-motion policy in `index.css` neutralizes
              `.animate-pulse` outright rather than shortening it; the label and
              the muted container color still convey the state. */}
          <span className="animate-pulse">
            {action.status === "preparing_quote"
              ? album.quoteProgress?.stage === "scanning"
                ? t.portal.detail.actionScanning
                : album.quoteProgress?.stage === "holding"
                  ? t.portal.detail.actionWaitingMetadata
                  : album.quoteProgress?.stage === "awaiting_review"
                    ? t.portal.detail.actionAwaitingReview
                    : album.quoteProgress?.stage === "issue_pending"
                      ? t.portal.detail.actionFinalizingQuote
                      : t.portal.detail.actionPreparingQuote
              : t.portal.detail.actionBackingUp}
          </span>
        </Button>
      );
  }
}

function formatArchivedDate(iso: string, localeTag: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat(localeTag, { dateStyle: "medium" }).format(ms);
}

// ---------------------------------------------------------------------------
// Broken-link report modal (triggers admin re-backup from separate backup)
// ---------------------------------------------------------------------------

function ReportBrokenLinkDialog({
  albumId,
  onClose,
  onReported,
}: {
  albumId: number;
  onClose: () => void;
  onReported: () => void;
}) {
  const { t } = useI18n();
  const bl = t.portal.detail.brokenLink;
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.reportBrokenLink(albumId, note.trim() || undefined);
      onReported();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        onReported();
        return;
      }
      setError(err instanceof ApiError ? err.message : bl.submitError);
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      className="sm:max-w-md"
      aria-describedby={error ? "report-broken-error" : undefined}
    >
      <DialogHeader>
        <DialogTitle>{bl.dialogTitle}</DialogTitle>
        <DialogDescription>{bl.dialogDescription}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        <Field describedById={error ? "report-broken-error" : undefined} invalid={Boolean(error)}>
          <Label htmlFor="report-broken-note">{bl.noteLabel}</Label>
          <Input
            id="report-broken-note"
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={bl.notePlaceholder}
          />
        </Field>
        <FieldError id="report-broken-error">{error}</FieldError>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? bl.submittingButton : bl.submitButton}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export function AlbumDetailView({
  album,
  paymentReturn,
  onChanged,
  mediaBreakdown: initialMediaBreakdown,
}: {
  album: Album;
  paymentReturn?: AlbumPaymentReturn;
  onChanged: () => void;
  mediaBreakdown?: AlbumMediaBreakdown | null;
}) {
  const { t, localeTag } = useI18n();
  const bl = t.portal.detail.brokenLink;
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [reportBrokenOpen, setReportBrokenOpen] = useState(false);
  const [fetchedMediaBreakdown, setFetchedMediaBreakdown] = useState<AlbumMediaBreakdown | null>(
    null,
  );
  const hasQuotedBreakdown = Boolean(album.stats && album.breakdown?.v === 4);
  const quoteAmountIdr = album.stats?.amountIdr ?? null;
  const quoteTotalBytes = album.breakdown?.totalBytes ?? null;

  useEffect(() => {
    if (initialMediaBreakdown !== undefined || !hasQuotedBreakdown) return;
    let cancelled = false;
    api
      .albumBreakdown(album.id)
      .then((res) => {
        if (!cancelled) setFetchedMediaBreakdown(res);
      })
      .catch(() => {
        // Non-fatal: quote-level breakdown still renders without ledger format details.
      });
    return () => {
      cancelled = true;
    };
  }, [album.id, hasQuotedBreakdown, quoteAmountIdr, quoteTotalBytes, initialMediaBreakdown]);

  const mediaBreakdown =
    initialMediaBreakdown !== undefined ? initialMediaBreakdown : fetchedMediaBreakdown;
  const action = albumAction(album);
  const canOpenAlbum = action.kind === "open";
  const minOrderIdr = album.minOrderIdr ?? album.breakdown?.rateCard.minOrderIdr ?? 0;
  const isBelowMinOrder =
    action.kind === "pay" &&
    action.state === "ready" &&
    Boolean(album.belowMinOrder) &&
    minOrderIdr > 0;
  const uploadProgressCaption =
    action.kind === "progress" && action.status === "backing_up" && album.uploadProgress
      ? formatUploadProgressCaption(album.uploadProgress, t)
      : null;
  const hasBrokenReport = Boolean(album.brokenLinkReportedAt);
  const archivedDateLabel =
    album.status !== "cancelled" && album.archivedAt
      ? formatArchivedDate(album.archivedAt, localeTag)
      : null;

  async function startPayment() {
    if (paying) return;
    setPaying(true);
    setPayError(null);
    try {
      const res = await api.createPayment(album.id);
      window.location.assign(res.paymentUrl);
    } catch (err) {
      setPayError(err instanceof ApiError ? err.message : t.portal.detail.paymentStartError);
      setPaying(false);
    }
  }

  const { rootRef, scrollRef, heroRef, blobsRef } = useShrinkingHero(album.id);

  return (
    <div ref={rootRef} className="relative flex h-dvh flex-col bg-background">
      {/* Only this region scrolls — the rest of the page fits one screen.
          The sticky hero shrinks 1:1 with scroll inside it so the breakdown
          gains viewport room without altering scrollHeight. */}
      <ScrollRegion
        ref={scrollRef}
        className="min-h-0 flex-1 pb-2"
        role="region"
        tabIndex={0}
        aria-label={album.title}
      >
        <div
          ref={heroRef}
          data-slot="album-hero"
          // Shared element: the "new" half of the container transform from the
          // tapped album card. The name is namespaced by album id and must be
          // unique in the document — see `view-transition.ts`. Scaling the group
          // scales the rendered bitmap, so the artwork does not re-rasterize
          // crisply until the transition ends; acceptable for a decorative
          // illustration, and the reason the title is its own pair.
          style={albumSurfaceTransition(album.id)}
          className="sticky top-0 z-10 h-[38dvh] w-full shrink-0 overflow-hidden transition-shadow duration-(--duration-fast) ease-(--ease-out) data-[stuck=true]:shadow-sm"
        >
          <AlbumIllustration id={album.id} blobsRef={blobsRef} />
        </div>

        <div className="px-6 pt-4">
          {/* Date left, total price right — latest issued quote amount. */}
          <div className="flex items-baseline justify-between gap-4">
            <p className="text-sm text-muted-foreground">
              {fullDateLabel(album.createdAt, localeTag)}
            </p>
            {album.stats && (
              <p className="font-heading text-lg font-semibold text-foreground">
                {formatIdr(album.stats.amountIdr)}
              </p>
            )}
          </div>
          {/* Shared element: the "new" half of the title morph from the album
              card. Same id-namespaced naming convention as the card side. */}
          <h1
            style={albumTitleTransition(album.id)}
            className="pt-1 font-heading text-2xl font-semibold text-foreground"
          >
            {album.title}
          </h1>
          {album.description && (
            <p className="pt-1 text-sm leading-snug whitespace-pre-line text-foreground/80">
              {album.description}
            </p>
          )}
        </div>

        <section
          className="mt-4 px-6"
          aria-label={t.portal.detail.priceBreakdown}
        >
          {(album.stats ||
            (album.quoteProgress?.stage !== "attention_needed" &&
              album.quoteProgress?.stage !== "nothing_to_bill")) && (
            <p className="pb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t.portal.detail.priceBreakdown}
            </p>
          )}
          <PriceBreakdown album={album} mediaBreakdown={mediaBreakdown} />
          {album.status !== "cancelled" && album.archivedAt ? (
            <div
              data-slot="separate-backup-completed"
              className="mt-6 flex flex-col items-center gap-1 text-center"
            >
              <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary-container px-3 py-1 text-xs font-medium text-on-secondary-container">
                <IconShieldCheck aria-hidden="true" className="size-3.5 shrink-0" />
                {t.portal.detail.separateBackupCompleted}
              </span>
              <p className="text-xs leading-relaxed text-muted-foreground/80">
                {archivedDateLabel
                  ? t.portal.detail.separateBackupCompletedAt(archivedDateLabel)
                  : t.portal.detail.separateBackupCompletedFallbackNote}
              </p>
            </div>
          ) : (
            album.status !== "cancelled" &&
            (album.stats || canOpenAlbum) && (
              <p className="mt-6 text-center text-xs leading-relaxed text-muted-foreground/75">
                {t.portal.detail.dualBackupNote}
              </p>
            )
          )}
        </section>
      </ScrollRegion>

      {/* Safe-area bottom padding clears the home indicator now that
          `viewport-fit=cover` is set; `pt-4` keeps the previous top gap. */}
      <div className="flex shrink-0 flex-col gap-3 px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {payError && (
          <p role="alert" className="px-2 text-center text-xs text-destructive">
            {payError}
          </p>
        )}
        {!payError && paymentReturn === "cancelled" && album.status === "awaiting_payment" && (
          <p role="status" className="px-2 text-center text-xs text-muted-foreground">
            {t.portal.detail.paymentCancelledNote}
          </p>
        )}
        <div className="flex flex-col items-center gap-2 px-2">
          <AlbumActionButton
            album={album}
            paymentReturn={paymentReturn}
            paying={paying}
            isBelowMinOrder={isBelowMinOrder && paymentReturn !== "success"}
            hasUploadProgressNote={Boolean(uploadProgressCaption)}
            onPayClick={() => void startPayment()}
          />
          {uploadProgressCaption && (
            <p
              id="upload-progress-note"
              role="status"
              aria-live="polite"
              className="max-w-xs text-center text-xs leading-relaxed text-muted-foreground tabular-nums"
            >
              {uploadProgressCaption}
            </p>
          )}
          {isBelowMinOrder && paymentReturn !== "success" && (
            <p
              id="below-min-order-note"
              role="status"
              className="max-w-xs text-center text-xs leading-relaxed text-muted-foreground"
            >
              {t.portal.detail.belowMinOrderNote(formatIdr(minOrderIdr))}
            </p>
          )}
          {canOpenAlbum &&
            (hasBrokenReport ? (
              <p
                role="status"
                aria-live="polite"
                className="max-w-xs text-center text-xs leading-relaxed text-muted-foreground"
              >
                {bl.reportedNotice}
              </p>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setReportBrokenOpen(true)}
                className="h-auto py-1 text-xs text-muted-foreground hover:text-foreground"
              >
                {bl.triggerButton}
              </Button>
            ))}
        </div>
        <div className="flex justify-start">
          <LanguageSwitcher />
        </div>
      </div>

      {reportBrokenOpen && (
        <ReportBrokenLinkDialog
          albumId={album.id}
          onClose={() => setReportBrokenOpen(false)}
          onReported={() => {
            setReportBrokenOpen(false);
            onChanged();
          }}
        />
      )}
    </div>
  );
}
