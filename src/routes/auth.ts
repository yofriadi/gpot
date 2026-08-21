import { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { users } from "../db/schema";
import { createSession, destroySession, SESSION_COOKIE, SESSION_TTL_SECONDS } from "../sessions";
import type { Env, SessionUser } from "../types";

const auth = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

const GENERIC_LOGIN_ERROR = { error: "Login failed" } as const;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Login: email-only. Every failed attempt returns the same generic error. */
auth.post("/login", async (c) => {
  const body = await c.req.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";

  // Validation failures are logged server-side only; the client always sees
  // the same generic error (spec: no information about which emails exist).
  if (email.length === 0 || email.length > 254 || !EMAIL_RE.test(email)) {
    console.warn("[auth] login rejected: malformed email");
    return c.json(GENERIC_LOGIN_ERROR, 401);
  }

  const user = await db(c.env).select().from(users).where(eq(users.email, email)).get();
  if (!user) return c.json(GENERIC_LOGIN_ERROR, 401);

  const { token } = await createSession(c.env.SESSIONS, {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  });
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
  return c.json({ id: user.id, email: user.email, name: user.name, role: user.role });
});

/** Logout: delete the server-side session entry and clear the cookie. */
auth.post("/logout", async (c) => {
  const token = c.req
    .header("cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  if (token) await destroySession(c.env.SESSIONS, token);
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});

/** Current identity: 401 when there is no valid session. */
auth.get("/me", async (c) => {
  const user = c.get("user");
  if (!user) return c.json({ error: "Authentication required" }, 401);
  return c.json({ id: user.id, email: user.email, name: user.name, role: user.role });
});

export default auth;
