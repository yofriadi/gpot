import { ILLUSTRATION_BACKGROUNDS, ILLUSTRATION_SHAPES, seededRandom } from "../lib/illustration";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { Album } from "../api";
import { api } from "../api";
import { readAlbums, writeAlbums } from "../albums-cache";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { useI18n } from "../i18n";
import { useAlbumRevalidation } from "../use-album-revalidation";
import { albumSurfaceTransition, albumTitleTransition } from "../view-transition";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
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
export function AlbumDetailPage({ id }: { id: string }) {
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

  // The submission kick can quote a folder seconds after the POST; without
  // this the new price waits for a reload. See `use-album-revalidation.ts`.
  useAlbumRevalidation(albums, silentReload);

  // The single place the cache is written: an effect, so it runs only after
  // commit and only on the client. Never inside a state updater, which can run
  // during render.
  useEffect(() => {
    if (albums !== null) writeAlbums(albums);
  }, [albums]);

  // Strict decimal ids only — Number("1e3")/Number(" 12 ") would otherwise
  // pass; any non-conforming id is rejected without waiting for data.
  const numericId = /^\d+$/.test(id) ? Number(id) : NaN;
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

  return <AlbumDetailView album={album} />;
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
      // Shared element: the "new" half of the container transform from the
      // tapped album card. The name is namespaced by album id and must be
      // unique in the document — see `view-transition.ts`. Scaling the group
      // scales the rendered bitmap, so the artwork does not re-rasterize
      // crisply until the transition ends; acceptable for a decorative
      // illustration, and the reason the title is its own pair.
      style={albumSurfaceTransition(id)}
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

const PHOTO_TIERS_3 = ["≤12MP", "12–50MP", ">50MP"] as const;
const PHOTO_TIERS_4 = ["≤4MP", "4–14MP", "14–36MP", ">36MP"] as const;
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
  const { t } = useI18n();

  if (!album.stats) {
    return (
      <p className="text-sm text-muted-foreground">{t.portal.detail.notQuotedYet}</p>
    );
  }

  const detail = album.breakdown;

  if (detail?.v === 2) {
    const card = detail.rateCard;
    const is4 = detail.photos.length === 4;
    const tiers = is4 ? PHOTO_TIERS_4 : PHOTO_TIERS_3;
    const photoUnit = is4
      ? [card.photoBucket1Idr, card.photoBucket2Idr, card.photoBucket3Idr, card.photoBucket4Idr ?? 0]
      : [card.photoBucket1Idr, card.photoBucket2Idr, card.photoBucket3Idr];
    return (
      <div className="divide-y divide-border/40">
        {detail.photos.map((count, i) =>
          count > 0 ? (
            <BreakdownRow
              key={`photo-${i}`}
              label={`${t.common.photosCount(count)} ${tiers[i]}`}
              charge={count * photoUnit[i]}
            />
          ) : null,
        )}
        {detail.videos.map((count, i) =>
          count > 0 ? (
            <BreakdownRow
              key={`video-${i}`}
              label={`${t.common.videosCount(count)} ${VIDEO_TIERS[i]} (${detail.videoMinutes[i]} ${t.common.minuteShort})`}
              charge={detail.videoChargedIdr[i]}
            />
          ) : null,
        )}
        {detail.bytesBrackets && detail.bytesBrackets.some((b) => b > 0) && (
          <BreakdownRow
            label={t.portal.detail.bytesPerBracket(
              detail.bytesBrackets.map(formatBytesGb).join(" / "),
            )}
          />
        )}
      </div>
    );
  }

  if (detail) {
    // v1: quantities were frozen, per-item charges were not.
    return (
      <div className="space-y-1 text-sm">
        <p>{t.portal.detail.legacyPhotosLine(detail.photos[0], detail.photos[1], detail.photos[2])}</p>
        <p>
          {t.portal.detail.legacyVideosLine(
            detail.videos[0],
            detail.videoMinutes[0],
            detail.videos[1],
            detail.videoMinutes[1],
            detail.videos[2],
            detail.videoMinutes[2],
          )}
        </p>
        <p className="pt-2 text-xs text-muted-foreground">
          {t.portal.detail.perItemNotRecorded}
        </p>
      </div>
    );
  }

  // Legacy pre-freeze quote: only the quote totals are known.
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
  | { kind: "pay" }
  | { kind: "cancelled" }
  | { kind: "progress"; status: "preparing_quote" | "backing_up" };

/**
 * The action button encodes the album status (no separate status text).
 * Keys off share presence, billing settlement, and cancellation:
 *  - cancelled → disabled (cancelled albums expose no share URLs)
 *  - payment due → "Pay" — regardless of share delivery
 *  - share delivered (completed, or delivered-but-not-quoted) → open Google
 *    Photos at the primary (latest) share URL
 *  - preparing_quote → non-link "Checking & preparing quote…" progress state
 *  - otherwise → non-link "Backing up…" progress state
 */
function albumAction(album: Album): AlbumAction {
  if (album.status === "cancelled") return { kind: "cancelled" };
  if (album.status === "awaiting_payment") return { kind: "pay" };
  if (album.shareLinks.length > 0) return { kind: "open", url: album.shareLinks[0].url };
  return {
    kind: "progress",
    status: album.status === "preparing_quote" ? "preparing_quote" : "backing_up",
  };
}

const PILL =
  "inline-flex h-14 items-center justify-center rounded-full px-8 font-heading text-base font-medium";

function AlbumActionButton({ album }: { album: Album }) {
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
      // Open Question #1, resolved for v1 (task 5.6): the Pay button renders
      // the owed state but performs no action — there is no customer payment
      // flow (payments are admin-recorded; the customer settles with the
      // admin directly). A destination (contact link, instructions sheet, …)
      // is backlog.
      return (
        <Button className={cn(PILL, "bg-primary text-primary-foreground shadow-lg")}>
          {t.portal.detail.actionPay}
        </Button>
      );
    case "cancelled":
      return (
        <Button disabled className={cn(PILL, "bg-muted text-muted-foreground")}>
          {t.portal.detail.actionCancelled}
        </Button>
      );
    case "progress":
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
              ? t.portal.detail.actionPreparingQuote
              : t.portal.detail.actionBackingUp}
          </span>
        </Button>
      );
  }
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

function AlbumDetailView({ album }: { album: Album }) {
  const { t, localeTag } = useI18n();
  return (
    <div className="relative flex h-dvh flex-col bg-background">
      <AlbumIllustration id={album.id} />

      <div className="max-h-[40dvh] shrink-0 overflow-y-auto px-6 pt-4">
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

      {/* Only this region scrolls — the rest of the page fits one screen. */}
      <ScrollRegion
        className="mt-4 min-h-0 flex-1 px-6 pb-1"
        role="region"
        tabIndex={0}
        aria-label={t.portal.detail.priceBreakdown}
      >
        <p className="pb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {t.portal.detail.priceBreakdown}
        </p>
        <PriceBreakdown album={album} />
      </ScrollRegion>

      {/* Safe-area bottom padding clears the home indicator now that
          `viewport-fit=cover` is set; `pt-4` keeps the previous top gap. */}
      <div className="flex shrink-0 flex-col gap-3 px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="flex justify-center px-2">
          <AlbumActionButton album={album} />
        </div>
        <div className="flex justify-start">
          <LanguageSwitcher />
        </div>
      </div>
    </div>
  );
}
