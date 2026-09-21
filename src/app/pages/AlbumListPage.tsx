import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import type { Album } from "../api";
import { api, ApiError } from "../api";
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
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state-view";
import { StickyMonthHeader, groupByMonth } from "@/components/ui/sticky-month-header";

/**
 * Customer album list (album-portal spec): a mobile-first M3 page — one album
 * card per submitted source link, grouped into month sections with sticky
 * headers, default-anchored at the most recent album. A large FAB opens the
 * bottom-sheet submission form. Billing status surfaces album-centrically
 * (card footer stats + status label, M3 surface color); every status —
 * including cancelled — appears in the same list.
 */

/** Card footer status labels (frozen label map, design D7). */
const STATUS_LABELS: Record<Album["status"], string> = {
  backing_up: "Backing up",
  awaiting_payment: "Awaiting payment",
  completed: "Backed up",
  cancelled: "Cancelled",
};

/** Album status → M3 tonal surface (color is never the sole indicator). */
const STATUS_SURFACE: Record<Album["status"], CardSurface> = {
  completed: "neutral",
  awaiting_payment: "tertiary",
  backing_up: "secondary",
  cancelled: "error-muted",
};

/** `1 photo · 2 videos · Rp 28.000` — singular/plural, IDR formatting. */
function formatStats(stats: NonNullable<Album["stats"]>): string {
  const photos = `${stats.photoCount} ${stats.photoCount === 1 ? "photo" : "photos"}`;
  const videos = `${stats.videoCount} ${stats.videoCount === 1 ? "video" : "videos"}`;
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
}: {
  album: Album;
  className?: string;
}) {
  return (
    <Link
      to="/albums/$id"
      params={{ id: String(album.id) }}
      className={cn(
        "flex min-h-20 w-full flex-col gap-1 p-4 shadow-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/30",
        className,
      )}
    >
      <p className="font-heading text-lg leading-tight font-medium">{album.title}</p>
      {album.description && (
        <p className="text-sm leading-snug opacity-80 line-clamp-3">
          {album.description}
        </p>
      )}
      <div className="mt-auto flex items-end justify-between gap-2 pt-1">
        {/* Unquoted albums show no counts and no price. */}
        {album.stats && <p className="text-xs opacity-75">{formatStats(album.stats)}</p>}
        <p className="ml-auto text-xs font-medium whitespace-nowrap">{STATUS_LABELS[album.status]}</p>
      </div>
    </Link>
  );
}

export function AlbumListPage() {
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const load = useCallback(() => {
    setError(null);
    return api
      .mySources()
      .then((res) => setAlbums(res.sources))
      .catch(() => setError("Could not load your albums"));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onCreated = (album: Album) => {
    // The POST returns the same album DTO — prepend it to the list (and a
    // populated list replaces the failed-load error state).
    setAlbums((prev) => [album, ...(prev ?? [])]);
    setError(null);
  };

  return (
    <div className="min-h-screen bg-background">
      <main className="mx-auto w-full max-w-md px-4 pb-28">
        {/* One-handed reachability: title in the top area, first album card
            begins ≈ 25% of the viewport height. */}
        <h1 className="pt-[15vh] pb-2 font-heading text-4xl font-semibold tracking-tight text-foreground">
          Your Shared Album
        </h1>

        {albums === null && !error && <LoadingState message="Loading your albums…" />}
        {error && albums === null && <ErrorState message={error} onRetry={() => void load()} />}
        {albums !== null && albums.length === 0 && (
          <EmptyState message="No albums yet. Tap + to back up your first folder." />
        )}
        {albums !== null &&
          albums.length > 0 &&
          groupByMonth(albums, (a) => a.createdAt).map((group) => (
            <section key={group.key} className="pt-2 pb-4">
              <StickyMonthHeader label={group.label} />
              <GroupedCardList
                items={group.items}
                keyOf={(a) => a.id}
                surfaceOf={(a) => STATUS_SURFACE[a.status]}
                renderItem={(album, slot) => (
                  <AlbumCard album={album} className={cn(slot.radiusClass, slot.surfaceClass)} />
                )}
              />
            </section>
          ))}
      </main>

      <Fab label="Back up a folder" onClick={() => setSheetOpen(true)} />

      <SubmitSheet open={sheetOpen} onOpenChange={setSheetOpen} onCreated={onCreated} />
    </div>
  );
}

/**
 * M3 modal bottom sheet submission form: Google Drive folder link, album
 * title, description. The owner is the session customer (server-derived);
 * inline validation errors keep the sheet open.
 */
function SubmitSheet({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (album: Album) => void;
}) {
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
      setError(err instanceof ApiError ? err.message : "Could not submit your folder link");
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
      aria-label="Back up a folder"
    >
      <form onSubmit={submit} noValidate className="space-y-4 px-6 pb-2">
        <h2 className="font-heading text-xl font-semibold text-foreground">Back up a folder</h2>
        <p className="text-sm text-muted-foreground">
          Share a Google Drive folder link and we will upload its photos and videos — it does not
          use your own Google storage quota.
        </p>
        <TextField
          label="Google Drive folder link"
          id="submit-url"
          type="url"
          required
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          isInvalid={Boolean(error)}
          describedById={error ? "submit-sheet-error" : undefined}
        />
        <TextField
          label="Album title"
          id="submit-title"
          type="text"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          isInvalid={Boolean(error)}
          describedById={error ? "submit-sheet-error" : undefined}
        />
        <TextField
          label="Description"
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
            Cancel
          </Button>
          <Button type="submit" disabled={busy} className="h-10 px-6 text-sm">
            {busy ? "Adding…" : "Add"}
          </Button>
        </div>
      </form>
    </BottomSheet>
  );
}
