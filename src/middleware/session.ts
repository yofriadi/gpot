import { Context } from "hono";
import { getCookie } from "hono/cookie";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { users } from "../db/schema";
import { SESSION_COOKIE, sessionUserId } from "../sessions";
import { Env, SessionUser } from "../types";
import * as Sentry from "@sentry/cloudflare";

/**
 * Routes that must never touch session state: the Google sign-in start and
 * callback. A stale `gpot_session` cookie plus a transient KV/D1 failure would
 * otherwise throw inside this middleware and surface as a JSON 500 from
 * `errorHandler`, pre-empting the route's own fail-closed
 * `302 /login?error=auth_failed` redirect.
 */
const SESSION_EXEMPT_PATHS = new Set(["/api/auth/google", "/api/auth/google/callback"]);

/**
 * Resolves the session user from the session cookie. Non-rolling by design:
 * no session-store writes happen on authenticated requests (design D3) —
 * login and logout are the only session writes.
 *
 * Unauthenticated requests continue without a user; route-level guards turn
 * those into 401s.
 */
export function sessionMiddleware() {
  return async (
    c: Context<{ Bindings: Env; Variables: { user?: SessionUser } }>,
    next: () => Promise<void>,
  ) => {
    if (SESSION_EXEMPT_PATHS.has(c.req.path)) {
      await next();
      return;
    }
    const token = getCookie(c, SESSION_COOKIE);
    if (token) {
      const userId = await sessionUserId(c.env.SESSIONS, token);
      if (userId !== null) {
        const user = await db(c.env).select().from(users).where(eq(users.id, userId)).get();
        if (user) {
          c.set("user", { id: user.id, email: user.email, name: user.name, role: user.role });
          // Attribute any error in this request to the user (id only; add
          // email/name here if you accept the PII in Sentry).
          Sentry.setUser({ id: String(user.id), role: user.role });
        }
      }
    }
    await next();
  };
}
