import { createFileRoute, redirect } from "@tanstack/react-router";
import { clearAlbums } from "../albums-cache";
import { AlbumDetailPage } from "../pages/AlbumDetailPage";
import { resolveRouteMe } from "../route-auth";

/**
 * Album detail route (album-portal spec): deep-linkable at /albums/$id.
 * Customer auth follows the existing beforeLoad `{ me }` pattern — NO TanStack
 * loader: SSR loaders would need a relative fetch of /api/me/sources (no base
 * URL, no session cookie server-side; `loader:` appears nowhere in src/app).
 * The component fetches client-side and selects the album by id.
 */
export type AlbumPaymentReturn =
  | "success"
  | "cancelled"
  | "separate_backup_success"
  | "separate_backup_cancelled";

export type AlbumDownloadNotice = "expired";

export interface AlbumSearch {
  payment?: AlbumPaymentReturn;
  download?: AlbumDownloadNotice;
}

function normalizeAlbumSearch(search: Record<string, unknown>): AlbumSearch {
  const out: AlbumSearch = {};
  const raw = search.payment;
  if (
    raw === "success" ||
    raw === "cancelled" ||
    raw === "separate_backup_success" ||
    raw === "separate_backup_cancelled"
  ) {
    out.payment = raw;
  }
  if (search.download === "expired") {
    out.download = "expired";
  }
  return out;
}

export const Route = createFileRoute("/albums/$id")({
  validateSearch: (search: Record<string, unknown>) => normalizeAlbumSearch(search),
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
    // Admins never get the customer album pages; canonicalize to /admin.
    if (me.role === "admin") throw redirect({ to: "/admin" });
    return { me };
  },
  component: AlbumRoute,
});

function AlbumRoute() {
  const { id } = Route.useParams();
  const { payment, download } = Route.useSearch();
  return <AlbumDetailPage id={id} paymentReturn={payment} downloadNotice={download} />;
}
