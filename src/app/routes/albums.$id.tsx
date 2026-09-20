import { createFileRoute, redirect } from "@tanstack/react-router";
import { AlbumDetailPage } from "../pages/AlbumDetailPage";
import { resolveRouteMe } from "../route-auth";

/**
 * Album detail route (album-portal spec): deep-linkable at /albums/$id.
 * Customer auth follows the existing beforeLoad `{ me }` pattern — NO TanStack
 * loader: SSR loaders would need a relative fetch of /api/me/sources (no base
 * URL, no session cookie server-side; `loader:` appears nowhere in src/app).
 * The component fetches client-side and selects the album by id.
 */
export const Route = createFileRoute("/albums/$id")({
  beforeLoad: async (options) => {
    const me = await resolveRouteMe(
      options as Parameters<typeof resolveRouteMe>[0] & { serverContext?: { me?: null } },
    );
    if (!me) throw redirect({ to: "/login" });
    // Admins never get the customer album pages; canonicalize to /admin.
    if (me.role === "admin") throw redirect({ to: "/admin" });
    return { me };
  },
  component: AlbumRoute,
});

function AlbumRoute() {
  const { id } = Route.useParams();
  return <AlbumDetailPage id={id} />;
}
