import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

/**
 * Direction for the album list ↔ detail view transition.
 *
 * `getLocationChangeInfo` exposes no `isBack`, so direction is derived from the
 * two pathnames: the album list (`/dashboard`) to a detail route is `forward`,
 * the reverse is `back`. Anything else returns `false`, which makes the router
 * skip the transition entirely rather than animate it without a type — so on a
 * browser that asks for types, unrelated navigations and a cold first navigation
 * get no animation at all. That is what the album-portal spec asks for: a cold
 * load, a hard reload or a deep link to `/albums/$id` renders the detail page
 * directly.
 *
 * SCOPE OF THAT FILTER, which is narrower than it looks: this function is only
 * consulted when `CSS.supports('selector(:active-view-transition-type(a))')` —
 * `router.js:496` gates on it and otherwise passes the update callback straight
 * through. On Chrome/Edge 111–124 and Safari/iOS 18.0–18.1 the transition
 * therefore still runs on EVERY navigation, untyped and unfiltered: login →
 * dashboard, session-expiry redirects and `/admin` search-param changes all get
 * the default root cross-fade. Gating `defaultViewTransition` on the same
 * `CSS.supports` check would restore the filter there, but would also drop the
 * container transform and the shared-element morph on exactly those browsers — a
 * worse trade than an extra cross-fade on navigations that were previously
 * unanimated. Left as is; recorded in design D2.
 *
 * `fromLocation` is optional in the change info and is undefined on a cold first
 * navigation (the router passes `this.stores.resolvedLocation.get()`), so it is
 * guarded before its pathname is read.
 *
 * The parameter type is written structurally rather than imported: only the two
 * pathnames are read, and the router's own `LocationChangeInfo` is assignable to
 * this shape.
 */
function viewTransitionTypes({
  fromLocation,
  toLocation,
}: {
  fromLocation?: { pathname: string };
  toLocation: { pathname: string };
}): string[] | false {
  const from = fromLocation?.pathname;
  if (!from) return false;
  const to = toLocation.pathname;
  const fromIsList = from === "/dashboard";
  const fromIsDetail = from.startsWith("/albums/");
  const toIsList = to === "/dashboard";
  const toIsDetail = to.startsWith("/albums/");
  if (fromIsList && toIsDetail) return ["forward"];
  if (fromIsDetail && toIsList) return ["back"];
  return false;
}

export function getRouter() {
  return createRouter({
    routeTree,
    defaultPreload: "intent",
    // Router-level rather than per-`Link`: POP navigations — the browser back
    // button, the iOS edge swipe, the Android back gesture — flow through the
    // same `runClientTransaction` → `router.startViewTransition` path and fall
    // back to this default, so per-link opts would leave back unanimated.
    //
    // Exactly ONE coordinator may drive the page. React 19.2.8 exports no
    // `ViewTransition` and never calls the API, so the router owns it. If React
    // is ever bumped to 19.3+, `defaultViewTransition` must be removed at the
    // same time — a new `startViewTransition()` cancels the active one.
    defaultViewTransition: { types: viewTransitionTypes },
    // Off by default, and required here. Without it the always-registered
    // `onRendered` handler still scrolls to top (`_scroll.next` defaults to
    // `true`), so back navigation lands on a list pinned at the top: the
    // returning hero would have no card at its old position to pair with. With
    // it, PUSH scrolls to top and POP restores the cached offset — both inside
    // the transition's update callback, so the new state is snapshotted after
    // the offset has been applied.
    //
    // Left as a bare `true` rather than a predicate scoped to the album portal.
    // Scoping was tried and is worse: `scroll-restoration.js:123` early-returns
    // from the WHOLE `onRendered` handler when the predicate is false, so it
    // skips not just the restore but the scroll-to-top block and the hash
    // `scrollIntoView` too — every `/admin` filter change would stop resetting
    // the window offset. That is an unconditional regression, and it was being
    // traded for a conditional one.
    //
    // Two residuals are accepted here and recorded in design D2:
    //  - `history.scrollRestoration = "manual"` is document-wide and permanent
    //    once this is on, so a hard reload of `/admin` depends on the router's
    //    sessionStorage cache rather than the browser's native restore. Admin
    //    content is client-fetched, so at restore time the table does not exist
    //    yet and the offset clamps to 0 with no retry — native restoration would
    //    have failed the same way.
    //  - Revisiting a previously-seen `/admin?status=…` restores that filter's
    //    prior offset, keyed by a positional `nth-child` path
    //    (`getScrollRestorationSelector`), so a list that reshaped in between can
    //    match a different element. Bounded, and arguably desirable — it returns
    //    an admin to where they were.
    scrollRestoration: true,
    // `me` and `lang` are injected per-request by the global request middleware
    // on the server (additionalContext); on the client they stay undefined and
    // route guards / I18nProvider fall back to client detection.
    context: { me: undefined, lang: undefined },
  });
}
