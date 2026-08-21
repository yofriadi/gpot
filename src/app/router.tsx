import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    defaultPreload: "intent",
    // `me` is injected per-request by the global request middleware on the
    // server (additionalContext); on the client it stays undefined and route
    // guards fall back to the same-origin API check.
    context: { me: undefined },
  });
}
