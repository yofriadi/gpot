import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { IconShieldCheck } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import type { Album } from "../api";
import { api, ApiError } from "../api";
import { readAlbums, writeAlbums } from "../albums-cache";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { useI18n, type Messages } from "../i18n";
import { useAlbumRevalidation } from "../use-album-revalidation";
import { albumSurfaceTransition, albumTitleTransition } from "../view-transition";
import { cn } from "@/lib/utils";

import { BottomSheet } from "@/components/ui/bottom-sheet";
import { Button } from "@/components/ui/button";
import { Fab } from "@/components/ui/fab";
import { FieldError } from "@/components/ui/field";
import {
  GroupedCardList,
  type CardSurface,
} from "@/components/ui/grouped-card-list";
import { TextField } from "@/components/ui/text-field";
import { ErrorState, LoadingState } from "@/components/ui/state-view";
import { AlbumListEmptyState } from "@/components/AlbumListEmptyState";
import { StickyMonthHeader, groupByMonth } from "@/components/ui/sticky-month-header";

/**
 * Customer album list (album-portal spec): a mobile-first M3 page — one album
 * card per submitted source link, grouped into month sections with sticky
 * headers, default-anchored at the most recent album. A large FAB opens the
 * bottom-sheet submission form. Billing status surfaces album-centrically
 * (card footer stats + status label, M3 surface color); every status —
 * including cancelled — appears in the same list.
 */

/** Album status → M3 tonal surface (color is never the sole indicator). */
const STATUS_SURFACE: Record<Album["status"], CardSurface> = {
  completed: "neutral",
  awaiting_payment: "secondary",
  preparing_quote: "tertiary",
  backing_up: "tertiary",
  cancelled: "error-muted",
};

/** `1 photo · 2 videos · Rp 28.000` — localized counts, IDR formatting. */
function formatStats(stats: NonNullable<Album["stats"]>, t: Messages): string {
  const photos = t.common.photosCount(stats.photoCount);
  const videos = t.common.videosCount(stats.videoCount);
  return `${photos} · ${videos} · Rp ${stats.amountIdr.toLocaleString("id-ID")}`;
}

/**
 * One album card: title (always the source link's title), multi-line
 * description, footer row (left stats from the latest issued quote — omitted
 * entirely while unquoted — right status label). The whole card links to the
 * album's detail route, never directly to Google Photos.
 */
function AlbumCard({
  album,
  className,
  entering = false,
}: {
  album: Album;
  className?: string;
  /**
   * One-shot entrance for a card that was just created. Never set on a refetch,
   * a revalidation or back navigation — see `justCreatedId` in `AlbumListPage`.
   */
  entering?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Link
      to="/albums/$id"
      params={{ id: String(album.id) }}
      // Marks this card as a control rather than a content link, so the base
      // layer's `a[data-slot]` selection-suppression rule applies to it (see
      // `index.css`). Not a reduced-motion hook: that block's press reset is
      // element-level (`a:active`), so it needs no attribute.
      data-slot="album-card"
      // Shared element: this card's surface is the "old" half of the container
      // transform into the detail page's full-bleed hero. The name is
      // namespaced by album id and must be unique in the document — see
      // `view-transition.ts`.
      style={albumSurfaceTransition(album.id)}
      className={cn(
        // Press feedback begins on touch-down rather than on lift, now that the
        // platform baseline has removed the browser's tap highlight. `scale` is
        // named explicitly — Tailwind v4 emits `scale-*` as the independent
        // `scale` property, so a `transform`-based list would not animate it —
        // and a scale cannot shift layout, so the group's `gap-1` and the
        // position-based radii from `grouped-card-list.tsx` are unchanged while
        // pressed.
        "flex min-h-20 w-full flex-col gap-1 p-4 shadow-sm outline-none transition-[scale,background-color] duration-(--duration-press) ease-(--ease-out) focus-visible:ring-3 focus-visible:ring-ring/30 active:scale-[0.99]",
        entering && "animate-album-enter",
        className,
      )}
    >
      {/* Shared element: the detail page renders the same string in its `h1`,
          so the title flies and scales from here into the heading. */}
      <p
        style={albumTitleTransition(album.id)}
        className="font-heading text-lg leading-tight font-medium"
      >
        {album.title}
      </p>
      {album.description && (
        <p className="text-sm leading-snug opacity-80 line-clamp-3">
          {album.description}
        </p>
      )}
      <div className="mt-auto flex items-end justify-between gap-2 pt-1">
        {/* Unquoted albums show no counts and no price. */}
        {album.stats ? (
          <p className="text-xs opacity-75">{formatStats(album.stats, t)}</p>
        ) : album.status === "preparing_quote" &&
          album.quoteProgress &&
          album.quoteProgress.stage !== "queued" &&
          album.quoteProgress.stage !== "nothing_to_bill" &&
          t.portal.listStage?.[album.quoteProgress.stage] ? (
          <p className="text-xs opacity-75">
            {t.portal.listStage[album.quoteProgress.stage]}
          </p>
        ) : null}
        <p className="ml-auto inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap tabular-nums">
          {album.status !== "cancelled" && album.archivedAt && (
            <span
              className="inline-flex items-center"
              title={t.portal.separateBackupCompletedIconLabel}
            >
              <IconShieldCheck
                className="size-3.5 shrink-0 opacity-80"
                aria-label={t.portal.separateBackupCompletedIconLabel}
              />
            </span>
          )}
          <span>
            {album.status === "backing_up" && album.uploadProgress?.status === "running"
              ? t.portal.listBackingUpPercent(album.uploadProgress.percent)
              : t.portal.statuses[album.status]}
          </span>
        </p>
      </div>
    </Link>
  );
}

export function AlbumListPage() {
  const { t, localeTag } = useI18n();
  // Initialized from the album cache so that returning here from a detail page
  // renders the cards in the same commit as the navigation. Without this the
  // list remounts as `null` → `LoadingState`, the view transition snapshots a
  // spinner, the returning hero has no card to pair with, and the restored
  // scroll offset lands against an empty page. The fetch below is therefore a
  // background revalidation, not the first load. See `albums-cache.ts`.
  const [albums, setAlbums] = useState<Album[] | null>(() => readAlbums());
  const [loadFailed, setLoadFailed] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  // Id of an album created during this page lifetime, so its card gets exactly
  // one entrance animation. Component state on purpose: it resets when the list
  // remounts, so back navigation — which renders every card from the cache —
  // never replays the entrance, and neither does a background revalidation
  // (React keeps the card mounted, so the CSS animation does not restart).
  const [justCreatedId, setJustCreatedId] = useState<number | null>(null);

  // Bumped on every local mutation so a background response that was already
  // in flight can be recognised as predating it — see `load` below.
  const epoch = useRef(0);

  // `silent` is for the background poll in `useAlbumRevalidation`. A silent
  // revalidation only ever swaps in a successfully fetched list: it never sets
  // the error state, so one failed poll cannot replace rendered content. It
  // resolves `true` when the request succeeded and `false` when it did not,
  // which is what the hook counts to back off after repeated failures.
  const load = useCallback((opts?: { silent?: boolean }): Promise<boolean> => {
    const silent = opts?.silent === true;
    if (!silent) setLoadFailed(false);
    const startedAt = epoch.current;
    return api
      .mySources()
      .then((res) => {
        // Drop a silent response older than the last local mutation: its list
        // was built server-side before that mutation, so applying it would
        // delete the album `onCreated` just prepended — and write the stale
        // list to the cache, so back/forward navigation would render it too.
        // Because `justCreatedId` is never cleared, the card would then replay
        // its entrance animation when a later poll brought it back. Non-silent
        // loads are user-initiated (mount, Retry) and keep replacing state
        // exactly as before.
        if (!(silent && startedAt !== epoch.current)) {
          setAlbums(res.sources);
          // A success is authoritative, so it also clears an error left by an
          // earlier failure rather than letting it outlive the data.
          setLoadFailed(false);
        }
        return true;
      })
      .catch(() => {
        if (!silent) setLoadFailed(true);
        return false;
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
  // commit and only on the client. Writing at each `setAlbums` call site instead
  // would (a) risk a write during render if it ever landed inside a state
  // updater, and (b) force every caller to derive the next array outside React,
  // which reintroduces stale-closure bugs — see `onCreated` below.
  useEffect(() => {
    if (albums !== null) writeAlbums(albums);
  }, [albums]);

  const onCreated = (album: Album) => {
    // Invalidate any in-flight background revalidation FIRST. Its response was
    // built before this insert, so applying it would drop the new card; the
    // epoch bump is what lets `load` recognise and discard it. Note this is the
    // reverse ordering from the one the comment below defends against — a
    // revalidation landing BEFORE this callback — and both directions occur.
    epoch.current += 1;
    // The POST returns the same album DTO — prepend it to the list (and a
    // populated list replaces the failed-load error state). The functional
    // updater is load-bearing: `SubmitSheet.submit` awaits the POST and then
    // calls this callback from the render closure it was created in, so a
    // background revalidation can land in between. Reading `albums` out of that
    // closure would prepend onto a stale list and drop whatever the
    // revalidation had just brought in. The cache is updated by the effect
    // above, after commit.
    setAlbums((prev) => [album, ...(prev ?? [])]);
    setLoadFailed(false);
    setJustCreatedId(album.id);
  };

  return (
    <div className="min-h-dvh bg-background">
      <main className="mx-auto w-full max-w-md px-4 pb-28">
        {/* One-handed reachability: title in the top area, first album card
            begins ≈ 25% of the viewport height. `dvh`, not `vh`: this page has
            bottom-fixed UI (the FAB and language toggle), and `vh` is the
            largest viewport, so it overflows by the height of the collapsed
            browser chrome. */}
        <h1 className="pt-[max(2rem,10dvh)] pb-2 font-heading text-4xl font-semibold tracking-tight text-foreground">
          {t.portal.pageTitle}
        </h1>

        {albums === null && !loadFailed && <LoadingState message={t.portal.loadingAlbums} />}
        {loadFailed && albums === null && (
          <ErrorState message={t.portal.loadAlbumsError} onRetry={() => void load()} />
        )}
        {albums !== null && albums.length === 0 && <AlbumListEmptyState />}
        {albums !== null &&
          albums.length > 0 &&
          groupByMonth(albums, (a) => a.createdAt, localeTag).map((group) => (
            <section key={group.key} className="pt-2 pb-4">
              <StickyMonthHeader label={group.label} />
              <GroupedCardList
                items={group.items}
                keyOf={(a) => a.id}
                surfaceOf={(a) => STATUS_SURFACE[a.status]}
                renderItem={(album, slot) => (
                  <AlbumCard
                    album={album}
                    entering={album.id === justCreatedId}
                    className={cn(slot.radiusClass, slot.surfaceClass)}
                  />
                )}
              />
            </section>
          ))}
      </main>

      <div
        data-slot="language-switcher"
        className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-4 z-40 [view-transition-name:none] transition-opacity duration-(--duration-press) ease-(--ease-out)"
      >
        <LanguageSwitcher className="bg-background/85 shadow-sm backdrop-blur-md" />
      </div>

      <Fab label={t.portal.submit.fabLabel} onClick={() => setSheetOpen(true)} />

      <SubmitSheet open={sheetOpen} onOpenChange={setSheetOpen} onCreated={onCreated} />
    </div>
  );
}

/**
 * M3 modal bottom sheet submission form: Google Drive folder link, album
 * title, description. The owner is the session customer (server-derived);
 * inline validation errors keep the sheet open.
 */
export function SubmitSheet({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (album: Album) => void;
}) {
  const { t } = useI18n();
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.submitSource({
        url: url.trim(),
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
      });
      setUrl("");
      setTitle("");
      setDescription("");
      onCreated(created);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.portal.submit.submitError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <BottomSheet
      open={open}
      onOpenChange={(nextOpen) => {
        // Dismissing clears any stale submit error before a reopen.
        if (!nextOpen) setError(null);
        onOpenChange(nextOpen);
      }}
      aria-label={t.portal.submit.heading}
    >
      {/* `data-base-ui-swipe-ignore` + stopped `touchend` are both required for
          long-press paste/selection inside the sheet's text fields:
          - swiping: without the attribute, Base UI's capture-phase touchmove
            listener calls preventDefault on the sheet's drag path, which makes
            the browser dismiss the native selection/paste menu right after it
            opens. The attribute makes Drawer.Viewport skip tracking touches
            that start in the form (the drag handle remains the swipe target).
          - virtual keyboard: Drawer.VirtualKeyboardProvider intercepts
            touchend, blurs and re-focuses the input, and prevents the native
            tap default. On an already-focused field that closes the system
            paste popup (and on Android's resizes-content viewport it takes
            that path on every tap). Letting the native touchend through keeps
            the popup alive; focus and click still run natively. */}
      <form
        onSubmit={submit}
        noValidate
        data-base-ui-swipe-ignore
        onTouchEnd={(e) => e.stopPropagation()}
        className="space-y-4 px-6 pb-2"
      >
        <h2 className="font-heading text-xl font-semibold text-foreground">
          {t.portal.submit.heading}
        </h2>
        <p className="text-sm text-muted-foreground">{t.portal.submit.description}</p>
        <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          {t.portal.submit.fileNotice}
        </p>
        <TextField
          label={t.portal.submit.driveLinkLabel}
          id="submit-url"
          type="url"
          required
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          isInvalid={Boolean(error)}
          describedById={error ? "submit-sheet-error" : undefined}
        />
        <TextField
          label={t.portal.submit.albumTitleLabel}
          id="submit-title"
          type="text"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          isInvalid={Boolean(error)}
          describedById={error ? "submit-sheet-error" : undefined}
        />
        <TextField
          label={t.portal.submit.descriptionLabel}
          id="submit-description"
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          isInvalid={Boolean(error)}
          describedById={error ? "submit-sheet-error" : undefined}
        />
        <FieldError id="submit-sheet-error">{error}</FieldError>
        <div className="flex justify-center gap-2">
          <Button
            type="button"
            variant="ghost"
            className="h-10 px-5 text-sm"
            onClick={() => {
              // Match the sheet's own onOpenChange: dismissing clears a stale
              // submit error so a reopen starts clean.
              setError(null);
              onOpenChange(false);
            }}
          >
            {t.common.cancel}
          </Button>
          <Button type="submit" disabled={busy} className="h-10 px-6 text-sm">
            {busy ? t.portal.submit.adding : t.portal.submit.add}
          </Button>
        </div>
      </form>
    </BottomSheet>
  );
}
