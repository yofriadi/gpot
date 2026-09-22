import type { Album } from "./api";

/**
 * Client-side album cache — navigation continuity, NOT a source of truth.
 *
 * Why it exists: a view transition snapshots the DOM *after* the navigation
 * commits, so if the album list or the detail route renders its `LoadingState`
 * in that commit, a spinner is what animates. On back navigation a spinner also
 * means there is no card left for the returning hero to pair with, and the
 * restored scroll offset lands against an empty page. Both pages therefore
 * initialize their state from here and keep their fetch as a background
 * revalidation.
 *
 * The rules that keep it honest:
 *
 *  - **Read synchronously, during state initialization only.** Both pages call
 *    `readAlbums()` from a lazy `useState` initializer.
 *  - **Every write is client-only.** Writes happen only from effects, event
 *    handlers, or route guards explicitly gated on `!import.meta.env.SSR`.
 *    Never during render. `beforeLoad` runs on the server too, and on a
 *    Cloudflare Workers isolate a module singleton is shared across requests —
 *    an unguarded write would let one customer's server render clear (or
 *    populate) another customer's client cache. It also means the server render
 *    and a fresh client render both observe `null`, so they cannot mismatch on
 *    hydration.
 *  - **It holds only what `GET /api/me/sources` already returned** for the
 *    session customer. It adds no ownership or existence information and
 *    changes no API surface, album DTO, or ownership rule: an id that is absent
 *    after revalidation still renders the not-found view, exactly as before.
 *  - **Cleared at session boundaries** so a second customer signing in within
 *    one SPA lifetime never sees the previous customer's cached titles, prices
 *    or statuses.
 *
 * A cold load — a hard reload or a deep link — starts with an empty cache and
 * keeps the existing loading and error states.
 */
let albums: Album[] | null = null;

/** The last successfully loaded album list, or `null` when nothing is cached. */
export function readAlbums(): Album[] | null {
  return albums;
}

/**
 * Replace the cache with a freshly loaded list. Call from an effect or an event
 * handler only — never during render (see the module header).
 */
export function writeAlbums(next: Album[]): void {
  albums = next;
}

/**
 * One album by id, or `undefined` when the cache is empty or has no match —
 * never evidence about existence or ownership. Currently unused: both pages read
 * their own React state so that rendering cannot depend on module state a later
 * write moves underneath it. Kept because the change's task list specifies it as
 * part of this module's API.
 */
export function findAlbum(id: number): Album | undefined {
  return albums?.find((album) => album.id === id);
}

/** Drop the cache: redirect to login, and successful sign-in. */
export function clearAlbums(): void {
  albums = null;
}
