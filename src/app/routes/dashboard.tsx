import { createFileRoute, redirect } from "@tanstack/react-router";
import { AlbumListPage } from "../pages/AlbumListPage";
import { resolveRouteMe } from "../route-auth";

export const Route = createFileRoute("/dashboard")({
  beforeLoad: async (options) => {
    const me = await resolveRouteMe(
      options as Parameters<typeof resolveRouteMe>[0] & { serverContext?: { me?: null } },
    );
    if (!me) throw redirect({ to: "/login" });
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
