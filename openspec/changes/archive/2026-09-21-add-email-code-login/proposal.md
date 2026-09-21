## Why

Email-only login is a recorded, accepted risk (design D3 of the auth rework note in `src/sessions.ts`): knowing any user's email is enough to open their session — no proof of email ownership, no second factor. The auth spec codifies this gap ("The system MUST NOT verify that the requester owns the email"). This change closes that hole with the smallest possible rework: a 6-digit one-time login code delivered to the user's email, verified before a session is created.

## What Changes

- **BREAKING**: `POST /api/auth/login` (email → session in one step) is replaced by a two-step flow:
  - `POST /api/auth/login/request-code` — email → generic `{ok:true}` response regardless of whether the account exists; if it exists, a 6-digit code is emailed via Resend
  - `POST /api/auth/login/verify` — email + code → session (existing cookie/session mechanics unchanged)
- Login codes are stored in D1 (new `login_codes` table, hashed at rest, keyed by email) — not KV, because the attempt counter must be transactional (KV's eventual consistency leaks attempts through stale reads)
- Code lifecycle: 10-minute expiry, 5 verification attempts max, one active code per email, request throttles (1 code/min, 5/hr, 10/day per email) — throttles also protect the Resend free-tier daily cap
- `POST /api/auth/logout` and `GET /api/auth/me` are unchanged
- The reserved-segment 404 for signup/register stays untouched; still no self-signup
- Login UI becomes a two-step form (email → code)
- Out of scope: audit-log entries for code send/verify, Turnstile, magic links, any signup flow

## Capabilities

### New Capabilities

- `email-code-login`: The request → email → verify flow: code generation, delivery via Resend, storage in D1, expiry/attempt/throttle limits, and the generic responses that preserve the no-enumeration guarantee

### Modified Capabilities

- `auth`: The "Email-only login" requirement is renamed to "Email code login" — a session now requires proof of email ownership (possession of the code); the "no second factor" scenario is inverted (the emailed code IS the factor). All other auth requirements (admin-provisioned accounts, session management, identity endpoint, RBAC, origin protection) are unchanged

## Impact

- **Code**: `src/routes/auth.ts` (new endpoints), `src/sessions.ts` (remove accepted-risk comment; new `src/login-codes.ts` module), `src/db/schema.ts` + a D1 migration (`login_codes` table; `login_code_sends` test-send-record table, empty in production), `src/types.ts` (Env gains `RESEND_API_KEY`, transport-mode var), `src/app/api.ts` + `src/app/pages/LoginPage.tsx` (two-step UI), `wrangler.toml` / `wrangler.test.toml`
- **Tests**: login helpers in `test/api.test.ts`, `test/billing-api.test.ts`, and `test/billing.test.ts` (raw one-step logins) become two-step; the test transport records sends in D1 (test-only write), which tests read directly — Resend is never called; test config gains `EMAIL_TRANSPORT=test`
- **Dependencies**: Resend free tier (3,000/mo, 100/day — ~30× expected volume); one new Worker secret `RESEND_API_KEY`; SPF/DKIM DNS records in the `gpot.web.id` Cloudflare zone
- **Ops**: missing/failing `RESEND_API_KEY` fails closed (insert-first, delete-on-failure: generic `{ok:true}`, loud log, no usable code stored)
- **Spec**: `openspec/specs/auth/spec.md` "Email-only login" requirement is renamed to "Email code login" and rewritten at apply time
