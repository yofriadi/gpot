import { Context } from "hono";
import { getCookie } from "hono/cookie";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { users } from "../db/schema";
import { SESSION_COOKIE, sessionUserId } from "../sessions";
import { Env, SessionUser } from "../types";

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
    const token = getCookie(c, SESSION_COOKIE);
    if (token) {
      const userId = await sessionUserId(c.env.SESSIONS, token);
      if (userId !== null) {
        const user = await db(c.env).select().from(users).where(eq(users.id, userId)).get();
        if (user) {
          c.set("user", { id: user.id, email: user.email, name: user.name, role: user.role });
        }
      }
    }
    await next();
  };
}
