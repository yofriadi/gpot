/**
 * Two-step login helper for HTTP-level tests (openspec add-email-code-login
 * task 6.1 / design D7).
 *
 * The test config pins EMAIL_TRANSPORT="test", so requesting a code never
 * calls Resend: the test transport records the send in the `login_code_sends`
 * D1 table, and this helper reads the latest plaintext code for the email
 * from the shared test D1 (SELF and the test file are separate Workers
 * under vitest-pool-workers, so D1 is the only shared source of truth).
 */

import { expect } from "vitest";
import { SELF } from "./env";
import { env } from "cloudflare:test";
import { latestTestSend } from "../src/email-transport";

const ORIGIN = { "Content-Type": "application/json", Origin: "http://localhost" };

/**
 * Clear any stored code row so the next request is throttle-clean. Tests
 * share real wall-clock time within one file; without this, a prior test's
 * row would suppress the re-request for 60s and the verify step would go
 * stale (401).
 */
export async function clearLoginCodes(email: string): Promise<void> {
  await env.DB.prepare("DELETE FROM login_codes WHERE email = ?").bind(email).run();
}

/** Request a login code via the API (test transport records it in D1). */
export async function requestLoginCode(email: string): Promise<void> {
  const res = await SELF.fetch("http://localhost/api/auth/login/request-code", {
    method: "POST",
    headers: ORIGIN,
    body: JSON.stringify({ email }),
  });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
}

/** Latest code the test transport recorded for this email. */
export async function latestLoginCode(email: string): Promise<string> {
  const row = await latestTestSend(env as never, email);
  expect(row, `no login_code_sends row for ${email}`).toBeTruthy();
  return row!.code;
}

/**
 * Full two-step login: request-code → read the recorded code → verify.
 * Returns the session cookie (the tests only consume the cookie).
 */
export async function loginViaApi(email: string): Promise<string> {
  await clearLoginCodes(email);
  await requestLoginCode(email);
  const code = await latestLoginCode(email);
  const res = await SELF.fetch("http://localhost/api/auth/login/verify", {
    method: "POST",
    headers: ORIGIN,
    body: JSON.stringify({ email, code }),
  });
  expect(res.status, `verify login for ${email}`).toBe(200);
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  expect(cookie, "verify set no session cookie").toBeTruthy();
  return cookie!;
}
