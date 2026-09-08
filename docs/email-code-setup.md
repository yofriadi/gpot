# Email-Code Login — Setup & Operations Runbook

Operational guide for the two-step email login (OpenSpec change `add-email-code-login`): a one-time 6-digit code is emailed via **Resend** and verified before any session is created. Covers domain verification (SPF/DKIM), the API key secret, sender choice, smoke testing, and the break-glass admin path.

**Flow:** `POST /api/auth/login/request-code` (email → generic `{ok:true}`; code emailed if the account exists) → `POST /api/auth/login/verify` (email + code → session + cookie, same response shape as the previous one-step login).

---

## 1. Resend account + domain verification (one-time)

Login codes are sent through the Resend API from the Worker (`src/email-transport.ts`). Cloudflare's native `send_email` binding cannot deliver to arbitrary customer inboxes (verified destinations only), hence the third-party API.

1. Create a Resend account (free tier: 100 emails/day, 3,000/month — ~30× expected volume).
2. In the Resend dashboard, add a **domain**: `gpot.web.id`.
3. Resend shows the DNS records to add — put them in the existing Cloudflare DNS zone for `gpot.web.id`:
   - **SPF** TXT record (Resend provides the exact value, e.g. `v=spf1 include:_spf.resend.com ~all` — if an SPF TXT already exists, merge includes rather than adding a second TXT record).
   - **DKIM** TXT/CNAME records (Resend-provided per-domain values).
   - (Optional but recommended) a **DMARC** TXT record at `_dmarc.gpot.web.id`, e.g. `v=DMARC1; p=none; rua=mailto:you@example` — start in monitor mode.
4. Wait for Resend's **Verified** state (usually minutes; DNS propagation can take up to a few hours).

> Why a verified apex domain: Resend's shared `onresend.com` subdomain works instantly but mails from a domain you don't control reputation-wise; codes are more likely to land in spam. The verified `gpot.web.id` sender maximizes inbox placement.

## 2. Store the API key (Worker secret — never in wrangler.toml or D1)

```sh
wrangler secret put RESEND_API_KEY
```

When creating the key in Resend, pick **Sending access**, not Full access: the
Worker only ever calls `POST /emails` (src/email-transport.ts) — it never
manages domains or retrieves/deletes anything — so the narrower scope is
sufficient and limits the blast radius if the secret ever leaks.

Read by `src/email-transport.ts` at dispatch time. If it's missing, login codes **fail closed**: request-code still answers `{ok:true}` (no information disclosure), the failure is logged at `error` severity (visible in `wrangler tail`), and no usable code is stored — nobody can log in until the key is set, but already-logged-in users (30-day sessions) are unaffected.

## 3. Sender address

The code sends from `login@gpot.web.id` (`RESEND_SENDER` in `src/email-transport.ts`). `noreply@gpot.web.id` is an equally valid cosmetic choice — either needs no extra DNS beyond the domain verification in §1. To change it, edit `RESEND_SENDER` and redeploy.

## 4. Transport selection (`EMAIL_TRANSPORT` var)

- **Production:** leave unset (or `"resend"`) — the default. An unknown value falls back to Resend with a startup warning.
- **`"test"` (never in production):** skips the provider and records sends in the `login_code_sends` D1 table. Used only by the automated suite (`wrangler.test.toml`); in production that table stays empty forever and `login_codes` never stores a plaintext code (only a salted SHA-256 hash).

## 5. Deploy + production smoke test

1. Apply the D1 migration (additive; rollback = drop `login_codes` / `login_code_sends`):
   ```sh
   pnpm run db:migrate:remote
   ```
2. Deploy (endpoints + two-step UI ship atomically):
   ```sh
   pnpm run deploy
   ```
3. Smoke test with a real inbox:
   - Open `https://gpot.web.id/login`, enter the admin email → **Send code**.
   - Expect the email within a minute; check spam if not (if it lands in spam persistently, revisit DMARC in §1).
   - Enter the 6-digit code → expect a redirect to the admin dashboard.
   - Log out, log in again (resend throttle: the resend button disables for 60s, matching the server).
4. Watch the first sends: `wrangler tail` — dispatch failures appear at `error` severity.

**Login code parameters (fixed in code):** 10-minute expiry · 5 verification attempts per code · 1 code per 60s, 5 per rolling hour, 10 per rolling day per email (also protects the Resend free-tier cap).

## 6. Break-glass: mint an admin session without email

If Resend is down (nobody can receive codes) and the admin session has expired:

1. Create the session KV entry directly (manually — no script exists for this; the steps below are the complete procedure):
   - Key: `session:<token>`, value: `{"user_id":<adminId>}`, 30-day TTL (`src/sessions.ts`).
   - Token shape: 43-char base64url from 32 random bytes (`crypto.getRandomValues`), e.g.
     `node -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url").replace(/=+$/,""))'`.
   - Set the entry with `wrangler kv key put --namespace-id <SESSIONS_ID> "session:<token>" '{"user_id":<adminId>}' --ttl 2592000`.
   - In the browser, set the cookie `gpot_session=<token>` on `gpot.web.id` (document.cookie or devtools), then open the app.
2. Fix Resend (rotate the key per §2, check domain verification per §1) — no data migration is involved.
3. Rollback, if ever needed: redeploy the previous version; the `login_codes` table is inert without the new code.
