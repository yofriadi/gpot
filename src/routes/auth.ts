import { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, isUniqueViolation } from "../db";
import { auditLog, users } from "../db/schema";
import { createSession, destroySession, SESSION_COOKIE, SESSION_TTL_SECONDS } from "../sessions";
import type { Env, SessionUser } from "../types";

const auth = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Where every OAuth failure lands (spec: Google OAuth login). */
const FAILED_REDIRECT = "/login?error=auth_failed";
/** State-valid user cancellation only. */
const CANCELLED_REDIRECT = "/login?error=access_denied";

const GOOGLE_AUTHORIZE_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const OAUTH_SCOPE = "openid email profile";

/** Short-lived cookie carrying `state.code_verifier` (design D2). */
const OAUTH_STATE_COOKIE = "gpot_oauth_state";
const OAUTH_STATE_PATH = "/api/auth/google/callback";
const OAUTH_STATE_TTL_SECONDS = 600;

/** Bounded token exchange: a stalled Google endpoint fails closed in 10s. */
const TOKEN_TIMEOUT_MS = 10_000;

/** `iat` may lead `now` by at most this much (clock skew, design D3). */
const IAT_SKEW_MS = 60_000;

// ---------------------------------------------------------------------------
// Origin validation (fail-closed; never falls back to the request Host)
// ---------------------------------------------------------------------------

/**
 * Validates `APP_ORIGIN` as the OAuth origin. Returns the normalized origin or
 * `null` when it is unusable.
 *
 * Accepts a bare `https:` origin, or a bare `http:` origin only for
 * `localhost` / `127.0.0.1` (local development). Rejects missing/blank values,
 * path-bearing or otherwise non-origin URLs, and non-local plain HTTP. There is
 * deliberately NO fallback to `new URL(c.req.url).origin`: spoofed `Host` /
 * `X-Forwarded-Host` headers must stay inert for sign-in.
 */
export function parseValidatedOAuthOrigin(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  // `url.origin` drops any path/query/fragment/userinfo, so requiring equality
  // with the raw value rejects all of those (`https://x.test/`, `?a=1`, ...).
  if (url.origin !== trimmed) return null;

  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) {
    return url.origin;
  }
  return null;
}

// ---------------------------------------------------------------------------
// PKCE / state helpers
// ---------------------------------------------------------------------------

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** `bytes` bytes of CSPRNG entropy as base64url (no padding). */
function randomBase64Url(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

/** PKCE `S256` challenge: base64url(SHA-256(code_verifier)). */
async function s256Challenge(codeVerifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

/** `secure` flag for OAuth cookies: the validated origin is the only signal. */
function isSecureOrigin(origin: string | null): boolean {
  return origin?.startsWith("https://") ?? false;
}

/**
 * `secure` flag for clearing cookies when `APP_ORIGIN` may be missing/invalid:
 * fall back to the transport's own scheme so a previously set `Secure` cookie is
 * still overwritten on HTTPS deployments (design D2 residual limitation).
 */
function isSecureTransport(url: string, forwardedProto: string | undefined): boolean {
  return new URL(url).protocol === "https:" || forwardedProto === "https";
}

// ---------------------------------------------------------------------------
// OIDC ID token validation (direct token-endpoint response only)
// ---------------------------------------------------------------------------

interface GoogleIdentity {
  sub: string;
  email: string;
  name?: string;
}

function decodeJsonSegment(segment: string, label: string): Record<string, unknown> {
  const binary = atob(segment.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`id_token ${label} is not a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * Validates the OIDC ID token returned DIRECTLY by Google's pinned HTTPS token
 * endpoint during this code exchange (OIDC Core 1.0 §3.1.3.7): TLS server
 * validation authenticates the issuer, so no separate JWKS round-trip is made.
 *
 * NEVER call this with an id_token supplied by a browser, request body, query
 * string, or header — such a token would need JWKS signature verification.
 */
export function parseAndValidateGoogleIdToken(
  idToken: unknown,
  clientId: string,
): GoogleIdentity {
  if (typeof idToken !== "string") throw new Error("id_token is missing");

  const segments = idToken.split(".");
  if (segments.length !== 3) throw new Error("id_token is not a 3-segment JWT");
  for (const segment of segments) {
    if (segment.length === 0 || !/^[A-Za-z0-9_-]+$/.test(segment)) {
      throw new Error("id_token has an empty or malformed segment");
    }
  }

  const header = decodeJsonSegment(segments[0], "header");
  if (header.alg !== "RS256") throw new Error("id_token alg is not RS256");
  const payload = decodeJsonSegment(segments[1], "payload");

  // Issuer: Google (both historical spellings are accepted by Google's docs).
  if (payload.iss !== "https://accounts.google.com" && payload.iss !== "accounts.google.com") {
    throw new Error("id_token issuer is not Google");
  }
  // Audience: this sign-in client.
  if (payload.aud !== clientId) throw new Error("id_token audience mismatch");

  const now = Date.now();
  const exp = payload.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp * 1000 <= now) {
    throw new Error("id_token is expired or has no valid exp");
  }
  const iat = payload.iat;
  if (typeof iat !== "number" || !Number.isFinite(iat) || iat * 1000 > now + IAT_SKEW_MS) {
    throw new Error("id_token has no valid iat");
  }

  const sub = payload.sub;
  if (typeof sub !== "string" || sub.trim().length === 0 || sub.length > 255) {
    throw new Error("id_token sub is missing or too long");
  }

  const rawEmail = payload.email;
  if (typeof rawEmail !== "string") throw new Error("id_token email is missing");
  const email = rawEmail.trim().toLowerCase();
  if (email.length === 0 || email.length > 254 || !EMAIL_RE.test(email)) {
    throw new Error("id_token email is malformed");
  }
  if (payload.email_verified !== true) throw new Error("id_token email is not verified");

  const identity: GoogleIdentity = { sub: sub.trim(), email };
  if (typeof payload.name === "string" && payload.name.trim().length > 0) {
    identity.name = payload.name.trim().slice(0, 200);
  }
  return identity;
}

// ---------------------------------------------------------------------------
// Account resolution (subject-first, one-time link, atomic self-signup)
// ---------------------------------------------------------------------------

/** A resolved identity that must NOT become a session (fail closed). */
class AccountConflictError extends Error {}

function toSessionUser(row: { id: number; email: string; name: string; role: string }): SessionUser {
  return { id: row.id, email: row.email, name: row.name, role: row.role as SessionUser["role"] };
}

/**
 * Steps 1–2 of design D4: resolve an existing account by `google_sub`, else link
 * `google_sub` to the unlinked row that owns the verified email.
 *
 * Returns `null` when neither matches (caller self-signs up). Throws
 * `AccountConflictError` when the login would take over another account.
 */
async function findOrLinkAccount(env: Env, identity: GoogleIdentity): Promise<SessionUser | null> {
  const d = db(env);

  const bySub = await d
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      googleSub: users.googleSub,
    })
    .from(users)
    .where(eq(users.googleSub, identity.sub))
    .get();

  if (bySub) {
    // Subject wins; a changed Google email is fine as long as it is not owned by
    // a DIFFERENT account (cross-account collision → fail closed).
    if (bySub.email !== identity.email) {
      const owner = await d
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, identity.email))
        .get();
      if (owner && owner.id !== bySub.id) {
        throw new AccountConflictError(
          `google email ${identity.email} belongs to user ${owner.id}, not ${bySub.id}`,
        );
      }
    }
    return toSessionUser(bySub);
  }

  const byEmail = await d
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      googleSub: users.googleSub,
    })
    .from(users)
    .where(eq(users.email, identity.email))
    .get();

  if (!byEmail) return null;

  if (byEmail.googleSub !== null) {
    // Already bound to a different Google subject → fail closed.
    if (byEmail.googleSub !== identity.sub) {
      throw new AccountConflictError(
        `email ${identity.email} is already linked to a different google_sub`,
      );
    }
    return toSessionUser(byEmail);
  }

  // One-time link. Conditional on `google_sub IS NULL` so a concurrent callback
  // cannot overwrite the winner's binding.
  const bound = await d
    .update(users)
    .set({ googleSub: identity.sub, updatedAt: sql`datetime('now')` })
    .where(and(eq(users.id, byEmail.id), isNull(users.googleSub)))
    .returning({ id: users.id, email: users.email, name: users.name, role: users.role });

  const linked = bound[0];
  if (linked) return toSessionUser(linked);

  // Lost the link race: succeed only if the winner bound the SAME subject.
  const after = await d
    .select({ id: users.id, email: users.email, name: users.name, role: users.role, googleSub: users.googleSub })
    .from(users)
    .where(eq(users.email, identity.email))
    .get();
  if (after && after.googleSub === identity.sub) return toSessionUser(after);
  throw new AccountConflictError(`email ${identity.email} was linked to a different google_sub`);
}

/** New customer: `users` row + `user.create` audit entry in ONE D1 batch. */
async function createSelfSignupUser(env: Env, identity: GoogleIdentity): Promise<SessionUser> {
  const d = db(env);
  const name = identity.name ?? identity.email.split("@")[0].slice(0, 200);
  const detail = { email: identity.email, name, source: "google_oauth" };

  // The audit row's actor is the row created by the immediately preceding
  // statement (spec: self-signup user creation recorded).
  const results = await d.batch([
    d
      .insert(users)
      .values({ email: identity.email, name, role: "customer", googleSub: identity.sub })
      .returning({ id: users.id, email: users.email, name: users.name, role: users.role }),
    d.insert(auditLog).values({
      actorUserId: sql`last_insert_rowid()`,
      action: "user.create",
      entityType: "user",
      entityId: sql`CAST(last_insert_rowid() AS TEXT)`,
      detail: JSON.stringify(detail),
    }),
  ]);

  const created = (results[0] as { id: number; email: string; name: string; role: string }[])[0];
  if (!created) throw new Error("self-signup insert returned no row");
  return toSessionUser(created);
}

/**
 * Full resolution: existing account (subject-first, then one-time email link),
 * else atomic self-signup with unique-violation race recovery (design D4.4).
 */
async function resolveGoogleAccount(env: Env, identity: GoogleIdentity): Promise<SessionUser> {
  const existing = await findOrLinkAccount(env, identity);
  if (existing) return existing;

  try {
    return await createSelfSignupUser(env, identity);
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // A concurrent callback for the same person won the insert: resolve the
    // committed row (and fail closed if it belongs to a different subject).
    const raced = await findOrLinkAccount(env, identity);
    if (raced) return raced;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Token exchange
// ---------------------------------------------------------------------------

/** Exchanges the authorization code and returns the validated Google identity. */
async function exchangeCodeForIdentity(params: {
    code: string;
    codeVerifier: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  },
): Promise<GoogleIdentity> {
  const response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: params.code,
      client_id: params.clientId,
      client_secret: params.clientSecret,
      redirect_uri: params.redirectUri,
      grant_type: "authorization_code",
      code_verifier: params.codeVerifier,
    }).toString(),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`token endpoint responded ${response.status}`);
  }
  const body: unknown = await response.json().catch(() => null);
  const idToken = (body as { id_token?: unknown } | null)?.id_token;
  // The id_token comes straight from Google's TLS-authenticated response — the
  // only context where direct validation without a JWKS fetch is sound.
  return parseAndValidateGoogleIdToken(idToken, params.clientId);
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/**
 * Start: mint `state` + PKCE verifier, stash them in a short-lived HttpOnly
 * cookie, and redirect to Google. Fails closed (302 /login?error=auth_failed)
 * when APP_ORIGIN or the sign-in credentials are unusable.
 */
auth.get("/google", async (c) => {
  try {
    const origin = parseValidatedOAuthOrigin(c.env.APP_ORIGIN);
    if (!origin) {
      console.error("[auth] google start: APP_ORIGIN is missing or invalid");
      return c.redirect(FAILED_REDIRECT, 302);
    }
    const clientId = c.env.GOOGLE_AUTH_CLIENT_ID?.trim();
    const clientSecret = c.env.GOOGLE_AUTH_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      console.error("[auth] google start: GOOGLE_AUTH_CLIENT_ID/SECRET not configured");
      return c.redirect(FAILED_REDIRECT, 302);
    }

    const state = randomBase64Url(16); // 128-bit
    const codeVerifier = randomBase64Url(32); // 256-bit
    const codeChallenge = await s256Challenge(codeVerifier);

    setCookie(c, OAUTH_STATE_COOKIE, `${state}.${codeVerifier}`, {
      httpOnly: true,
      sameSite: "Lax",
      path: OAUTH_STATE_PATH,
      maxAge: OAUTH_STATE_TTL_SECONDS,
      secure: isSecureOrigin(origin),
    });

    const authorizeUrl = new URL(GOOGLE_AUTHORIZE_ENDPOINT);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", clientId);
    authorizeUrl.searchParams.set("redirect_uri", `${origin}/api/auth/google/callback`);
    authorizeUrl.searchParams.set("scope", OAUTH_SCOPE);
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("code_challenge", codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");

    return c.redirect(authorizeUrl.toString(), 302);
  } catch (err) {
    console.error("[auth] google start failed:", err);
    return c.redirect(FAILED_REDIRECT, 302);
  }
});

/**
 * Callback: validate config, `state`, and parameter cardinality; exchange the
 * code; resolve/link/create the user; issue the KV session + cookie.
 *
 * The whole handler is wrapped so unexpected D1/KV/cookie exceptions can never
 * escape to `app.onError(errorHandler)` as a JSON 500 — every failure path is a
 * 302 with the state cookie cleared and no session.
 */
auth.get("/google/callback", async (c) => {
  const validatedOrigin = parseValidatedOAuthOrigin(c.env.APP_ORIGIN);
  // Design D2: a validated origin is the sole signal; the transport fallback
  // applies only when none exists (misconfigured/missing APP_ORIGIN).
  const secureCookie =
    validatedOrigin !== null
      ? isSecureOrigin(validatedOrigin)
      : isSecureTransport(c.req.url, c.req.header("x-forwarded-proto"));

  try {
    // Always instruct the browser to drop the state cookie on the way out.
    deleteCookie(c, OAUTH_STATE_COOKIE, {
      httpOnly: true,
      sameSite: "Lax",
      path: OAUTH_STATE_PATH,
      secure: secureCookie,
    });

    const clientId = c.env.GOOGLE_AUTH_CLIENT_ID?.trim();
    const clientSecret = c.env.GOOGLE_AUTH_CLIENT_SECRET?.trim();
    if (!validatedOrigin || !clientId || !clientSecret) {
      console.error(
        "[auth] google callback: APP_ORIGIN or GOOGLE_AUTH_CLIENT_ID/SECRET not configured",
      );
      return c.redirect(FAILED_REDIRECT, 302);
    }

    // --- strict single-value parameter cardinality -----------------------
    const stateVals = c.req.queries("state") ?? [];
    const errorVals = c.req.queries("error") ?? [];
    const codeVals = c.req.queries("code") ?? [];

    if (stateVals.length !== 1 || stateVals[0].length === 0) {
      console.warn("[auth] google callback: missing, empty, or duplicated state");
      return c.redirect(FAILED_REDIRECT, 302);
    }
    if (errorVals.length > 1 || (errorVals.length === 1 && errorVals[0].length === 0)) {
      console.warn("[auth] google callback: duplicated or empty error parameter");
      return c.redirect(FAILED_REDIRECT, 302);
    }
    if (codeVals.length > 1 || (codeVals.length === 1 && codeVals[0].length === 0)) {
      console.warn("[auth] google callback: duplicated or empty code parameter");
      return c.redirect(FAILED_REDIRECT, 302);
    }
    if (errorVals.length > 0 && codeVals.length > 0) {
      console.warn("[auth] google callback: both error and code present");
      return c.redirect(FAILED_REDIRECT, 302);
    }

    // Exactly one state cookie, well-formed, matching the query parameter.
    const rawCookie = c.req.header("cookie") ?? "";
    const stateCookies = rawCookie
      .split(";")
      .map((part) => part.trim())
      .filter((part) => part.startsWith(`${OAUTH_STATE_COOKIE}=`))
      .map((part) => part.slice(OAUTH_STATE_COOKIE.length + 1));
    if (stateCookies.length !== 1) {
      console.warn("[auth] google callback: missing or duplicated state cookie");
      return c.redirect(FAILED_REDIRECT, 302);
    }
    const stateMatch = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(stateCookies[0]);
    if (!stateMatch || stateMatch[1] !== stateVals[0]) {
      console.warn("[auth] google callback: state cookie does not match the query state");
      return c.redirect(FAILED_REDIRECT, 302);
    }
    const codeVerifier = stateMatch[2];

    // --- state-valid cancellation ---------------------------------------
    if (errorVals.length === 1) {
      if (errorVals[0] === "access_denied" && codeVals.length === 0) {
        return c.redirect(CANCELLED_REDIRECT, 302);
      }
      console.warn("[auth] google callback: OAuth error", errorVals[0]);
      return c.redirect(FAILED_REDIRECT, 302);
    }

    if (codeVals.length !== 1) {
      console.warn("[auth] google callback: no authorization code");
      return c.redirect(FAILED_REDIRECT, 302);
    }

    const identity = await exchangeCodeForIdentity({
      code: codeVals[0],
      codeVerifier,
      clientId,
      clientSecret,
      redirectUri: `${validatedOrigin}/api/auth/google/callback`,
    });

    const user = await resolveGoogleAccount(c.env, identity);

    // D1 first, then KV: the cookie is only emitted once the session exists.
    const { token } = await createSession(c.env.SESSIONS, user);
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      maxAge: SESSION_TTL_SECONDS,
      secure: isSecureOrigin(validatedOrigin),
    });

    return c.redirect(user.role === "admin" ? "/admin" : "/dashboard", 302);
  } catch (err) {
    if (err instanceof AccountConflictError) {
      console.warn("[auth] google callback rejected a cross-account conflict:", err.message);
    } else {
      console.error("[auth] google callback failed:", err);
    }
    return c.redirect(FAILED_REDIRECT, 302);
  }
});

/**
 * Logout: delete the server-side session entry and clear the cookie with
 * attributes matching the one sign-in set (including `Secure`, which follows
 * the validated origin, with a transport fallback for a broken APP_ORIGIN).
 */
auth.post("/logout", async (c) => {
  const token = c.req
    .header("cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  if (token) await destroySession(c.env.SESSIONS, token);
  const validatedOrigin = parseValidatedOAuthOrigin(c.env.APP_ORIGIN);
  deleteCookie(c, SESSION_COOKIE, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    // Design D6: validated origin first; transport fallback only when absent.
    secure:
      validatedOrigin !== null
        ? isSecureOrigin(validatedOrigin)
        : isSecureTransport(c.req.url, c.req.header("x-forwarded-proto")),
  });
  return c.json({ ok: true });
});

/** Current identity: 401 when there is no valid session. */
auth.get("/me", async (c) => {
  const user = c.get("user");
  if (!user) return c.json({ error: "Authentication required" }, 401);
  return c.json({ id: user.id, email: user.email, name: user.name, role: user.role });
});

export default auth;
