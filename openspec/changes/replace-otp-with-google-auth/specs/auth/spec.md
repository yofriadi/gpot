## RENAMED Requirements

- FROM: `### Requirement: Admin-provisioned accounts only`
- TO: `### Requirement: Account provisioning and self-signup`
- FROM: `### Requirement: Email code login`
- TO: `### Requirement: Google OAuth login`

## MODIFIED Requirements

### Requirement: Account provisioning and self-signup

The system SHALL provision customer accounts automatically on first verified Google OAuth login when no user matches the Google subject (`google_sub`) or verified email, SHALL bind `google_sub` to matching unlinked pre-provisioned accounts on first login, and SHALL resolve subsequent logins by `google_sub` first while preserving stored `email`, `name`, and `role`. If an email matches an account already bound to a different `google_sub`, or if a login's `google_sub` matches one user while its verified `email` matches a different user, the system MUST fail closed. The admin SHALL remain able to pre-create customer accounts by email, and the seeded admin account MUST be created by an operational script.

#### Scenario: First-time Google user self-signs up as customer

- **WHEN** a user completes Google OAuth login with a `sub` and verified email that do not exist in `users`
- **THEN** the system creates a `users` row with `role = 'customer'` and `google_sub = sub`, records a `user.create` audit entry with the new customer as actor and `source: "google_oauth"`, and creates a session for that customer

#### Scenario: Concurrent first-time Google logins for the same user

- **WHEN** two concurrent Google OAuth callbacks complete for the same new `sub` and verified email
- **THEN** both callbacks succeed and issue sessions, while the system creates only one `users` row and one `user.create` audit entry

#### Scenario: Pre-created or seeded account links google_sub on first login

- **WHEN** a user completes Google OAuth login with a verified email matching an existing `users` row whose `google_sub` is NULL (including two concurrent callbacks for the same account and `sub`)
- **THEN** the system binds `google_sub` to that row, preserves its stored role and display name, issues valid sessions, and creates no duplicate row or `user.create` audit entry

#### Scenario: Subject conflict rejected fail-closed

- **WHEN** a Google OAuth login (sequential or concurrent, including two simultaneous callbacks with different `sub` values for the same unlinked email) presents a verified email whose account is or becomes bound to a different `google_sub`, OR presents a `google_sub` belonging to one user alongside a verified `email` belonging to a different user
- **THEN** at most one `sub` binds (on concurrent unlinked race), the conflicting login is rejected, creates no session, and redirects to `/login?error=auth_failed`

#### Scenario: Returning user matched by immutable google_sub

- **WHEN** a previously linked user completes Google OAuth login with a matching `google_sub` (even if their Google email claim changed to an address not owned by another user)
- **THEN** the system resolves the existing account by `google_sub` with its stored `email`, `name`, and `role` unchanged

#### Scenario: Admin account seeding

- **WHEN** the operator runs the seed script against a fresh database
- **THEN** an admin account with role `admin` and `google_sub = NULL` exists and can sign in via Google OAuth

### Requirement: Google OAuth login

The system SHALL authenticate users via Google OAuth 2.0 Authorization Code + PKCE (`GET /api/auth/google` and `GET /api/auth/google/callback`) bypassing pre-route session resolution, wrapping the entire OAuth handler lifecycle so unexpected errors never leak JSON 500 responses, using a validated `APP_ORIGIN`, an `HttpOnly` CSRF `state` cookie, strict single-value query/cookie parameter validation, a bounded token-exchange timeout, and a validated Google ID token (`alg`, `iss`, `aud`, `exp`, `iat`, `sub`, `email`, `email_verified: true`) received directly from Google's pinned HTTPS token endpoint. The callback MUST clear the browser's state cookie and redirect to `/login?error=access_denied` on state-valid user cancellation (only when `error=access_denied` appears once without `code`) or `/login?error=auth_failed` on any other OAuth, configuration, duplicate/conflicting parameter, claim, conflict, D1, KV, unexpected exception, or replayed-code failure without creating a session. On `/login`, an absent `error` parameter MUST render no alert, `error=access_denied` MUST display `"Google sign-in was cancelled. Try again whenever you're ready."`, and `error=auth_failed`, an empty `error` (`?error=`), repeated `error` values (`?error=auth_failed&error=access_denied`), or any unknown `error` value MUST display `"Unable to sign in with Google. Please try again."` without echoing raw query input.

#### Scenario: Start Google OAuth redirect

- **WHEN** a browser requests `GET /api/auth/google` with valid `APP_ORIGIN` and sign-in OAuth credentials configured
- **THEN** the system sets an `HttpOnly` OAuth state/PKCE cookie (`Secure` when `APP_ORIGIN` is `https://`) and redirects to Google's authorization endpoint with `response_type=code`, `scope=openid email profile`, `state`, `code_challenge`, `code_challenge_method=S256`, and `redirect_uri` pinned to `APP_ORIGIN`

#### Scenario: Missing or invalid APP_ORIGIN fails closed

- **WHEN** `APP_ORIGIN` is missing, malformed, path-bearing, or non-local HTTP on `GET /api/auth/google` or `GET /api/auth/google/callback`
- **THEN** the system performs no OAuth token exchange, creates no session or user, clears any OAuth state cookie on callback, and redirects to `/login?error=auth_failed`

#### Scenario: Valid callback creates session and routes by role

- **WHEN** Google redirects to `GET /api/auth/google/callback` with a matching `state` and valid authorization `code` whose directly exchanged ID token has valid `alg`, `iss`, `aud`, `exp`, `iat`, `sub`, and verified `email`
- **THEN** the system clears the OAuth state cookie, creates a KV session and `gpot_session` cookie (`HttpOnly`, `SameSite=Lax`, `Path=/`, 30-day `Max-Age`, `Secure` when `APP_ORIGIN` is `https://`), and redirects to `/admin` for an admin user or `/dashboard` for a customer

#### Scenario: Existing session failure does not isolate or break OAuth endpoints

- **WHEN** a browser carrying an existing `gpot_session` cookie hits `GET /api/auth/google` or `GET /api/auth/google/callback` while KV session lookup fails
- **THEN** pre-route session middleware does not intercept the request with a JSON 500; `GET /api/auth/google` proceeds normally to redirect to Google, and `GET /api/auth/google/callback` completes or fails closed with `302 /login?error=auth_failed` and cleared state cookie

#### Scenario: User cancels Google consent

- **WHEN** Google redirects to `GET /api/auth/google/callback` with a matching single `state`, a single `error=access_denied`, and no `code` parameter
- **THEN** the system clears the OAuth state cookie, makes no token exchange or D1/KV writes, creates no session, and redirects to `/login?error=access_denied`

#### Scenario: Replayed callback fails closed without D1 or session writes

- **WHEN** a client replays a previously completed callback's exact `Cookie` and `code` (hitting Google's single-use code rejection `invalid_grant`) or replays without the cleared state cookie
- **THEN** the system creates no D1 user/audit row and no new session, clears the state cookie, and redirects to `/login?error=auth_failed`

#### Scenario: Mismatched state, duplicate parameters, invalid ID token, or storage failure rejected

- **WHEN** `GET /api/auth/google/callback` receives a missing/mismatched/malformed/duplicate `state` (in cookie or query string), duplicate `error` or `code` parameters, both `error` and `code`, empty parameters, a non-cancellation OAuth error, a failed or timed-out token exchange, an invalid or unverified ID token, or a D1/KV error
- **THEN** the system clears the OAuth state cookie, sets no `gpot_session` cookie, and redirects to `/login?error=auth_failed`

#### Scenario: Legacy email-code and unmounted signup endpoints return 404

- **WHEN** any client calls `POST /api/auth/login/request-code`, `POST /api/auth/login/verify`, or same-origin/GET unmounted `/api/signup` paths (after removing the `/api/*` `RESERVED_SEGMENTS` middleware in favor of `notFoundHandler`, while cross-site mutations are rejected at 403 by `originValidation`)
- **THEN** the system returns 404

### Requirement: Session management

The system SHALL issue sessions as 256-bit random tokens stored server-side (KV, 30-day TTL `2592000` seconds) carrying the user id, delivered in a cookie (`gpot_session`) with `HttpOnly; SameSite=Lax; Path=/`, `Max-Age` equal to the TTL, and `Secure` set when the validated `APP_ORIGIN` is `https://` (changing the prior unconditional `Secure` requirement so local `http://localhost` / `http://127.0.0.1` origins remain functional over HTTP while production HTTPS always sets `Secure`). Sessions MUST be non-rolling (no session-store writes on authenticated requests). Logging out MUST delete the KV session entry and clear the cookie with matching attributes.

#### Scenario: Authenticated request

- **WHEN** a request carries a valid, unexpired session cookie
- **THEN** the system resolves the user identity and role and performs no session-store write

#### Scenario: Expired or unknown session

- **WHEN** a request carries an unknown or expired session token
- **THEN** the request is treated as unauthenticated (401 on API routes)

#### Scenario: Logout

- **WHEN** an authenticated user logs out via `POST /api/auth/logout`
- **THEN** the server-side session entry is deleted and the `gpot_session` cookie is cleared with matching attributes
