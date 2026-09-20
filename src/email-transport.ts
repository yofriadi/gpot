/**
 * Login-code email transport (openspec add-email-code-login design D5/D7).
 *
 * Contract: `sendLoginCode(env, email, code)` — dispatches the code or
 * Two implementations selected by the `EMAIL_TRANSPORT` var:
 *
 *  - "resend" (production default): POST to the Resend API with the
 *    secret-held RESEND_API_KEY; throws on missing key or non-2xx.
 *  - "console" (local dev): no external call, no write. Logs the code to
 *    the terminal (vite dev / wrangler tail) so manual phone-through-
 *    tunnel testing needs no D1 query and no inbox.
 *  - "test": no external call. Records each send as a row in the
 *    `login_code_sends` D1 table so the suite can read "what the user would
 *    have received" from the shared test D1 (design D7: SELF and the test
 *    file are separate Workers under vitest-pool-workers, so in-memory
 *    module state written inside SELF is invisible to tests — D1 is the
 *    single source of truth). Writes only happen in this test mode, so the
 *    table stays empty forever in production.
 *
 *
 * Failure handling is fail-closed (design D5): the caller inserts the code
 * row first, then dispatches, and deletes the row if dispatch throws — a
 * user can never verify against a code that was never delivered.
 */

import type { Env } from "./types";

/** Transport contract. Throws on any delivery failure. */
export type LoginCodeTransport = (env: Env, email: string, code: string) => Promise<void>;

/** Sender on the application domain (Resend requires a verified domain). */
export const RESEND_SENDER = "login@gpot.web.id";

/** Resend production transport: one fetch, secret-held key, throw on non-2xx. */
export const resendTransport: LoginCodeTransport = async (env, email, code) => {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) {
    throw new Error(
      "[email] RESEND_API_KEY is not configured (wrangler secret put RESEND_API_KEY)",
    );
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: RESEND_SENDER,
      to: [email],
      subject: "Your Photo Backup Portal sign-in code",
      text: [
        "Your sign-in code is:",
        "",
        `  ${code}`,
        "",
        "It expires in 10 minutes. If you did not request it, you can",
        "ignore this email — no one can sign in with your email alone.",
      ].join("\n"),
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`[email] Resend API ${res.status}: ${body.slice(0, 300)}`);
  }
};

/**
 * Console transport: local development only. Logs the code to the terminal
 * so `vite dev` + phone-through-tunnel testing needs no D1 round-trip.
 */
export const consoleTransport: LoginCodeTransport = async (_env, email, code) => {
  console.log(`[email] login code for ${email}: ${code} (expires in 10 min)`);
};

/**
 * Test transport: no external call. Records the send in D1 (test-only write
 * path; production never selects this transport).
 */
export const testTransport: LoginCodeTransport = async (env, email, code) => {
  await env.DB.prepare("INSERT INTO login_code_sends (email, code, sent_at) VALUES (?, ?, ?)")
    .bind(email, code, Date.now())
    .run();
};

/** Read the latest recorded send for an email (test helper, design D7). */
export async function latestTestSend(
  env: Env,
  email: string,
): Promise<{ code: string; sent_at: number } | null> {
  const row = await env.DB.prepare(
    "SELECT code, sent_at FROM login_code_sends WHERE email = ? ORDER BY id DESC LIMIT 1",
  )
    .bind(email)
    .first<{ code: string; sent_at: number }>();
  return row ?? null;
}

/**
 * Select the transport by the `EMAIL_TRANSPORT` var. Unset/unknown in
 * production resolves to Resend with a warning (design D5 says "startup
 * warning" — Workers have no startup hook, so this is the closest
 * approximation); the test config pins "test" so the suite never calls
 * Resend. The warn-once flag keeps the log to one line per isolate.
 */
let warnedUnknownTransport = false;

export function loginCodeTransport(env: Env): LoginCodeTransport {
  const mode = env.EMAIL_TRANSPORT;
  if (mode === "test") return testTransport;
  if (mode === "console") return consoleTransport;
  if (mode !== undefined && mode !== "resend" && !warnedUnknownTransport) {
    warnedUnknownTransport = true;
    console.warn(`[email] unknown EMAIL_TRANSPORT "${mode}"; falling back to resend`);
  }
  return resendTransport;
}
