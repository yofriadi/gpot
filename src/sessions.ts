import type { SessionUser } from "./types";

export const SESSION_COOKIE = "gpot_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days, matches cookie Max-Age

interface SessionPayload {
  user_id: number;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 256-bit random session token (Web Crypto; no Node polyfill needed). */
export function generateSessionToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/**
 * Creates the KV entry + cookie token backing a session. Email-code login
 * (openspec add-email-code-login) closed the former accepted risk D3: a
 * session now requires the emailed one-time code, not the email alone.
 */
export async function createSession(
  sessions: KVNamespace,
  user: SessionUser,
): Promise<{ token: string }> {
  const token = generateSessionToken();
  const payload: SessionPayload = { user_id: user.id };
  await sessions.put(`session:${token}`, JSON.stringify(payload), {
    expirationTtl: SESSION_TTL_SECONDS,
  });
  return { token };
}

/** Resolves the token to a user id, or null when unknown/expired. Read-only. */
export async function sessionUserId(sessions: KVNamespace, token: string): Promise<number | null> {
  const raw = await sessions.get(`session:${token}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SessionPayload;
    return typeof parsed.user_id === "number" ? parsed.user_id : null;
  } catch {
    return null;
  }
}

/** Logout: delete the server-side entry. */
export async function destroySession(sessions: KVNamespace, token: string): Promise<void> {
  await sessions.delete(`session:${token}`);
}

/** True when the string looks like one of our base64url session tokens. */
export function isValidSessionToken(token: string | undefined): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
}
