/**
 * Admin OAuth for Drive inspection (billing spec: "Drive metadata inspection").
 *
 * The admin's Google account refresh token is stored as a Worker secret
 * (never in D1); access tokens are minted with the drive.readonly scope and
 * cached in-memory (module scope — survives across invocations that share an
 * isolate until ~1 minute before expiry). The runbook documents consent,
 * refresh-token capture, and rotation (docs/billing-runbook.md).
 */

import type { Env } from "../types";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
// Refresh well before expiry so a token never dies mid-page.
const EXPIRY_SKEW_MS = 60_000;

export class OAuthTokenRejected extends Error {
  constructor(public readonly detail: string) {
    super(`OAuth token rejected: ${detail}`);
    this.name = "OAuthTokenRejected";
  }
}

interface TokenCache {
  accessToken: string;
  expiresAtMs: number;
}

// In-memory cache (per isolate); "per run" caching as per design D1.
let cache: TokenCache | null = null;

export function oauthConfigured(env: Env): boolean {
  if (env.DEV_MOCK_DRIVE === "1") return true;
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN);
}

/** Mint (or reuse) a drive.readonly access token from the refresh token. */
export async function getAccessToken(env: Env, onSubrequest?: () => void): Promise<string> {
  if (cache && cache.expiresAtMs > Date.now() + EXPIRY_SKEW_MS) {
    return cache.accessToken;
  }
  if (env.DEV_MOCK_DRIVE === "1") return "dev-mock-access-token";
  if (!oauthConfigured(env)) {
    throw new OAuthTokenRejected(
      "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN secrets are not set",
    );
  }
  onSubrequest?.();
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: env.GOOGLE_REFRESH_TOKEN!,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      scope: DRIVE_READONLY_SCOPE,
    }),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    if (res.status === 429 || res.status >= 500) {
      throw new Error(`OAuth token endpoint temporarily unavailable (${res.status})`);
    }
    throw new OAuthTokenRejected(`token endpoint ${res.status}: ${detail}`);
  }
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new OAuthTokenRejected("no access_token in token response");
  cache = {
    accessToken: json.access_token,
    expiresAtMs: Date.now() + (json.expires_in ?? 3600) * 1000,
  };
  return cache.accessToken;
}

/** Test-only hook: drop the module-level token cache. */
export function resetTokenCacheForTest(): void {
  cache = null;
}
