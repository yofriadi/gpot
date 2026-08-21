import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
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
    <LoginPage onLogin={(me) => navigate({ to: me.role === "admin" ? "/admin" : "/dashboard" })} />
  );
}
