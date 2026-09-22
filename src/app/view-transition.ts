import type { CSSProperties } from "react";

/**
 * Shared-element naming for the album list ↔ detail view transition.
 *
 * Both sides of a pair have to agree on the name exactly, or the browser
 * silently falls back to a plain cross-fade instead of the morph — so the
 * convention lives here rather than being retyped in `AlbumListPage` and
 * `AlbumDetailPage`.
 *
 * Names must be unique in the document. They are namespaced by album id: the
 * list mounts exactly one card per id and the detail route mounts exactly one
 * hero and one title, so no collision is possible. Mounting a second list of
 * album cards (search, an admin preview) would break that invariant.
 *
 * These are inline styles, not utilities: Tailwind only generates classes from
 * literals it can scan at build time, so an arbitrary-property utility cannot
 * express a per-id name. Both properties are typed in csstype.
 */

/**
 * Groups all four shared elements so one CSS rule in `index.css` can style
 * them. A `::view-transition-old(album-*)` prefix selector would NOT work:
 * `<pt-name-selector>` accepts only `*` or a full `<custom-ident>`, so a prefix
 * wildcard fails to parse and the rule is silently dropped.
 *
 * `view-transition-class` is not understood by Chrome/Edge 111–124 or
 * Safari/iOS 18.0–18.1, both of which do support the API itself. There the
 * class selectors are ignored and the browser defaults apply — a cosmetic
 * degradation, not a broken transition.
 */
export const ALBUM_SHARED_CLASS = "album-shared";

/** The card surface ↔ detail hero pair: the container transform. */
export function albumSurfaceTransition(id: number): CSSProperties {
  return {
    viewTransitionName: `album-surface-${id}`,
    viewTransitionClass: ALBUM_SHARED_CLASS,
  };
}

/** The card title ↔ detail heading pair: the shared-element text morph. */
export function albumTitleTransition(id: number): CSSProperties {
  return {
    viewTransitionName: `album-title-${id}`,
    viewTransitionClass: ALBUM_SHARED_CLASS,
  };
}
