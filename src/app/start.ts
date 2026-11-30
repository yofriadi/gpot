import { createMiddleware, createStart } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { detectRequestLocale } from "./i18n/detect";
import { resolveMeFromRequest } from "./server-auth";

/**
 * Resolves the session user and preferred locale on every Start SSR request
 * and exposes them as router context. This runs server-only: it reads the
 * incoming Cookie and Accept-Language headers against the same D1/KV helpers
 * that Hono uses, never a relative fetch.
 *
 * On client-side transitions `me` is left undefined and route beforeLoad
 * guards fall back to the same-origin `/api/auth/me` call.
 */
export const sessionMiddleware = createMiddleware().server(async ({ request, next }) => {
  const me = await resolveMeFromRequest(request, env);
  const lang = detectRequestLocale(request);
  return next({ context: { me, lang } });
});

export const startInstance = createStart(() => ({
  requestMiddleware: [sessionMiddleware],
}));
