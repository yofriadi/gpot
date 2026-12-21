#!/usr/bin/env node
/**
 * Captures a Google OAuth refresh token (drive.readonly) for LOCAL DEV and
 * writes it into .dev.vars (GOOGLE_REFRESH_TOKEN), never printing the token.
 *
 * Uses prompt=consent + access_type=offline, so Google issues a NEW refresh
 * token WITHOUT revoking existing ones — the production token (a cf Worker
 * secret) keeps working. Both tokens coexist until revoked (Google allows
 * up to ~50 live tokens per account per client).
 *
 * One-time prerequisite: register the redirect URI on the OAuth client —
 *   Google Cloud console → APIs & Services → Credentials → this Web client
 *   → Authorized redirect URIs → add:  http://localhost:8765/oauth2callback
 *
 * Run:  pnpm exec node scripts/capture-refresh-token.mjs
 * (Google CLIENT_ID / CLIENT_SECRET come from .dev.vars or the
 * client_secret_*.json file in the repo root.)
 */
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";

const ROOT = new URL("..", import.meta.url).pathname;
const DEV_VARS = join(ROOT, ".dev.vars");
const PORT = 8765;
const REDIRECT_URI = `http://localhost:${PORT}/oauth2callback`;
const SCOPE = "https://www.googleapis.com/auth/drive.readonly";

// --- resolve client id/secret from .dev.vars, else the downloaded JSON ----
let clientId, clientSecret;
const devVars = existsSync(DEV_VARS) ? readFileSync(DEV_VARS, "utf8") : "";
const fromVars = (k) => devVars.match(new RegExp(`^${k}=(.+)$`, "m"))?.[1].trim();
clientId = fromVars("GOOGLE_CLIENT_ID");
clientSecret = fromVars("GOOGLE_CLIENT_SECRET");
if (!clientId || !clientSecret) {
  const jsonFile = readdirSync(ROOT).find((f) => f.startsWith("client_secret_") && f.endsWith(".json"));
  if (!jsonFile) {
    console.error("No GOOGLE_CLIENT_ID/SECRET in .dev.vars and no client_secret_*.json found.");
    process.exit(1);
  }
  const c = JSON.parse(readFileSync(join(ROOT, jsonFile), "utf8")).web;
  clientId ??= c.client_id;
  clientSecret ??= c.client_secret;
}

// --- 1. consent URL --------------------------------------------------------
const authorize = new URL("https://accounts.google.com/o/oauth2/v2/auth");
authorize.searchParams.set("client_id", clientId);
authorize.searchParams.set("redirect_uri", REDIRECT_URI);
authorize.searchParams.set("response_type", "code");
authorize.searchParams.set("scope", SCOPE);
authorize.searchParams.set("access_type", "offline");
authorize.searchParams.set("prompt", "consent"); // fresh token without revoking existing ones
const url = authorize.toString();

console.log("\nOpening Google consent page. If no browser opens, paste this URL:");
console.log(`\n  ${url}\n`);
console.log("Waiting for the redirect on http://localhost:8765 …");
try {
  spawn("open", [url], { stdio: "ignore" });
} catch {
  /* manual open is fine */
}

// --- 2. localhost redirect receiver ---------------------------------------
const code = await new Promise((resolve, reject) => {
  const server = createServer(async (req, res) => {
    const u = new URL(req.url, REDIRECT_URI);
    const html = (title, body) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<title>${title}</title><body style="font-family:sans-serif;padding:3rem"><h1>${title}</h1><p>${body}</p></body>`);
    };
    if (u.searchParams.get("error")) {
      html("Capture failed", `Google returned: ${u.searchParams.get("error")} — ${u.searchParams.get("error_description") ?? ""}`);
      reject(new Error(u.searchParams.get("error")));
      return;
    }
    html("Token captured", "GOOGLE_REFRESH_TOKEN was written to .dev.vars — you can close this tab.");
    resolve(u.searchParams.get("code"));
    server.close();
  });
  server.on("error", (e) => reject(new Error(`cannot listen on :${PORT} — ${e.message}`)));
  server.listen(PORT, "localhost");
});

// --- 3. exchange the code for tokens --------------------------------------
const body = new URLSearchParams({
  code,
  client_id: clientId,
  client_secret: clientSecret,
  redirect_uri: REDIRECT_URI,
  grant_type: "authorization_code",
});
const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body,
});
const tokens = await tokenRes.json();
if (!tokenRes.ok) {
  console.error("Token exchange failed:", tokenRes.status, tokens.error, tokens.error_description);
  process.exit(1);
}
if (!tokens.refresh_token) {
  console.error("No refresh_token in the response — Google only issues one with prompt=consent.");
  process.exit(1);
}

// --- 4. write .dev.vars (token value never printed) ------------------------
const line = `GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}`;
const re = /^GOOGLE_REFRESH_TOKEN=.*$/m;
const next = re.test(devVars) ? devVars.replace(re, line) : `${devVars.trimEnd()}\n${line}\n`;
writeFileSync(DEV_VARS, next);
console.log("\nDone: GOOGLE_REFRESH_TOKEN written to .dev.vars (value not shown).");
console.log("Restart the dev server so it picks up the new secrets.");
