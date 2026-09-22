import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { clearAlbums } from "../albums-cache";
import { LoginPage } from "../pages/LoginPage";
import { resolveRouteMe } from "../route-auth";

export const Route = createFileRoute("/login")({
  beforeLoad: async (options) => {
    const me = await resolveRouteMe(
      options as Parameters<typeof resolveRouteMe>[0] & { serverContext?: { me?: null } },
    );
    // A logged-in user never sees the form, including on an SSR reload.
    if (me) {
      throw redirect({ to: me.role === "admin" ? "/admin" : "/dashboard" });
    }
  },
  component: LoginRoute,
});

function LoginRoute() {
  const navigate = useNavigate();
  return (
    <LoginPage
      onLogin={(me) => {
        // Session boundary: clear any album cache left over from a previous
        // customer before the new list renders. This is an event handler, so it
        // is already client-only and needs no SSR guard.
        clearAlbums();
        navigate({ to: me.role === "admin" ? "/admin" : "/dashboard" });
      }}
    />
  );
}
