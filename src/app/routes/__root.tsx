import "../index.css";
import {
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  Scripts,
  useRouterState,
} from "@tanstack/react-router";
import { TanStackRouterDevtools } from "@tanstack/react-router-devtools";
import { useEffect } from "react";
import { DEFAULT_LOCALE, getMessages, I18nProvider, useI18n, type Locale } from "../i18n";
import type { RouterMe } from "../server-auth";

/**
 * Cloudflare Web Analytics — free, cookie-free page analytics (no consent
 * banner needed). The token is public by design (it ships in the HTML of
 * every page); create one at Dashboard → Web Analytics → set gpot.web.id up
 * with "Use the JavaScript snippet", then paste it below. Guarded to
 * production builds so `wrangler dev` and preview builds don't pollute the
 * traffic numbers.
 */
const WEB_ANALYTICS_TOKEN = "a28400ffee63401db64fdb62c757ef95";

/**
 * Router context. `me` and `lang` are resolved per-request on the server by
 * the global request middleware (src/app/start.ts) and injected via the
 * router's additionalContext; on the client `me` is undefined (guards fall back
 * to the same-origin API check) and `I18nProvider` reconciles `lang`.
 */
export interface RouterContext {
  me: RouterMe | null | undefined;
  lang?: Locale | undefined;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  beforeLoad: (options) => {
    const serverLang = (options as { serverContext?: { lang?: Locale } }).serverContext?.lang;
    if (serverLang) return { lang: serverLang };
    return {};
  },
  head: ({ match }) => {
    const lang = match.context.lang ?? DEFAULT_LOCALE;
    const t = getMessages(lang);
    return {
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
        { title: t.meta.appTitle },
        // Social/link previews carry the same square brand mark as the OAuth
        // consent screen and the favicon — one identity across every surface a
        // reviewer (or a user pasting the link) can see.
        { property: "og:site_name", content: "gpot" },
        { property: "og:type", content: "website" },
        { property: "og:image", content: "https://gpot.web.id/og-image.png" },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:image", content: "https://gpot.web.id/og-image.png" },
      ],
      links: [
        { rel: "icon", href: "/favicon.ico", sizes: "any" },
        { rel: "icon", type: "image/png", href: "/logo-mark.png", sizes: "512x512" },
        { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      ],
      // Cloudflare Web Analytics beacon. The beacon hooks the History API, so
      // client-side navigations count as page views too — no per-route wiring.
      scripts:
        !import.meta.env.DEV && WEB_ANALYTICS_TOKEN
          ? [
              {
                src: "https://static.cloudflareinsights.com/beacon.min.js",
                type: "module",
                defer: true,
                "data-cf-beacon": JSON.stringify({ token: WEB_ANALYTICS_TOKEN }),
              },
            ]
          : [],
    };
  },
  component: RootComponent,
  notFoundComponent: RootNotFound,
});

function RootNotFound() {
  const { t } = useI18n();
  return (
    // `viewport-fit=cover` is document-level, so this fallback view needs the
    // same bottom inset as the pages it stands in for.
    <div className="flex min-h-screen items-center justify-center bg-muted/40 pb-[env(safe-area-inset-bottom)] text-muted-foreground">
      {t.meta.notFound}
    </div>
  );
}

function DocumentTitleSync() {
  const { t } = useI18n();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => {
    document.title = pathname.startsWith("/admin") ? t.meta.adminTitle : t.meta.appTitle;
    if (pathname === "/") {
      const desc = document.querySelector('meta[name="description"]');
      if (desc) desc.setAttribute("content", t.meta.landingDescription);
    }
  }, [pathname, t.meta.adminTitle, t.meta.appTitle, t.meta.landingDescription]);
  return null;
}

function RootComponent() {
  const { lang } = Route.useRouteContext();
  return (
    <I18nProvider initialLocale={lang ?? DEFAULT_LOCALE} detectOnMount>
      <DocumentTitleSync />
      <HeadContent />
      <Outlet />
      <Scripts />
      {import.meta.env.DEV && <TanStackRouterDevtools position="bottom-right" />}
    </I18nProvider>
  );
}
