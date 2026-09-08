## Context

The current login (`src/routes/auth.ts`) creates a session from an email alone — a recorded accepted risk (design D3 note in `src/sessions.ts`), with the explicit intention to replace it with an email+code flow. Sessions (KV, 30-day TTL, non-rolling), cookie mechanics, middleware, and RBAC are healthy and stay untouched. The deployment is a single Cloudflare Worker with D1 (users, links, billing) and a KV namespace, zone `gpot.web.id` on Cloudflare DNS. Accounts are admin-provisioned only; there is no signup anywhere (reserved segments 404).

Email sending constraint discovered during exploration: Cloudflare's native `send_email` binding / Email Service can only deliver to **verified destination addresses in the account** — it cannot send login codes to arbitrary customer inboxes. A third-party transactional email API is therefore required; the Worker calls it over `fetch`.

## Goals / Non-Goals

**Goals**
- Proof of email ownership required before any session is created
- No user enumeration (generic responses preserved end-to-end)
- Brute-force resistance: short-lived codes, hard attempt cap, request throttles
- Free-tier-friendly: provider choice (Resend, 100/day) sized ~30× above expected volume
- Minimal blast radius: sessions/cookie/middleware/RBAC untouched

**Non-Goals**
- Audit-log entries for code send/verify (explicitly deferred)
- Turnstile/CAPTCHA, magic links, passwords, WebAuthn, "remember this device"
- Signup/self-registration (still prohibited by spec)
- Changing session lifetime, cookie attributes, or role semantics

## Decisions

### D1. Codes live in D1, not KV

`login_codes` table keyed by email (one active code per email): `email` (PK), `code_hash`, `salt`, `attempts`, `expires_at`, `sent_at`, `window_started_at`, `window_count`, `daily_started_at`, `daily_count`.

- **Why not KV**: the attempt counter and the "one code per email" invariant need atomic compare-and-increment. KV is eventually consistent (up to 60s cross-colo propagation), so parallel verify attempts can each read a stale attempt count — the 5-attempt cap would be a soft cap, not a hard one. Brute-force protection is the entire point of this change; storing the counter where it races defeats it.
- **Why not KV + D1 hybrid**: two stores to reason about, two failure modes, no benefit. The throttle timestamps want the same transactional home as the counter.
- **Trade-off accepted**: no TTL auto-cleanup like KV. Mitigated by PK-on-email (rows overwrite; the table's max size is the number of distinct emails that ever requested a code) plus explicit deletes on verify/expiry paths.

Wrong-code verification is a single atomic statement: `UPDATE login_codes SET attempts = attempts + 1 WHERE email = ? AND attempts < 5` — the guard and increment are one transaction, so the cap cannot be raced past. If the row update succeeds, the code was wrong but budget remains; the correct code still verifies later. Verification success is `DELETE ... WHERE email = ? AND code_hash = ? AND expires_at > now AND attempts < 5` returning a changed row — a single atomic transition.

### D2. Hashing: SHA-256 with per-row salt

`code_hash = SHA-256(salt || code)`, salt generated per code row.

- Codes are 6 digits (10^6 space) and short-lived; they are rate-limited by the attempt cap, not by hash strength. bcrypt/Argon2 buys nothing here and costs CPU on the Workers free tier.
- Hashing exists so a D1 read leak / backup doesn't directly yield live codes, and so the test suite and any operator reading the DB can't trivially see them. Per-row salt prevents precomputing the whole 10^6 space against a dumped table.
- Comparison is by equality of hash (computed server-side), never plaintext match.

### D3. Endpoints: split request/verify, login stays generic

- `POST /api/auth/login/request-code` `{email}` → always `{ok:true}` for syntactically valid email (existing or not). Unknown email: no code stored, no email sent, no timing/shape difference beyond unavoidable provider latency (mitigated below).
- `POST /api/auth/login/verify` `{email, code}` → session (exact current login response shape) or the existing generic `401 {error:"Login failed"}`.
- The old single-step `POST /api/auth/login` is removed (**BREAKING**). No client besides our own SPA consumes it (no other consumers known), so the UI and this endpoint ship together.
- Origin validation already covers both new endpoints (mutating `/api/*` middleware).

**Enumeration-surface note**: request-code for an existing email performs a D1 write + Resend call (~100–500ms); for unknown email it's a single D1 read. To avoid a timing oracle, the handler for unknown emails performs a comparable no-op read pattern; perfect timing parity is not achievable without sending real emails to unknown addresses — accepted residual risk, same class as every magic-link system. The verify endpoint is constant-ish (single D1 transaction) either way.

### D4. Throttles: per-email, enforced in the same D1 row

- 1 code per 60s: a new request within 60s of `sent_at` is silently ignored (respond `{ok:true}`, no send, no store change).
- 5 codes per rolling hour: tracked by `window_started_at` + `window_count`, reset when the hour rolls. Beyond the fifth: no send, no store change.
- 10 codes per rolling day: tracked by `daily_started_at` + `daily_count`, reset when the day rolls. Beyond the tenth: no send, no store change.
- All three checks run inside the same transaction that would insert the new code, so a concurrent double-request races on the PK — exactly one wins, the loser sees the constraint error and responds `{ok:true}` without sending. No distributed locks needed.
- IP-level throttling is deliberately omitted (shared NATs punish legitimate users; per-email is the correct granularity for an admin-provisioned portal with a known user list). Worst-case abuse math: without the daily cap, 5/hour would allow 120 sends/day per email — a scripted abuser hammering one known email could exceed Resend's 100/day free-tier cap and fail logins closed for everyone. With the 10/day cap, worst case is 10 sends/day per existing email (unknown emails never send), so a single abuser cannot exhaust the shared quota; only a coordinated attack across ≥10 distinct known emails could, and each additional victim email is throttled independently.

### D5. Email delivery: Resend, fail-closed, secret-held key

- `RESEND_API_KEY` as a Worker secret (never in wrangler.toml/D1), sender `login@gpot.web.id` (or `noreply@`), domain verified via Resend's SPF/DKIM DNS records in the existing Cloudflare zone.
- Transport contract in code: `sendLoginCode(email, code): Promise<void>` with two implementations — Resend (production) and test (no-op external call; records the send as a D1 row, see D7). Selected by `EMAIL_TRANSPORT` var (`"resend" | "test"`); unset/unknown in production = `resend` with a startup warning; test config pins `test`.
- **Fail-closed, insert-first ordering**: the code row is inserted atomically first — that insert is what makes D4's PK race work (concurrent same-email requests settle on exactly one winner before any dispatch). If dispatch then fails (transport throws or the key is missing), the row is deleted so no usable code remains stored — a user can never verify against a code that was never delivered to their inbox. Request-code still responds `{ok:true}` (enumeration safety outranks operability signals) and the failure is logged at `error` severity with provider status. Deleting the failed row also rolls back its throttle-counter increments — the correct direction, because an API-level failure dispatched no email and burned no provider quota, so it should consume no throttle slot; the pathological timeout-but-actually-delivered case costs at most one extra email on the next request, which the 10/day-per-email headroom (real usage ≈ 2/day) absorbs.
- Free tier (3,000/mo, 100/day) is ~30× expected volume (sessions last 30 days; even 50 users × 2 logins/month ≈ 100/mo). Headroom exists to upgrade later without code changes (Resend scales by plan, the API doesn't change).

### D6. Code UX and login UI

- 6-digit numeric code (10^6 space; behind the 5-attempt cap, 10-min expiry, and request throttles, this is standard and sufficient — banking apps use the same shape).
- Two-step login form: step 1 email → "Check your email" state; step 2 code entry (6-digit input, paste-friendly, auto-submit on 6th digit optional), resend timer (disabled until 60s pass, matching the server throttle), back-to-email link.
- Login page stays a public route; no session required; `route-auth.ts` guards unchanged.

### D7. Test strategy: D1-recorded sends, test transport

- `wrangler.test.toml` gains `EMAIL_TRANSPORT = "test"` (var, not secret). Tests never call Resend.
- The test transport records each send as a row in a dedicated `login_code_sends` D1 table (`email`, `code`, `sent_at`), shipped in the same migration as `login_codes` — test D1 is built solely from `migrations/` (`vitest.config.ts` → `TEST_MIGRATIONS` → `test/setup.ts`), so the record store needs DDL there. In production the table stays empty forever: only the test transport writes it (gated on `EMAIL_TRANSPORT=test`), and `login_codes` never carries a plaintext column (the "stored only as a salted hash" requirement is untouched). The login-code helper requests a code, then reads the most recent recorded plaintext code for that email from D1 via `env.DB` (available from `cloudflare:test`, the pattern already used throughout `test/billing.test.ts`). D1 is shared between the `SELF` worker and the test file — under `vitest-pool-workers` they are separate Workers with separate module caches, so in-memory module state written inside `SELF.fetch` is invisible to the test file. The D1 send-record is the single source of truth for "what the user would have received."
- Existing suites migrate their one-step login helpers to the two-step helper: `test/api.test.ts` (helper + inline logins), `test/billing-api.test.ts` (helper), `test/billing.test.ts` (raw `SELF.fetch` logins at lines ~699 and ~890). `test/upgrade.test.ts` has no login references and needs no change. Assertions about generic errors carry over unchanged.

## Risks / Trade-offs

- [Codes arrive in spam / Resend IP reputation] → SPF/DKIM/DMARC records at setup; sender on the apex domain (not a subdomain of resend's); monitor first real sends; if persistent, Brevo (300/day) or MailerSend are drop-in swaps behind the same `sendLoginCode` contract.
- [Resend outage = nobody can log in] → fail-closed with loud logs (visible in `wrangler tail`); sessions are 30-day, so already-logged-in users are unaffected; break-glass path: admin runs the seed/CLI script locally to mint a session if ever needed (documented in runbook).
- [Timing oracle differentiates existing vs unknown emails on request-code] → partial mitigation (comparable read path); residual risk accepted and documented; not practically exploitable at this scale against the per-email throttles (60s/5-per-hour/10-per-day).
- [D1 as single point of failure for login] → already true for every existing flow (users, links, billing); no new dependency class.
- [Breaking change to `/api/auth/login`] → only consumer is our SPA (shipped atomically in the same deploy); external scripted users would see 404 — acceptable, documented in proposal.
- [Test transport leaks plaintext codes to tests via D1] → the send-record rows are written only by the test transport (gated on `EMAIL_TRANSPORT=test`); production never sets that value, so the Resend transport never writes plaintext. Rows are keyed by email and cleaned like any code row; the exposure equals "anyone with D1 read access in the test environment", which already holds for all test data.

## Migration Plan

1. DNS: add Resend SPF/DKIM records to `gpot.web.id` zone; verify domain in Resend dashboard.
2. Secrets/vars: `wrangler secret put RESEND_API_KEY`; decide sender address.
3. D1 migration: `login_codes` + `login_code_sends` tables (additive — no change to existing tables; rollback = drop tables).
4. Deploy Worker (new endpoints + UI together; single atomic deploy, Workers have no partial-rollout state).
5. Smoke test in production: real email → code → login.
6. Rollback: redeploy previous version; `login_codes` table is inert without the new code. No data migration to reverse.

## Open Questions

- None blocking. Sender address (`login@` vs `noreply@`) is cosmetic; picked during setup.
