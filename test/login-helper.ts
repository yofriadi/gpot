/**
 * Hermetic login helper for HTTP-level tests.
 *
 * Sign-in is Google OAuth 2.0 / OIDC now (openspec replace-otp-with-google-auth),
 * which cannot run inside the test suite without a real Google account. The
 * session mechanism is unchanged, so this helper resolves the user row directly
 * from the shared test D1 and mints the same KV session the callback would mint,
 * returning the `gpot_session` cookie. Every caller keeps the same
 * `loginViaApi(email)` signature.
 */

import { expect } from "vitest";
import { env } from "cloudflare:test";
import { createSession, SESSION_COOKIE } from "../src/sessions";
import type { Env, Role } from "../src/types";

/** Full API login: resolve the user row, create a KV session, return the cookie. */
export async function loginViaApi(email: string): Promise<string> {
  const row = await env.DB.prepare("SELECT id, email, name, role FROM users WHERE email = ?")
    .bind(email)
    .first<{ id: number; email: string; name: string; role: Role }>();
  expect(row, `no users row for ${email}`).toBeTruthy();

  const { token } = await createSession((env as unknown as Env).SESSIONS, {
    id: row!.id,
    email: row!.email,
    name: row!.name,
    role: row!.role,
  });
  return `${SESSION_COOKIE}=${token}`;
}
