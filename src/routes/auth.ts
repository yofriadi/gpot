import { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { users } from "../db/schema";
import { createSession, destroySession, SESSION_COOKIE, SESSION_TTL_SECONDS } from "../sessions";
import { requestCode, verifyCode, deleteCode } from "../login-codes";
import { loginCodeTransport } from "../email-transport";
import type { Env, SessionUser } from "../types";

const auth = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

const GENERIC_LOGIN_ERROR = { error: "Login failed" } as const;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Parse+validate the request body email; null when missing/malformed. */
function parseEmail(body: unknown): string | null {
  const email =
    typeof (body as { email?: unknown })?.email === "string"
      ? (body as { email: string }).email.trim().toLowerCase()
      : "";
  if (email.length === 0 || email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

/**
 * Step 1 — request a login code. Generic `{ok:true}` for every syntactically
 * valid email (existing or not): no enumeration (spec: login code request).
 * Throttled / raced-outcome requests answer the same shape without sending.
 *
 * Fail-closed, insert-first (design D5): the code row is inserted
 * atomically first (that insert also drives D4's PK race), then the dispatch
 * runs; if dispatch fails the row is deleted, so no undelivered code can
 * ever verify — and the request STILL answers `{ok:true}` with the provider
 * failure logged at error severity. Deleting the failed row also rolls back
 * the throttle counters the insert advanced (the failed send burned no
 * provider quota, so it should consume no throttle slot).
 */
auth.post("/login/request-code", async (c) => {
  const body = await c.req.json().catch(() => null);
  const email = parseEmail(body);

  // Malformed: generic error, logged server-side only (spec).
  if (!email) {
    console.warn("[auth] request-code rejected: malformed email");
    return c.json(GENERIC_LOGIN_ERROR, 401);
  }

  // Unknown email: no code stored, no email sent — but the same generic
  // response. A comparable read runs first (the users lookup) so the timing
  // shape stays close to the existing-email path (design D3).
  const user = await db(c.env).select().from(users).where(eq(users.email, email)).get();
  if (!user) return c.json({ ok: true });

  const request = await requestCode(c.env, email);
  if (!request.sent) return c.json({ ok: true }); // throttled or race-lost

  try {
    await loginCodeTransport(c.env)(c.env, email, request.code);
  } catch (err) {
    // Fail closed: no usable code remains stored; the user sees the same
    // generic ok (enumeration safety outranks operability signals).
    await deleteCode(c.env, email).catch((cleanupErr) =>
      console.error("[auth] dispatch-failure cleanup failed:", cleanupErr),
    );
    console.error("[auth] login-code dispatch failed:", err);
  }
  return c.json({ ok: true });
});

/**
 * Step 2 — verify the code and create the session. Every failure returns
 * the same generic 401 (spec: login code verification and session creation);
 * success returns the previous login response shape (id/email/name/role)
 * with the same cookie mechanics.
 */
auth.post("/login/verify", async (c) => {
  const body = await c.req.json().catch(() => null);
  const email = parseEmail(body);
  const code =
    typeof (body as { code?: unknown })?.code === "string"
      ? (body as { code: string }).code.trim()
      : "";

  if (!email || !/^\d{6}$/.test(code)) {
    console.warn("[auth] verify rejected: malformed email or code");
    return c.json(GENERIC_LOGIN_ERROR, 401);
  }

  const user = await db(c.env).select().from(users).where(eq(users.email, email)).get();
  if (!user) return c.json(GENERIC_LOGIN_ERROR, 401);

  const ok = await verifyCode(c.env, email, code);
  if (!ok) return c.json(GENERIC_LOGIN_ERROR, 401);

  const { token } = await createSession(c.env.SESSIONS, {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  });
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    // Secure cookies need HTTPS: browsers store them on http://localhost
    // (secure-context exception) but silently drop them on any other
    // http:// host — which kills phone-through-tunnel local testing (verify
    // answers 200, the cookie never sticks, /api/auth/me 401s). APP_ORIGIN
    // is pinned only in production (wrangler secret put APP_ORIGIN), so it
    // doubles as the deployed-origin signal for the flag.
    secure: c.env.APP_ORIGIN !== undefined,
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
