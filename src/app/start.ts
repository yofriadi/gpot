import { createMiddleware, createStart } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { resolveMeFromRequest } from "./server-auth";

/**
 * Resolves the session user on every Start SSR request and exposes it as
 * router context. This runs server-only: it reads the incoming Cookie header
 * against the same D1/KV helpers that Hono uses, never a relative fetch.
 *
 * On client-side transitions `me` is left undefined and route beforeLoad
 * guards fall back to the same-origin `/api/auth/me` call.
 */
export const sessionMiddleware = createMiddleware().server(async ({ request, next }) => {
  const me = await resolveMeFromRequest(request, env);
  return next({ context: { me } });
});

export const startInstance = createStart(() => ({
  requestMiddleware: [sessionMiddleware],
}));
