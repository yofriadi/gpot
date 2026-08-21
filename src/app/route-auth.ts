import type { RouterMe } from "./server-auth";

/**
 * Start exposes global request-middleware context to routes as top-level
 * `serverContext` during SSR. In the browser there is no serverContext, so
 * the route guard asks the same-origin auth endpoint (its cookie is sent).
 */
export async function resolveRouteMe(options: {
  context: { me?: RouterMe | null | undefined };
  serverContext?: { me?: RouterMe | null };
}): Promise<RouterMe | null> {
  const serverMe = options.serverContext?.me;
  if (serverMe !== undefined) return serverMe;

  const inherited = options.context.me;
  if (inherited !== undefined) return inherited ?? null;

  const { getMeClientSide } = await import("./auth");
  return getMeClientSide();
}
