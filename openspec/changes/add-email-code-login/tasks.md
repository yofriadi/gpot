## 1. D1 schema

- [x] 1.1 Add tables to `src/db/schema.ts`: `login_codes` (`email` PK, `code_hash`, `salt`, `attempts`, `expires_at`, `sent_at`, `window_started_at`, `window_count`, `daily_started_at`, `daily_count`) and `login_code_sends` (`email`, `code`, `sent_at` — test transport's send-record; empty forever in production, never carries a plaintext column onto `login_codes`)
- [x] 1.2 Create and apply the D1 migration (additive only; no changes to existing tables; `login_code_sends` DDL ships here because test D1 is built solely from `migrations/`)

## 2. Code core (`src/login-codes.ts`)

- [x] 2.1 Code generation: crypto-random 6-digit numeric code; per-row salt; `code_hash = SHA-256(salt || code)`
- [x] 2.2 `requestCode(env, email)`: throttle checks (60s resend, 5/hour window, 10/day window) + atomic insert-or-replace via PK race (loser responds ok without sending); returns code plaintext only to the caller that will dispatch it
- [x] 2.3 `verifyCode(env, email, code)`: atomic wrong-code increment (`attempts < 5` guard) and atomic success-delete (`DELETE ... WHERE code_hash = ? AND expires_at > now AND attempts < 5`); boolean result only
- [x] 2.4 Unit tests for throttle math (60s/5-per-hour/10-per-day windows), attempt-cap racing, expiry, and replacement invalidation

## 3. Email transport

- [x] 3.1 Transport contract + Resend implementation (`sendLoginCode`): `fetch` to Resend API, `RESEND_API_KEY` from secrets, sender on `gpot.web.id`, throw on non-2xx
- [x] 3.2 Test transport: no-op external call; records each send as a row in `login_code_sends` (test-only write path gated on `EMAIL_TRANSPORT=test`); helper reads the latest send for an email via `env.DB`
- [x] 3.3 Transport selection by `EMAIL_TRANSPORT` var; add var to `src/types.ts` Env, `wrangler.test.toml` (`test`), document production value in `wrangler.toml` comments
- [x] 3.4 Fail-closed, insert-first wiring: insert the code row atomically first (drives D4's PK race), then dispatch; on dispatch failure delete the row (no usable code stored, throttle counters rolled back); log provider failures at error severity; request-code still returns `{ok:true}`

## 4. API endpoints (`src/routes/auth.ts`)

- [x] 4.1 Replace `POST /login` with `POST /login/request-code` (generic `{ok:true}`, malformed-email generic error logged server-side)
- [x] 4.2 Add `POST /login/verify` (generic 401 on every failure; on success create session via existing `createSession` + cookie, return current login response shape)
- [x] 4.3 Update `src/sessions.ts` accepted-risk comment (D3 note) — risk is closed
- [x] 4.4 API tests: enumeration parity (unknown vs existing email identical `{ok:true}`), wrong code (attempts budget, correct code still works after a wrong one), expired code, exhausted attempts, throttle behavior, verify-creates-session parity with old login, dispatch-failure cleanup (failed send leaves no verifiable code row)

## 5. Login UI

- [x] 5.1 Two-step `LoginPage`: email step → code step (6-digit input, paste-friendly), "check your email" state, resend timer (60s), back link
- [x] 5.2 Update `src/app/api.ts`: `requestLoginCode` + `verifyLoginCode` replacing `login`; remove dead one-step login client code

## 6. Config, tests, deploy

- [x] 6.1 Migrate login helpers in `test/api.test.ts`, `test/billing-api.test.ts`, and `test/billing.test.ts` (raw one-step `SELF.fetch` logins) to the two-step helper reading the code from the test transport's D1 send-record; `test/upgrade.test.ts` has no login usage — no change
- [x] 6.2 Full suite green (`pnpm test`), lint/typecheck clean
- [x] 6.3 Setup runbook section in `docs/`: Resend domain verification (SPF/DKIM in `gpot.web.id` zone), `wrangler secret put RESEND_API_KEY`, sender address choice, smoke-test procedure, break-glass admin session mint
- [x] 6.4 Update `README.md` Notes: remove the "email-only login until the email+code rework" line (this change is that rework)
- [x] 6.5 Deploy and production smoke test (real email → code → login → logout)
