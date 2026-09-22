import "../index.css";
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { TanStackRouterDevtools } from "@tanstack/react-router-devtools";
import type { RouterMe } from "../server-auth";

/**
 * Router context. `me` is resolved per-request on the server by the global
 * request middleware (src/app/start.ts) and injected via the router's
 * additionalContext; on the client it is undefined (guards fall back to the
 * same-origin API check).
 */
export interface RouterContext {
  me: RouterMe | null | undefined;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      // `viewport-fit=cover` is what makes every `env(safe-area-inset-*)` in the
      // app resolve to a non-zero value on a notched phone — without it the
      // sheet's bottom padding and the FAB offset are inert.
      // `interactive-widget=resizes-content` makes the Android software keyboard
      // resize the layout viewport, so `dvh` and the pinned action row react as
      // they already do on iOS.
      // Zoom is deliberately NOT disabled (`user-scalable=no` /
      // `maximum-scale=1` are an accessibility failure). The input-zoom cause is
      // fixed by capability instead — inputs stay at 16px on coarse pointers
      // (see `input.tsx` / `native-select.tsx`).
      {
        name: "viewport",
        content:
          "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content",
      },
      // Form controls and scrollbars follow the active scheme.
      { name: "color-scheme", content: "light dark" },
      // Exactly ONE theme-color element: the router's head pipeline dedupes
      // managed metas by `name` (`headContentUtils.js` `buildTagsFromMatches`),
      // so a light/dark pair is silently reduced to one. `light-dark()` inside a
      // single value lets the browser chrome follow the active scheme instead.
      // The hexes are `--background` in each palette (index.css: light
      // oklch(0.983 0.011 63.4), dark oklch(0.189 0.017 84.3)) — the top-of-page
      // surface, not the brand color.
      { name: "theme-color", content: "light-dark(#fff8f2, #17130b)" },
      { title: "Photo Backup Portal" },
    ],
  }),
  component: RootComponent,
  notFoundComponent: () => (
    // `viewport-fit=cover` is document-level, so this fallback view needs the
    // same bottom inset as the pages it stands in for.
    <div className="flex min-h-screen items-center justify-center bg-muted/40 pb-[env(safe-area-inset-bottom)] text-muted-foreground">
      Not found.
    </div>
  ),
});

function RootComponent() {
  return (
    <>
      <HeadContent />
      <Outlet />
      <Scripts />
      {import.meta.env.DEV && <TanStackRouterDevtools position="bottom-right" />}
    </>
  );
}
