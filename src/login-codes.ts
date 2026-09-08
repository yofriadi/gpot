/**
 * Login-code core (openspec add-email-code-login): generation, storage,
 * throttles, and verification for one-time 6-digit email login codes.
 *
 * Storage is D1, not KV (design D1): the attempt counter and the one-code-
 * per-email invariant need atomic compare-and-increment; KV's eventual
 * consistency would make the 5-attempt cap a soft cap (stale reads leak
 * attempts under parallel verification). Every write is a single atomic
 * SQL statement, so the guards cannot be raced past.
 *
 * Raw prepared statements (not the drizzle query builder) mirror the
 * atomic-statement style of src/billing/quotes.ts. Timestamps are epoch-ms
 * integers — see src/db/schema.ts for why.
 */

import type { Env } from "./types";

export const CODE_TTL_MS = 10 * 60 * 1000;
/** Hard attempt budget per code (design D2; "attempt budget exhausted"). */
export const MAX_ATTEMPTS = 5;
/** Per-email request throttles (design D4). */
export const RESEND_COOLDOWN_MS = 60 * 1000; // 1 code per 60s
export const WINDOW_LIMIT = 5; // codes per rolling hour…
export const WINDOW_MS = 60 * 60 * 1000;
export const DAILY_LIMIT = 10; // …per rolling day
export const DAILY_MS = 24 * 60 * 60 * 1000;

/** The subset of a login_codes row the throttle logic reads. */
export interface ThrottleRow {
  sentAt: number;
  windowStartedAt: number;
  windowCount: number;
  dailyStartedAt: number;
  dailyCount: number;
}

export type ThrottleDecision =
  | { throttled: true; reason: "cooldown" | "window" | "daily" }
  | {
      throttled: false;
      windowStartedAt: number;
      windowCount: number;
      dailyStartedAt: number;
      dailyCount: number;
    };

/**
 * Pure throttle decision (exported for unit tests). Mirrors the WHERE guard
 * of the request insert below — keep the two in sync. Rolling windows reset
 * when they elapse; the send that reopens them restarts the counter at 1.
 */
export function throttleDecision(row: ThrottleRow, now: number): ThrottleDecision {
  if (now - row.sentAt < RESEND_COOLDOWN_MS) return { throttled: true, reason: "cooldown" };

  const windowRolled = now - row.windowStartedAt >= WINDOW_MS;
  const windowCount = windowRolled ? 0 : row.windowCount;
  if (windowCount >= WINDOW_LIMIT) return { throttled: true, reason: "window" };

  const dailyRolled = now - row.dailyStartedAt >= DAILY_MS;
  const dailyCount = dailyRolled ? 0 : row.dailyCount;
  if (dailyCount >= DAILY_LIMIT) return { throttled: true, reason: "daily" };

  return {
    throttled: false,
    windowStartedAt: windowRolled ? now : row.windowStartedAt,
    windowCount: windowCount + 1,
    dailyStartedAt: dailyRolled ? now : row.dailyStartedAt,
    dailyCount: dailyCount + 1,
  };
}

/** Crypto-random 6-digit numeric code (10^6 space), rejection-sampled. */
export function generateLoginCode(): string {
  for (;;) {
    const b = crypto.getRandomValues(new Uint8Array(4));
    const n = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0; // [0, 2^32)
    // Largest multiple of 10^6 below 2^32; values at/above it are rejected
    // so `n % 10^6` stays uniform (no modulo bias).
    if (n < 4294 * 1_000_000) return String(n % 1_000_000).padStart(6, "0");
  }
}

/** Hex SHA-256 of `salt || code` (design D2: per-row salt, server-side only). */
export async function hashCode(salt: string, code: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + code));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Random 128-bit per-row salt, hex. */
export function generateSalt(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export type RequestCodeResult =
  | { sent: true; code: string } // caller MUST dispatch this code, then delete it on failure
  | { sent: false }; // throttled, or a concurrent same-email request won the PK race

/**
 * Request a login code for an email: throttle check + atomic insert-or-replace
 * in ONE statement (design D4).
 *
 * `INSERT ... ON CONFLICT (email) DO UPDATE ... WHERE <throttle guards>`:
 * the guard and the write are one transaction, so concurrent same-email
 * requests settle on exactly one winner — D1 serializes writes, the loser's
 * conflict-update fails the 60s guard (the winner just set sent_at) and
 * changes 0 rows. Both suppressed outcomes (throttled, race-lost) return
 * `{sent:false}`; the route answers the same generic `{ok:true}` and sends
 * nothing, which is why they share one bucket.
 *
 * The code plaintext is returned ONLY to the caller that will dispatch it.
 */
export async function requestCode(
  env: Env,
  email: string,
  now = Date.now(),
): Promise<RequestCodeResult> {
  const code = generateLoginCode();
  const salt = generateSalt();
  const codeHash = await hashCode(salt, code);

  const res = await env.DB.prepare(
    `INSERT INTO login_codes
       (email, code_hash, salt, attempts, expires_at, sent_at,
        window_started_at, window_count, daily_started_at, daily_count)
     VALUES (?, ?, ?, 0, ?, ?, ?, 1, ?, 1)
     ON CONFLICT (email) DO UPDATE SET
       code_hash = excluded.code_hash,
       salt = excluded.salt,
       attempts = 0,
       expires_at = excluded.expires_at,
       sent_at = excluded.sent_at,
       window_started_at = CASE
         WHEN ? - login_codes.window_started_at >= ? THEN ?
         ELSE login_codes.window_started_at END,
       window_count = CASE
         WHEN ? - login_codes.window_started_at >= ? THEN 1
         ELSE login_codes.window_count + 1 END,
       daily_started_at = CASE
         WHEN ? - login_codes.daily_started_at >= ? THEN ?
         ELSE login_codes.daily_started_at END,
       daily_count = CASE
         WHEN ? - login_codes.daily_started_at >= ? THEN 1
         ELSE login_codes.daily_count + 1 END
     WHERE
       ? - login_codes.sent_at >= ?
       AND (CASE WHEN ? - login_codes.window_started_at >= ?
             THEN 0 ELSE login_codes.window_count END) < ?
       AND (CASE WHEN ? - login_codes.daily_started_at >= ?
             THEN 0 ELSE login_codes.daily_count END) < ?`,
  )
    .bind(
      email,
      codeHash,
      salt,
      now + CODE_TTL_MS,
      now,
      now,
      now, // insert values
      now,
      WINDOW_MS,
      now, // window_started_at CASE
      now,
      WINDOW_MS, // window_count CASE
      now,
      DAILY_MS,
      now, // daily_started_at CASE
      now,
      DAILY_MS, // daily_count CASE
      now,
      RESEND_COOLDOWN_MS, // WHERE: 60s cooldown
      now,
      WINDOW_MS,
      WINDOW_LIMIT, // WHERE: 5/hour
      now,
      DAILY_MS,
      DAILY_LIMIT, // WHERE: 10/day
    )
    .run();

  return res.meta.changes > 0 ? { sent: true, code } : { sent: false };
}

/** Delete a stored code row (dispatch-failure cleanup, design D5). */
export async function deleteCode(env: Env, email: string): Promise<void> {
  await env.DB.prepare("DELETE FROM login_codes WHERE email = ?").bind(email).run();
}

/**
 * Verify a code for an email. Boolean only — the route maps every failure to
 * the same generic error (spec: "Login code verification and session
 * creation"). Two atomic statements (design D1):
 *
 *  1. Success-delete: `DELETE ... WHERE email = ? AND code_hash = ? AND
 *     expires_at > now AND attempts < 5` — one atomic transition; a changed
 *     row means right code, unexpired, budget remaining. The consumed code
 *     is gone, so it can never verify twice.
 *  2. Wrong-code increment: `UPDATE ... SET attempts = attempts + 1 WHERE
 *     email = ? AND attempts < 5` — guard and increment share one statement,
 *     so the cap cannot be raced past. Only reached when the delete changed
 *     nothing, i.e. a wrong (or expired/exhausted) code against a live row;
 *     unknown email (no salt row) never gets here, so failures other than a
 *     wrong code burn no attempts (spec: "MUST NOT invalidate the remaining
 *     attempts of a valid code").
 */
export async function verifyCode(
  env: Env,
  email: string,
  code: string,
  now = Date.now(),
): Promise<boolean> {
  const saltRow = await env.DB.prepare("SELECT salt FROM login_codes WHERE email = ?")
    .bind(email)
    .first<{ salt: string }>();
  if (!saltRow) return false;

  const codeHash = await hashCode(saltRow.salt, code);
  const del = await env.DB.prepare(
    `DELETE FROM login_codes
     WHERE email = ? AND code_hash = ? AND expires_at > ? AND attempts < ?`,
  )
    .bind(email, codeHash, now, MAX_ATTEMPTS)
    .run();
  if (del.meta.changes > 0) return true;

  await env.DB.prepare(
    "UPDATE login_codes SET attempts = attempts + 1 WHERE email = ? AND attempts < ?",
  )
    .bind(email, MAX_ATTEMPTS)
    .run();
  return false;
}
