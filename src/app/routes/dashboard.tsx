import { createFileRoute, redirect } from "@tanstack/react-router";
import { DashboardPage } from "../pages/DashboardPage";
import { resolveRouteMe } from "../route-auth";

export const Route = createFileRoute("/dashboard")({
  beforeLoad: async (options) => {
    const me = await resolveRouteMe(
      options as Parameters<typeof resolveRouteMe>[0] & { serverContext?: { me?: null } },
    );
    if (!me) throw redirect({ to: "/login" });
    // Admins never get the customer dashboard; canonicalize to /admin.
    if (me.role === "admin") throw redirect({ to: "/admin" });
    return { me };
  },
  component: DashboardRoute,
});

function DashboardRoute() {
  const { me } = Route.useRouteContext();
  return <DashboardPage me={me} onLogout={() => window.location.assign("/")} />;
}
