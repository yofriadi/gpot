import { createFileRoute, redirect } from "@tanstack/react-router";
import { clearAlbums } from "../albums-cache";
import { AlbumListPage } from "../pages/AlbumListPage";
import { resolveRouteMe } from "../route-auth";

export const Route = createFileRoute("/dashboard")({
  beforeLoad: async (options) => {
    const me = await resolveRouteMe(
      options as Parameters<typeof resolveRouteMe>[0] & { serverContext?: { me?: null } },
    );
    if (!me) {
      // Session boundary: drop the album cache so a second customer signing in
      // within this SPA lifetime never sees the previous customer's titles and
      // prices. CLIENT-ONLY on purpose — `beforeLoad` also runs during SSR,
      // where `resolveRouteMe` reads the per-request `serverContext.me`, and on
      // a Cloudflare Workers isolate a module singleton is shared across
      // requests. Unguarded, one customer's server render could clear another
      // customer's client cache.
      if (!import.meta.env.SSR) clearAlbums();
      throw redirect({ to: "/login" });
    }
    // Admins never get the customer album list; canonicalize to /admin.
    if (me.role === "admin") throw redirect({ to: "/admin" });
    return { me };
  },
  component: DashboardRoute,
});

function DashboardRoute() {
  // The album list fetches client-side (like every customer page). No
  // sign-out control in v1 — deferred per the album-portal design (D8).
  return <AlbumListPage />;
}
