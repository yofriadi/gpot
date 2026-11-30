import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { z } from "zod";
import { DEFAULT_LOCALE, getMessages } from "../i18n";
import { AdminApp } from "../pages/AdminApp";
import { resolveRouteMe } from "../route-auth";

const searchSchema = z.object({
  status: z.enum(["backing_up", "backed_up", "cancelled"]).optional(),
  customer: z.number().optional(),
  cancelled: z.boolean().optional(),
});

export const Route = createFileRoute("/admin")({
  // Link-list filters live in the URL: shareable, survive reload/back/forward.
  validateSearch: (search) => searchSchema.parse(search),
  beforeLoad: async (options) => {
    const me = await resolveRouteMe(
      options as Parameters<typeof resolveRouteMe>[0] & { serverContext?: { me?: null } },
    );
    if (!me) throw redirect({ to: "/login" });
    if (me.role !== "admin") throw redirect({ to: "/dashboard" });
    return { me };
  },
  head: ({ match }) => ({
    meta: [{ title: getMessages(match.context.lang ?? DEFAULT_LOCALE).meta.adminTitle }],
  }),
  component: AdminRoute,
});

function AdminRoute() {
  const search = Route.useSearch();
  const { me } = Route.useRouteContext();
  const navigate = useNavigate();

  return (
    <AdminApp
      me={me}
      onLogout={() => window.location.assign("/")}
      search={search}
      onSearchChange={(next) => navigate({ to: "/admin", search: next })}
    />
  );
}
