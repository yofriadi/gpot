import { useCallback, useEffect, useRef, useState } from "react";
import type { Album } from "./api";

/** Interval while a submission is freshly in flight. */
export const FAST_POLL_MS = 10_000;

/** Interval while an active upload heartbeat is streaming progress. */
export const ACTIVE_UPLOAD_POLL_MS = 15_000;

/** Interval after the fast window, while something is still in flight. */
export const SLOW_POLL_MS = 60_000;

/** How long the fast interval lasts, measured from the in-flight episode's start. */
export const FAST_WINDOW_MS = 3 * 60_000;

/** Consecutive silent failures after which polling gives up. */
export const MAX_SILENT_FAILURES = 5;

/** Ceiling for the failure backoff, so a dead session is not polled tightly. */
export const FAILURE_CEILING_MS = 5 * 60_000;

/**
 * Delay before the next poll, or `null` to stop polling.
 *
 * Exported and framework-free on purpose: this is the bounding policy the
 * album-portal spec makes normative, and it is the part worth unit-testing. The
 * suite has no DOM and no React renderer — `cloudflareTest` rejects a custom
 * `environment`, and no `@testing-library`/`jsdom`/`happy-dom` dependency exists
 * — so the hook's *wiring* (listeners, timers, cleanup) is verified manually
 * instead. See tasks 6.4 and 6.5.
 *
 * `elapsedMs` is measured from the start of the current in-flight episode, NOT
 * from the last visibility transition. Anchoring it to visibility would restart
 * the fast window on every tab switch, and a customer who alt-tabs more often
 * than every three minutes would poll at `FAST_POLL_MS` for the whole session —
 * which is exactly the unbounded case the episode bound exists to prevent.
 *
 * `consecutiveFailures` doubles the interval up to `FAILURE_CEILING_MS` and
 * stops at `MAX_SILENT_FAILURES`. Silent revalidation swallows its own errors by
 * design, so without this an expired session or a Worker outage would be polled
 * forever with nothing on screen to show for it.
 */
export function nextPollInterval(
  elapsedMs: number,
  consecutiveFailures: number,
  activeUpload = false,
): number | null {
  if (consecutiveFailures >= MAX_SILENT_FAILURES) return null;
  const steady = activeUpload ? ACTIVE_UPLOAD_POLL_MS : SLOW_POLL_MS;
  const base = elapsedMs < FAST_WINDOW_MS ? FAST_POLL_MS : steady;
  return Math.min(base * 2 ** consecutiveFailures, FAILURE_CEILING_MS);
}

/**
 * Revalidates the album feed in the background while a quotation can still land,
 * so the price a submission kick produced becomes visible without the customer
 * reloading.
 *
 * Why this exists: both album pages fetched only on mount. The submission kick
 * quotes a folder within seconds of `POST /api/me/sources`, so without this the
 * customer keeps staring at the stale `preparing_quote` the POST returned while
 * the quote sits in the database unread.
 *
 * Why it is bounded: `preparing_quote` is what a customer sees while waiting on
 * inspection/quoting — and an unshared Drive folder that fails inspection never
 * leaves it without an admin Retry — while `backing_up` covers paid albums
 * waiting for a share link. Polling on those conditions alone would run for as
 * long as the page stayed open. The timer stops entirely once no album is
 * `preparing_quote` or `backing_up`, pauses while the page is hidden, backs off
 * after three minutes, and gives up after repeated failures.
 *
 * `revalidate` resolves `true` when the request succeeded and `false` when it
 * did not. It must also be SILENT: it may not set the error state, reset a
 * confirmed not-found to the loading state, or replace rendered content because
 * one poll failed. Both pages pass `load({ silent: true })`, which only ever
 * swaps in a successfully fetched list and discards a response that predates a
 * local mutation. A silent revalidation keeps cards mounted, so entrance
 * animations do not replay.
 *
 * Effects only run on the client, so the `document`/`window` access here needs
 * no SSR guard — unlike the `albums-cache` writes it accompanies. `visible`
 * starts `true` on both server and client so hydration cannot mismatch; the
 * effect below corrects it immediately when the page is in fact hidden.
 */
/** Whether any album is still awaiting quotation or share delivery. */
export function hasInFlightAlbums(albums: Album[] | null): boolean {
  return (
    albums?.some(
      (album) => album.status === "preparing_quote" || album.status === "backing_up",
    ) ?? false
  );
}

/** Whether any backing-up album currently has a fresh live upload heartbeat. */
export function hasActiveUpload(albums: Album[] | null): boolean {
  return (
    albums?.some(
      (album) =>
        album.status === "backing_up" &&
        album.uploadProgress?.status === "running" &&
        !album.uploadProgress.stale,
    ) ?? false
  );
}

export function useAlbumRevalidation(
  albums: Album[] | null,
  revalidate: () => Promise<boolean>,
  extraInFlight = false,
): void {
  const inFlight = hasInFlightAlbums(albums) || extraInFlight;
  const activeUpload = hasActiveUpload(albums);
  const [visible, setVisible] = useState(true);
  const revalidateRef = useRef(revalidate);
  const activeUploadRef = useRef(activeUpload);
  const visibleRef = useRef(true);
  const episodeStartRef = useRef(0);
  const failuresRef = useRef(0);

  useEffect(() => {
    revalidateRef.current = revalidate;
  }, [revalidate]);

  useEffect(() => {
    activeUploadRef.current = activeUpload;
  }, [activeUpload]);

  // The one place a revalidation is issued outside the poll chain. It never
  // rejects, so callers cannot leak an unhandled rejection.
  const revalidateOnce = useCallback(
    () =>
      revalidateRef.current()
        .then((ok) => {
          failuresRef.current = ok ? 0 : failuresRef.current + 1;
        })
        .catch(() => {
          failuresRef.current += 1;
        }),
    [],
  );

  // Pause while hidden; revalidate once on return. `visibilitychange` covers tab
  // switches and mobile app-switching, `focus`/`blur` covers window switches on
  // desktop, where the document stays "visible" while another window is in front.
  useEffect(() => {
    // Dedupe on an actual TRANSITION. Returning to a tab fires both
    // `visibilitychange` and window `focus`, and revalidating from each would
    // issue two identical requests — and two unordered responses, which is what
    // makes the stale-response guard in the pages necessary. The transition is
    // tracked in a ref rather than inside a state updater, which
    // `AlbumListPage` documents as needing to stay side-effect free.
    const sync = (next: boolean) => {
      if (visibleRef.current === next) return;
      visibleRef.current = next;
      setVisible(next);
      if (next) void revalidateOnce();
    };
    const onVisibility = () => sync(document.visibilityState === "visible");
    const onFocus = () => sync(true);
    const onBlur = () => sync(false);

    // No-op when already visible, so mounting does not duplicate the page's own
    // initial load.
    sync(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, [revalidateOnce]);

  // The bounded poll. A `setTimeout` chain rather than `setInterval` so the chain
  // cannot overlap ITSELF when a response is slow. (It does not serialize the
  // mount load, the visibility refetch or the submission POST against the chain —
  // those are unordered, which is why the pages guard stale responses.)
  useEffect(() => {
    if (!inFlight) {
      // End the episode, so a different album becoming in-flight later gets a
      // full fast window of its own.
      episodeStartRef.current = 0;
      return;
    }
    if (episodeStartRef.current === 0) episodeStartRef.current = Date.now();
    if (!visible) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = () => {
      if (cancelled) return;
      const delay = nextPollInterval(
        Date.now() - episodeStartRef.current,
        failuresRef.current,
        activeUploadRef.current,
      );
      // `null` means the failure ceiling was reached: stop, and leave recovery
      // to navigation or the next visibility transition.
      if (delay === null) return;
      timer = setTimeout(() => {
        if (cancelled) return;
        void revalidateOnce().finally(() => {
          if (!cancelled) tick();
        });
      }, delay);
    };
    tick();

    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [inFlight, visible, revalidateOnce]);
}
