## REMOVED Requirements

### Requirement: Login code request

**Reason**: Replaced by Google OAuth 2.0 authentication (`GET /api/auth/google`), eliminating one-time email codes.
**Migration**: Initiate sign-in or sign-up by navigating to `GET /api/auth/google`.

### Requirement: Login code verification and session creation

**Reason**: Replaced by Google OAuth 2.0 callback verification (`GET /api/auth/google/callback`).
**Migration**: Complete authentication through `GET /api/auth/google/callback`, which issues the same `gpot_session` cookie and KV session.

### Requirement: Code storage and secrecy

**Reason**: One-time login codes are no longer generated or verified; `login_codes` and `login_code_sends` D1 tables are dropped.
**Migration**: Apply the D1 migration dropping `login_codes` and `login_code_sends`.

### Requirement: Email delivery transport

**Reason**: Login no longer dispatches emails via Resend; `src/email-transport.ts`, `RESEND_API_KEY`, and `EMAIL_TRANSPORT` are removed.
**Migration**: Remove `RESEND_API_KEY` and `EMAIL_TRANSPORT` from Worker secrets/vars and configure Google OAuth redirect URI `/api/auth/google/callback`.
