## Context

Authentication currently uses a two-step email OTP flow (`openspec/changes/archive/2026-09-21-add-email-code-login`): the user enters an email on `/login`, the Worker stores a salted SHA-256 code in D1 (`login_codes`) and dispatches it via Resend (`src/email-transport.ts`), and `POST /api/auth/login/verify` checks the 6-digit code before creating a 30-day KV session (`src/sessions.ts`). Account creation is restricted to manual admin provisioning (`POST /api/users` and `scripts/seed.mjs`), with a middleware in `src/index.ts` returning `404` for any `/api/*` path containing `signup`, `register`, or `registration`.

Because gpot's workflow centers on Google accounts (sharing Google Drive source folders and receiving Google Photos shared albums), email OTP introduces unnecessary inbox wait time, spam-folder friction, Resend API key/domain operational overhead, and prevents new customers from signing up on their own. Meanwhile, the Worker already holds Google OAuth 2.0 Web Client credentials (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`) for admin-only Drive metadata inspection (`drive.readonly`, `src/billing/oauth.ts`).

## Goals / Non-Goals

**Goals:**
- Replace email OTP login with a unified Google OAuth 2.0 / OpenID Connect Authorization Code + PKCE flow (`GET /api/auth/google` and `GET /api/auth/google/callback`).
- Key returning users on Google's `sub` (`users.google_sub`) while supporting one-time email linking for pre-provisioned/seeded accounts, cross-account conflict rejection, and automatic customer self-signup on first verified Google sign-in.
- Place customer/admin sign-in Web Clients (`GOOGLE_AUTH_CLIENT_ID`, `GOOGLE_AUTH_CLIENT_SECRET`, requesting only `openid email profile`) in a **dedicated sign-in-only Google Cloud project** completely separate from the admin Drive-inspection project (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` with restricted `drive.readonly` scope).
- Remove all OTP code, D1 tables (`login_codes`, `login_code_sends`), Resend transport (`RESEND_API_KEY`, `EMAIL_TRANSPORT`), and the `/api/*` reserved-segment signup blocker.
- Preserve existing KV session tokens (`gpot_session`), `GET /api/auth/me`, `POST /api/auth/logout`, SSR session resolution (`src/app/server-auth.ts`), RBAC, and CSRF origin validation.
- Keep the dependency footprint at zero net-new npm packages (7-Rung Minimalism Ladder Rungs 1–4).

**Non-Goals:**
- Requesting Google Drive or Google Photos scopes from customers during sign-in (sign-in requests only `openid email profile`; Drive inspection continues to use the admin's offline refresh token in `src/billing/oauth.ts`).
- Supporting Google OAuth sign-in on arbitrary Cloudflare `workers.dev` preview URLs (a single `APP_ORIGIN` and registered redirect URI serve the production origin `https://gpot.web.id` or local dev `http://localhost:5173`).
- Storing Google OAuth access or refresh tokens for customer sessions.
- Account deletion, deactivation, or mutating stored `users.email` after creation.
- Cross-project Google `sub` migration.
- Adding third-party auth SDKs (e.g., Auth.js, Lucia, or Google Identity Services client script).

## Call-Site & Ergonomics Sketch

Before designing internal modules, here is how callers (the `/login` UI, the Hono router, and integration tests) interact with the authentication boundary:

```tsx
// 1. UI caller (src/app/pages/LoginPage.tsx)
// Top-level navigation to /api/auth/google; clears client album cache before leaving.
// Styled per Google Identity branding guidelines on a white button surface with a
// locally hosted multicolor "G" SVG.
<a
  href="/api/auth/google"
  onClick={() => clearAlbums()}
  className="..."
>
  <GoogleLogoIcon className="size-5 shrink-0" aria-hidden="true" />
  <span>Continue with Google</span>
</a>
```

```ts
// 2. Server routes mounted at /api/auth (src/routes/auth.ts)
// sessionMiddleware skips /api/auth/google and /api/auth/google/callback
// GET /api/auth/google          -> Validates APP_ORIGIN + OAuth secrets, sets HttpOnly
//                                  state+PKCE cookie, 302 to Google OAuth
// GET /api/auth/google/callback -> Validates APP_ORIGIN + state + single error/code cardinality,
//                                  exchanges code (10s timeout), validates ID token,
//                                  resolves/links/creates user by sub/email,
//                                  creates KV session + gpot_session cookie, 302
// POST /api/auth/logout         -> Destroys KV session + clears cookie with matching Secure flag
// GET /api/auth/me              -> Unchanged (returns SessionUser JSON or 401)
```

```ts
// 3. Test helper ergonomics (test/login-helper.ts)
// Existing API/billing suites call loginViaApi(email) and get a valid session cookie
// directly from KV without needing a fake email table in D1.
const cookie = await loginViaApi("admin@gpot.test");
const res = await SELF.fetch("http://localhost/api/users", { headers: { cookie } });
```

## Decisions

### D1. Top-level OAuth 2.0 Authorization Code + PKCE redirect & Pre-Route Middleware Bypass

- **Decision**:
  - Implement standard server-side OAuth 2.0 Authorization Code flow with PKCE (`S256`) at `GET /api/auth/google` and `GET /api/auth/google/callback` using Web Crypto (`crypto.getRandomValues` and `crypto.subtle.digest("SHA-256", ...)`).
  - **Bypass `sessionMiddleware()` on Google OAuth start/callback**: In `src/middleware/session.ts`, skip KV/D1 session resolution when `c.req.path === "/api/auth/google" || c.req.path === "/api/auth/google/callback"`. Otherwise, a request carrying a `gpot_session` cookie during a transient KV or D1 failure would cause `sessionMiddleware()` to throw into `errorHandler` and emit a JSON `500` before `auth.ts` can execute its fail-closed `302 /login?error=auth_failed` redirect.
- **Why (7-Rung Minimalism Ladder — Rungs 3 & 4)**:
  - Requires zero external `<script src="https://accounts.google.com/gsi/client">` on `/login`, avoiding third-party script blocking, popup blockers, and FedCM iframe failures inside mobile in-app webviews (WhatsApp, Instagram, LINE) where photographers frequently open links.
  - Because `GET /api/auth/google/callback` is a top-level `GET` navigation, the Worker sets the `gpot_session` cookie (`SameSite=Lax`) and responds with a `302` redirect directly to `/admin` or `/dashboard`, so the first SSR load of the destination route already carries the session cookie.
- **Alternatives considered**:
  - *Google Identity Services (GIS) popup/button*: Injects third-party JS, struggles in embedded webviews, and requires client-side JWT handling.
  - *External OAuth library (`arctic`, `oauth4webapi`)*: Unnecessary for a single provider when PKCE + token exchange + direct ID token validation is ~90 lines of standard `fetch` and `crypto.subtle`.

### D2. Stateless `HttpOnly` cookie for OAuth `state` + PKCE `code_verifier`, Parameter Cardinality, and Replay Model

- **Decision**:
  - On `GET /api/auth/google`, validate `APP_ORIGIN` and sign-in OAuth secrets first; if valid, generate a 128-bit random `state` (22-char base64url from 16 random bytes) and a 256-bit random PKCE `code_verifier` (43-char base64url from 32 random bytes), compute `code_challenge = base64url(SHA-256(code_verifier))`, and store `${state}.${codeVerifier}` in a short-lived cookie `gpot_oauth_state` (`HttpOnly; SameSite=Lax; Path=/api/auth/google/callback; Max-Age=600`, `Secure` when `validatedOrigin.startsWith("https://")`).
  - On `GET /api/auth/google/callback`:
    - Always emit `Set-Cookie` clearing `gpot_oauth_state` (`Max-Age=0`, `Path=/api/auth/google/callback`, `HttpOnly`, `SameSite=Lax`). When `validatedOrigin` is available, set `secure: validatedOrigin.startsWith("https://")`; when `APP_ORIGIN` is missing or invalid (so no validated origin exists), set `secure: new URL(c.req.url).protocol === "https:" || c.req.header("x-forwarded-proto") === "https"`. **Residual limitation**: if `APP_ORIGIN` is misconfigured AND a proxy terminates TLS without setting `X-Forwarded-Proto: https`, a non-`Secure` deletion cookie may not overwrite a previously set `Secure` `gpot_oauth_state` cookie on that misconfigured origin; the callback still fails closed (`302 /login?error=auth_failed`), and fixing `APP_ORIGIN` restores matching `Secure` clearing.
    - Always wrap the entire `GET /api/auth/google` and `GET /api/auth/google/callback` route handlers in top-level `try { ... } catch` blocks so unexpected runtime/D1/KV/cookie exceptions never escape to `app.onError(errorHandler)` as JSON `500` responses; in `GET /api/auth/google/callback`, always clear `gpot_oauth_state` and fail closed with `302 /login?error=auth_failed` without creating a session.
    - Parse query and cookie parameters with strict single-value cardinality:
      - `stateVals = c.req.queries("state") ?? []`: require `stateVals.length === 1` and non-empty.
      - `errorVals = c.req.queries("error") ?? []`: require `errorVals.length <= 1` and non-empty if present.
      - `codeVals = c.req.queries("code") ?? []`: require `codeVals.length <= 1` and non-empty if present.
      - Never allow both `error` and `code` simultaneously (`errorVals.length > 0 && codeVals.length > 0` → `auth_failed`).
      - Require the raw `Cookie` header to contain **exactly one** `gpot_oauth_state` entry matching `/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/` whose `state` half equals `stateVals[0]`.
  - **Honest replay & single-use boundary (accepted trade-off)**: Because `gpot_oauth_state` is stateless (avoiding KV writes on unauthenticated `GET /api/auth/google` traffic), cookie deletion instructs the browser to discard the cookie on callback, while **server-side single-use replay protection** relies on Google's RFC 6749 §4.1.2 / §10.5 single-use authorization `code` enforcement at `https://oauth2.googleapis.com/token`:
    - In a normal browser, re-visiting the callback URL fails pre-exchange because `gpot_oauth_state` was cleared.
    - If an HTTP client replays the exact identical `GET /api/auth/google/callback?...` + `Cookie: gpot_oauth_state=...` request headers, the Worker forwards the `code` to Google's token endpoint, which rejects the reused `code` (`400 invalid_grant`), so the Worker fails closed (`302 /login?error=auth_failed`), makes zero D1 writes, and creates no second session. (Mocked `invalid_grant` tests verify the Worker's handling; actual single-use enforcement of authorization codes is provided by Google per RFC 6749 §4.1.2.)
    - Accepted risk: a replayed raw HTTP request with a captured valid `gpot_oauth_state` cookie triggers one outbound `POST /token` check to Google (which fails with `invalid_grant`).
    - Multi-tab accepted limitation: because `gpot_oauth_state` is a single cookie name, starting a second Google OAuth flow in another tab overwrites the first tab's state cookie; completing the first tab later fails closed cleanly (`302 /login?error=auth_failed`) so the user can retry.
  - **Error classification on callback**:
    - Only when `state` is valid, `errorVals.length === 1 && errorVals[0] === "access_denied"`, and `codeVals.length === 0`, redirect `302` to `/login?error=access_denied` without calling Google's token endpoint or writing to D1/KV.
    - On any other parameter error (missing/malformed/duplicated `state`, duplicated `error` or `code`, both `error` and `code`, empty values, non-cancellation `error`, or missing `code`), redirect `302` to `/login?error=auth_failed` without calling Google's token endpoint or writing to D1/KV.

### D3. Fail-Closed `APP_ORIGIN`, Dedicated Sign-In Client, and Direct OIDC ID Token Validation (OIDC Core §3.1.3.7)

- **Decision**:
  - **Fail-closed `APP_ORIGIN` (no request-origin fallback for OAuth)**: Both `GET /api/auth/google` and `GET /api/auth/google/callback` require `c.env.APP_ORIGIN` to pass `parseValidatedOAuthOrigin(raw)`:
    1. Non-empty after trimming.
    2. Parses via `new URL(trimmed)` with `url.origin === trimmed` (rejects path-bearing URLs, trailing slashes, query strings, fragments, and userinfo).
    3. Protocol is `https:`, OR `http:` strictly when `url.hostname === "localhost" || url.hostname === "127.0.0.1"`.
    - There is **NO** fallback to `new URL(c.req.url).origin`. If `APP_ORIGIN` is missing, malformed, path-bearing, or non-local HTTP, both endpoints log at `error` severity and fail closed (`302 /login?error=auth_failed`), making spoofed `Host` / `X-Forwarded-Host` headers inert on both `/api/auth/google` and `/api/auth/google/callback`.
    - Note on `src/middleware/origin.ts`: update `originValidation()` to `const expected = (c.env.APP_ORIGIN?.trim() || undefined) ?? new URL(c.req.url).origin;` so pinning `APP_ORIGIN: ""` in `test/oauth-unset.ts` safely keeps Vitest `originValidation()` falling back to `new URL(c.req.url).origin` while `parseValidatedOAuthOrigin("")` in `src/routes/auth.ts` fails closed. Test `originValidation()` explicitly with empty/whitespace `APP_ORIGIN`, valid HTTPS `APP_ORIGIN`, and malformed `APP_ORIGIN`.
    - Local development sets `APP_ORIGIN=http://localhost:5173` in `.dev.vars`; production sets `APP_ORIGIN=https://gpot.web.id` via `wrangler secret put APP_ORIGIN`.
  - **Dedicated sign-in OAuth credentials**: Read `GOOGLE_AUTH_CLIENT_ID` and `GOOGLE_AUTH_CLIENT_SECRET` (from a dedicated sign-in-only Google Cloud project, completely separate from `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`/`GOOGLE_REFRESH_TOKEN` used for admin Drive inspection in `src/billing/oauth.ts`). Construct `redirect_uri` identically in both endpoints as `${validatedOrigin}/api/auth/google/callback`.
  - **Bounded token exchange**: Exchange `code` via `POST https://oauth2.googleapis.com/token` (`application/x-www-form-urlencoded`) with `code`, `client_id`, `client_secret`, `redirect_uri`, `grant_type=authorization_code`, and `code_verifier`, passing `signal: AbortSignal.timeout(10_000)` so a stalled Google endpoint fails closed within 10s instead of hanging until Worker cancellation.
  - **Direct OIDC ID Token validation boundary (OIDC Core 1.0 §3.1.3.7)**:
    - `parseAndValidateGoogleIdToken` MUST ONLY be invoked with an `id_token` returned directly in the TLS-authenticated HTTPS JSON response from `https://oauth2.googleapis.com/token` during the same Authorization Code + PKCE exchange — **never** from any browser, request body, query string, or header input. Per **OpenID Connect Core 1.0 §3.1.3.7** and Google's OpenID Connect guidance, TLS server validation on the direct token-endpoint response authenticates the issuer without a separate JWKS signature verification round-trip. Any future endpoint accepting client-supplied ID tokens MUST verify cryptographic JWT signatures against Google's JWKS.
    - Enforce all structure and claim checks before trusting the identity:
      1. `id_token` is a string with 3 non-empty base64url segments (`header.payload.signature`), where `header` decodes to JSON with `alg === "RS256"` and `payload` decodes to a JSON object.
      2. `iss === "https://accounts.google.com" || iss === "accounts.google.com"`.
      3. `aud === c.env.GOOGLE_AUTH_CLIENT_ID`.
      4. `typeof exp === "number" && Number.isFinite(exp) && exp * 1000 > Date.now()` (unexpired) and `typeof iat === "number" && Number.isFinite(iat) && iat * 1000 <= Date.now() + 60_000` (not issued in the future beyond 60s clock skew).
      5. `typeof sub === "string" && sub.trim().length > 0 && sub.length <= 255`.
      6. `typeof email === "string"`, normalized `email.trim().toLowerCase()` matches `EMAIL_RE` (`<= 254` chars), and `email_verified === true`.
  - Any timeout, network error, non-2xx token response, invalid JSON, or failed claim check logs at `error`/`warn` severity and redirects `302` to `/login?error=auth_failed` with no D1 or KV writes.

### D4. Subject-First Account Resolution, Cross-Account Conflict Guard, One-Time Linking, Atomic Self-Signup, and Session Cookie Contract

- **Decision**: Add nullable unique `google_sub` (`text("google_sub")`, `uniqueIndex("users_google_sub_unique")`) to `users` in `src/db/schema.ts`. Never expose `google_sub` in `SessionUser`, `/api/auth/me`, or `/api/users`. Resolve accounts in strict order:
  1. **Subject-first lookup (returning linked user) + cross-account email conflict check**: Query `SELECT id, email, name, role, google_sub FROM users WHERE google_sub = ?`. If found:
     - If `row.email !== token.email`, query `SELECT id FROM users WHERE email = ?`. If a **different** row (`other.id !== row.id`) already owns `token.email`, **fail closed**: log at `warn` severity and redirect `302` to `/login?error=auth_failed` without creating a session.
     - Otherwise, preserve `row`'s stored `id`, `email`, `name`, and `role` unchanged and issue a session (even if the user's Google `email` claim changed to a brand-new unowned address, keeping the non-goal of immutable `users.email`).
  2. **One-time email linking (seeded `admin` or admin-pre-created `customer`)**: If no row matches `google_sub`, query `SELECT id, email, name, role, google_sub FROM users WHERE email = ?`:
     - If found and `row.google_sub === null`, execute conditional bind `UPDATE users SET google_sub = ?, updated_at = datetime('now') WHERE id = ? AND google_sub IS NULL RETURNING id, email, name, role, google_sub`. If 1 row returns, sign in preserving stored `name` and `role` (no `user.create` audit entry). If 0 rows return (concurrent link race), re-select by `email` and if `row.google_sub === token.sub`, succeed and sign in; otherwise (`row.google_sub !== token.sub`), fail closed (`302 /login?error=auth_failed`).
     - If found and `row.google_sub !== null` (and `!== token.sub`), **fail closed**: log at `warn` severity and redirect `302` to `/login?error=auth_failed` without creating a session.
  3. **New user (self-signup)**: When neither `google_sub` nor `email` exists in `users`, derive `name` from the ID token's `name` claim (trimmed and sliced to 200 characters; falling back to `email.split("@")[0].slice(0, 200)` when absent or empty) and execute a two-statement D1 batch:
     - `INSERT INTO users (email, name, role, google_sub) VALUES (?, ?, 'customer', ?) RETURNING id, email, name, role`
     - `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail) VALUES (last_insert_rowid(), 'user.create', 'user', CAST(last_insert_rowid() AS TEXT), ?)` with `detail: JSON.stringify({ email, name, source: "google_oauth" })`.
  4. **Concurrency race recovery**: Because both statements run in one D1 batch transaction, if two concurrent callbacks for the same new user race on `users_google_sub_unique` or `users_email_unique`, the losing batch rolls back both the `users` insert and the `audit_log` insert. The loser catches `isUniqueViolation(err)` and re-runs Step 1 (`WHERE google_sub = ?` + cross-account check), then Step 2 (`WHERE email = ?` with `google_sub IS NULL` conditional bind or `google_sub === token.sub` match; failing closed if bound to a different `sub`), ensuring at most one `users` row and one `user.create` audit entry are ever committed while matching concurrent requests receive sessions and conflicting `sub` requests fail closed.
  5. **D1 and KV failure boundary**: D1 and KV cannot commit atomically. The callback completes D1 resolution/insertion *before* calling `createSession(c.env.SESSIONS, user)` and sets the `gpot_session` cookie *only after* `createSession` succeeds:
     - **D1 pre-commit failure / batch rollback**: Proven pre-commit validation failure or batch rollback commits zero `users` and zero `audit_log` rows, makes zero KV calls, sets no `gpot_session` cookie, and redirects `302 /login?error=auth_failed`.
     - **Unknown D1 commit outcome** (e.g., transport failure after server-side commit): The callback catches the error, issues no `gpot_session` cookie from that attempt, and redirects `302 /login?error=auth_failed`; any fresh OAuth retry resolves the committed row by `google_sub` without duplicate creation.
     - **KV `createSession` failure (including write-then-throw)**: Even if `SESSIONS.put` wrote a token before throwing, the callback emits no `gpot_session` cookie (so the orphaned unreferenced token is unreachable), logs the error, and redirects `302 /login?error=auth_failed`; a fresh OAuth retry resolves the committed `users` row by `google_sub` without duplicate user or audit creation.
  6. **Session cookie security contract (`gpot_session`)**: Set `gpot_session` with `httpOnly: true`, `sameSite: "Lax"`, `path: "/"`, `maxAge: SESSION_TTL_SECONDS` (`2592000`), and `secure: validatedOrigin.startsWith("https://")` (explicitly changing the prior unconditional `Secure` spec / `APP_ORIGIN !== undefined` check so production `https://gpot.web.id` always sends `Secure`, while local HTTP `http://localhost:5173` / `http://127.0.0.1` works without `Secure` rejection). Update `POST /api/auth/logout` `deleteCookie` to use `httpOnly: true`, `sameSite: "Lax"`, `path: "/"`, and `secure: parseValidatedOAuthOrigin(c.env.APP_ORIGIN)?.startsWith("https://") ?? (new URL(c.req.url).protocol === "https:" || c.req.header("x-forwarded-proto") === "https")`.

### D5. Separated Drizzle Migrations (Additive `0015` + Destructive `0016`) & OTP Removal

- **Decision**:
  - **Step A (Additive identity migration `0015`)**: Append `googleSub: text("google_sub")` at the end of `users` (after `updatedAt`) and `uniqueIndex("users_google_sub_unique").on(t.googleSub)` in `src/db/schema.ts`, and run `pnpm exec drizzle-kit generate --name=add_user_google_sub` to generate `migrations/0015_add_user_google_sub.sql`, snapshot `0015_snapshot.json`, and journal entry (matching SQLite's `ALTER TABLE users ADD google_sub text` column order `id, email, name, role, created_at, updated_at, google_sub`).
  - **Step B (Destructive OTP removal migration `0016`)**: Remove `loginCodes` and `loginCodeSends` from `src/db/schema.ts` and run `pnpm exec drizzle-kit generate --name=drop_login_codes` to generate `migrations/0016_drop_login_codes.sql` (`DROP TABLE \`login_code_sends\`; DROP TABLE \`login_codes\`;`), snapshot `0016_snapshot.json`, and journal entry.
  - Delete `src/login-codes.ts`, `src/email-transport.ts`, `docs/email-code-setup.md`, and `test/login-codes.test.ts`.
  - Remove `RESEND_API_KEY` and `EMAIL_TRANSPORT` from `src/types.ts`, `wrangler.toml` (replacing the OTP comment block with `APP_ORIGIN`, `GOOGLE_AUTH_CLIENT_ID`, and `GOOGLE_AUTH_CLIENT_SECRET` setup instructions), `wrangler.test.toml`, `vitest.config.ts`, and local `.dev.vars` (gitignored).
  - Remove the `RESERVED_SEGMENTS` (`signup`/`register`/`registration`) 404 middleware from `src/index.ts` (unmounted routes under `/api/*` return 404 via `notFoundHandler`, while mutating cross-site requests return 403 via `originValidation()`).

### D6. Hermetic Test Strategy (`test/login-helper.ts`, `test/auth-migration.test.ts`, `test/api.test.ts`)

- **Decision**:
  - Update `loginViaApi(email)` in `test/login-helper.ts` to look up the user in `env.DB` (`SELECT id, email, name, role FROM users WHERE email = ?`) and call `createSession(env.SESSIONS, user)` directly, returning `${SESSION_COOKIE}=${token}`. Remove `clearLoginCodes`, `requestLoginCode`, and `latestLoginCode` from `test/login-helper.ts` and remove their imports from `test/api.test.ts`. All existing callers (`test/api.test.ts`, `test/billing-api.test.ts`, `test/billing.test.ts`, `test/quotation-source-race.test.ts`) keep calling `loginViaApi(email)` with zero signature change.
  - Add `GOOGLE_AUTH_CLIENT_ID: ""`, `GOOGLE_AUTH_CLIENT_SECRET: ""`, and `APP_ORIGIN: ""` to `test/oauth-unset.ts` so local `.dev.vars` never leaks into Vitest workers.
  - Add `test/auth-migration.test.ts` using `TEST_MIGRATIONS` (matching `test/upgrade.test.ts`) that:
    1. Resets the database dynamically via `sqlite_master` using `PRAGMA defer_foreign_keys = ON` / FK-safe table drop order (dropping all triggers, views, and tables except `sqlite_%` and `_cf_%`), replays `TEST_MIGRATIONS` `0000…0014` verbatim to reconstruct the exact pre-`0015` schema, seeds pre-existing `users` (`admin` + `customer`), `links`, `audit_log`, `login_codes`, and `login_code_sends` rows, asserts the starting `sqlite_master` baseline, then applies `0015` and `0016` sequentially verbatim.
    2. Verifies against explicit canonical final DDL assertions (`users` columns in `ALTER TABLE` order: `id`, `email`, `name`, `role`, `created_at`, `updated_at`, `google_sub`; indexes `users_email_unique`, `users_google_sub_unique`, `users_single_admin`; surviving `users_role_check` and `users_role_immutable` trigger; absence of `login_codes`/`login_code_sends`), empty `PRAGMA foreign_key_check`, survival of existing `users` IDs and `audit_log`/`links` references with `google_sub = NULL`, multiple-`NULL` vs duplicate non-null `google_sub` unique enforcement, and runtime enforcement of `users_role_check`, `users_single_admin`, and `users_role_immutable`.
    3. Replays `0000…0016` on a dynamically reset empty database, verifies empty `PRAGMA foreign_key_check`, and asserts full normalized `sqlite_master` equality (`type`, `name`, `tbl_name`, normalized `sql`) across the entire database against the upgrade path (with an explicit allowlist excluding only `sqlite_%`, `_cf_%`, and `d1_migrations`), in addition to the canonical assertions above. (Note: `pnpm run db:generate` zero-diff separately validates Drizzle snapshot consistency with `src/db/schema.ts`.)
  - Test `GET /api/auth/google`, `GET /api/auth/google/callback`, `GET /api/auth/me`, `POST /api/auth/logout`, and `originValidation()` directly via `app.fetch(request, customEnv)` with `vi.stubGlobal("fetch", ...)` and `afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); })`, plus an isolated local rehearsal of `scripts/seed.mjs` (adding `--persist-to <dir>` forwarding) verifying `google_sub = NULL`, idempotency, and zero writes to default local Wrangler state.

### D7. Google OAuth Project Isolation, Branding, Residual First-Link Risk, and Abuse Posture

- **Decision**:
  - **Dedicated sign-in-only GCP project**: Place both the production sign-in Web Client (`https://gpot.web.id/api/auth/google/callback`) and the local-dev sign-in Web Client (`http://localhost:5173/api/auth/google/callback`) in a **dedicated sign-in-only Google Cloud project** requesting only `openid email profile`, completely separate from the `drive.readonly` Google Cloud project (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`/`GOOGLE_REFRESH_TOKEN`, `docs/billing-runbook.md §1`). Because Google's OAuth consent screen and restricted-scope verification apply at the GCP project level ([Google cross-client identity](https://developers.google.com/identity/protocols/oauth2/cross-client-identity)), keeping sign-in in its own GCP project isolates public user sign-in from `drive.readonly` restricted-scope / CASA verification while keeping `sub` identifiers consistent across prod and local-dev clients within that sign-in project.
  - **Residual third-party-email first-link risk (explicitly accepted)**: Per Google OIDC guidance, `email_verified: true` is authoritative for `@gmail.com` and Google Workspace (`hd`) accounts, while a third-party domain address attached to a consumer Google account could be recycled by that external mail provider. We accept any `email_verified: true` Google account so legitimate custom-domain photographers are not locked out, and mitigate by: (1) binding immutable `google_sub` on first login so subsequent logins do not depend on email ownership, and (2) requiring admins to verify out-of-band that any pre-created email (especially non-Gmail/non-Workspace addresses) belongs to the intended customer's Google account before creating it in `POST /api/users`.
  - **Google Sign-In Branding & UI Lock-in**: Style the "Continue with Google" link across all prototype variations and the final UI per [Google Sign-In Branding Guidelines](https://developers.google.com/identity/branding-guidelines) using a locally hosted multicolor Google "G" inline SVG icon on a **white (`#FFFFFF`) button surface** with high-contrast text and subtle neutral border (zero external GIS scripts), `>= 44px` touch target, and remove obsolete `onLogin` / `useNavigate` scaffolding in `src/app/routes/login.tsx` and `src/app/pages/LoginPage.tsx` (retaining only `clearAlbums()` on click).
  - **Canonical `/login` error strings & query normalization**:
    - Absent `?error` parameter → no alert rendered.
    - `?error=access_denied` → `"Google sign-in was cancelled. Try again whenever you're ready."`
    - `?error=auth_failed`, empty `?error=`, repeated `error` params (e.g., `?error=auth_failed&error=access_denied`), or any unknown non-empty `?error=...` value (never echo raw query text) → `"Unable to sign in with Google. Please try again."`
  - **Operational release gates (manual — not proven by automated tests or `wrangler deploy --dry-run`)**: Remote `0014` schema baseline verification, SQL-export restore rehearsal, Google Cloud Console consent-screen publishing status (**In production**), authorized redirect URI registration, remote Worker secrets, pre-cutover account ownership audit, and live browser end-to-end Google OAuth + TanStack Start SSR reload verification must be verified operationally by the operator at release time.
  - **Abuse posture (accepted risk)**: Unauthenticated `GET /api/auth/google` requests or invalid callback replays with a captured state cookie can trigger outbound `POST https://oauth2.googleapis.com/token` requests (failing with `invalid_grant`), and many distinct legitimate Google accounts can self-sign up creating `users` + `audit_log` rows. Mitigate operationally with Cloudflare WAF rate limiting on `/api/auth/google*` and audit-log volume monitoring if abuse is observed.

## Risks / Trade-offs

- **[Remote D1 drift from `0014` baseline]** → Mitigated by blocking pre-cutover schema parity check (`wrangler d1 migrations list`, `sqlite_master`, `PRAGMA table_info(users)`, `PRAGMA foreign_key_check`) before applying `0015`/`0016`.
- **[Pre-existing or future pre-provisioned `users` rows whose email is not controlled by the intended Google account]** → Gated in Migration Plan Step 1 for existing rows and enforced operationally for future admin `POST /api/users` provisioning.
- **[Google OAuth sign-in client not published or redirect URI missing]** → Gated in Migration Plan Step 1 and documented in `docs/billing-runbook.md` as an explicit operational check before deploy.
- **[Missing or misconfigured `APP_ORIGIN` / `GOOGLE_AUTH_CLIENT_ID` / `GOOGLE_AUTH_CLIENT_SECRET`]** → Fails closed on both `GET /api/auth/google` and `GET /api/auth/google/callback` by logging at `error` severity and redirecting to `/login?error=auth_failed` without falling back to request `Host`.
- **[In-flight cron/request write racing with cutover backup]** → Addressed in Migration Plan Step 1 by enabling the Cloudflare maintenance block, disabling/pausing cron (`inspection:paused` + waiting for zero `inspection_state = 'running'` rows), verifying row counts before and after backup, and restricting smoke writes to synthetic operator accounts.
- **[Post-release rollback erasing live user writes]** → Addressed in Migration Plan Step 5: prefer forward-fix once public traffic reopens; if rollback is unavoidable after reopening traffic, enter a second maintenance window, export post-cutover D1 state (`post-cutover-export.sql`) to reconcile/replay post-bookmark changes, and validate the SQL-export restore path beforehand.

## Migration Plan

1. **Pre-cutover blocking verification, quiesce, & backup (operational gates)**:
   - **Remote schema baseline check (blocking gate)**: Run `wrangler d1 migrations list gpot --remote` (confirm `0000`–`0014` applied), inspect `sqlite_master` (`users`, `login_codes`, `login_code_sends`, indexes, triggers), `PRAGMA table_info(users)`, and `PRAGMA foreign_key_check` against the expected `0014` baseline; abort if any drift exists.
   - **Account audit (blocking gate)**: Query production D1 (`SELECT id, email, name, role FROM users ORDER BY id`). Confirm the seeded `admin` email and every retained `customer` email is controlled by the intended Google account; resolve any non-Google customer email before proceeding.
   - **Dedicated sign-in GCP project readiness**: In Google Cloud Console, verify the dedicated sign-in-only GCP project (separate from the `drive.readonly` project) has consent screen **In production** with only `openid email profile` scopes, `https://gpot.web.id/api/auth/google/callback` registered on the production Web Client, and `http://localhost:5173/api/auth/google/callback` on a separate dev Web Client in the same sign-in project.
   - **Worker secrets**: Set `APP_ORIGIN=https://gpot.web.id`, `GOOGLE_AUTH_CLIENT_ID`, and `GOOGLE_AUTH_CLIENT_SECRET` via `wrangler secret put`.
   - **Quiesce all writers (BEFORE backup)**:
     1. Enable an enforceable Cloudflare maintenance rule blocking all public traffic (allowlisting only the operator's IP).
     2. Record any pre-existing `inspection:paused` KV entry (`wrangler kv:key get --binding=SESSIONS inspection:paused`), set `inspection:paused` (`1`), and wait for any in-flight request/cron invocation to finish, verifying `SELECT COUNT(*) FROM links WHERE inspection_state = 'running'` is `0` (and temporarily disabling cron if an inspection run cannot settle).
   - **Backup, Time Travel bookmark & local restore rehearsal (AFTER writers are quiesced)**:
     1. Capture baseline table row counts (`users`, `links`, `quotes`, `payments`, `audit_log`), record the D1 Time Travel bookmark (`wrangler d1 time-travel info gpot`, noting plan retention 7d Free / 30d Paid), and export `pre-cutover-backup.sql` (`wrangler d1 export gpot --remote --output=pre-cutover-backup.sql`).
     2. Re-check baseline row counts to prove zero writes occurred during backup capture.
     3. Rehearse restoring `pre-cutover-backup.sql` into a clean isolated local D1 directory (`wrangler d1 execute gpot --local --persist-to /tmp/gpot-restore-check --file=pre-cutover-backup.sql`) and verify `PRAGMA foreign_key_check` is empty and `d1_migrations` + `users` rows restore intact.
2. **Cutover migration & deploy**:
   - Run `pnpm run db:migrate:remote && pnpm run deploy` back-to-back (`0015` adds `users.google_sub`, `0016` drops `login_codes` and `login_code_sends`, and `deploy` ships the Google-only Worker; existing 30-day `gpot_session` KV sessions remain valid).
   - Verify post-migration remote `sqlite_master`, `PRAGMA foreign_key_check`, and `SELECT COUNT(*) FROM users`.
   - **If `db:migrate:remote` succeeds and `deploy` fails**: Keep the maintenance block and `inspection:paused` active and either (a) resolve the deploy error and finish `pnpm run deploy`, or (b) run Step 5 pre-public-traffic rollback immediately before lifting the maintenance block.
3. **Production full-flow browser & SSR smoke gate (operational gate)**:
   - Using fresh logged-out browser contexts (from the operator allowlisted IP, using synthetic test customer accounts for any new self-signup so cleanup/rollback stays isolated):
     1. Complete full Google OAuth login (`GET /api/auth/google` -> Google consent -> callback -> destination) for the **admin** account (`-> /admin`), an **existing unlinked customer** (`-> /dashboard`, verifying `google_sub` links without duplicate user/audit rows), and a **new synthetic customer** (`-> /dashboard`, verifying `user.create` audit entry with `source: "google_oauth"`).
     2. On each destination (`/admin` and `/dashboard`), perform an immediate **hard reload** verifying TanStack Start SSR renders the portal without bouncing to `/login`, and verify `/api/auth/me` matches the rendered role.
     3. Sign in a second time with the new synthetic customer in a fresh browser context proving subject-first resolution (zero duplicate `users` or `user.create` audit rows).
   - Restore the pre-cutover `inspection:paused` state (delete if it was unset before cutover) and lift the Cloudflare maintenance block once all smoke checks pass.
4. **Post-cutover secret cleanup**:
   - Once the rollback window has elapsed, remove `RESEND_API_KEY`: `wrangler secret delete RESEND_API_KEY`.
5. **Rollback**:
   - **Before lifting the maintenance block (Step 2/3 failure)**: Keep the maintenance block and `inspection:paused` active; restore D1 to the pre-cutover Time Travel bookmark (`wrangler d1 time-travel restore gpot --bookmark=<pre-cutover-bookmark>` — destructive only to synthetic smoke writes made after the bookmark, returning an undo bookmark; or restore from `pre-cutover-backup.sql`), redeploy the previous Worker version (`RESEND_API_KEY` intact), verify OTP authentication succeeds on the restored Worker, and then restore `inspection:paused` and lift the maintenance block.
   - **After public traffic has reopened**: Prefer a **forward-fix** so live customer signups, `google_sub` links, links, and billing mutations are never lost. Only if a full rollback is unavoidable: re-enable the maintenance block + `inspection:paused`, export current D1 (`post-cutover-export.sql`) first so every post-bookmark customer/link/billing write can be reconciled and replayed after restoring, restore the pre-cutover bookmark/export, redeploy the previous Worker, replay reconciled business writes, verify OTP auth, and reopen traffic.

## Open Questions

- None.
