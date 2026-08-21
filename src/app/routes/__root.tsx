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
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Photo Backup Portal" },
    ],
  }),
  component: RootComponent,
  notFoundComponent: () => (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 text-muted-foreground">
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
