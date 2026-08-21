import { eq } from "drizzle-orm";
import { db } from "../db";
import { users } from "../db/schema";
import { SESSION_COOKIE, isValidSessionToken, sessionUserId } from "../sessions";
import type { Env } from "../types";

/**
 * Server-side session resolution for Start's beforeLoad (SSR): resolves the
 * user from the incoming request's Cookie header by running the same session
 * lookup the Hono middleware performs — in-process against the mounted app's
 * helpers, never a relative fetch (which would carry no cookie).
 */
export async function resolveMeFromRequest(request: Request, env: Env): Promise<RouterMe | null> {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return null;

  // Parse without a real Hono context: reuse the same cookie format.
  const token = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  if (!isValidSessionToken(token)) return null;

  const userId = await sessionUserId(env.SESSIONS, token);
  if (userId === null) return null;

  const user = await db(env).select().from(users).where(eq(users.id, userId)).get();
  if (!user) return null;
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

export type RouterMe = {
  id: number;
  email: string;
  name: string;
  role: "admin" | "customer";
};
