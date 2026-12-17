# gpot — Photo Backup Portal

Admin tracks customer photo/video sources and Google Photos share links; each
customer gets a read-only dashboard of their own submissions and the share
links traced to them. Runs entirely on Cloudflare free tier: Workers, D1, KV.

## Stack

- **App**: TanStack Start (React 19 + TanStack Router) with SSR, built by Vite
- **API**: Hono on the same Cloudflare Worker (`/api/*`), mounted in `src/index.ts`
- **DB**: Cloudflare D1 via Drizzle ORM (`src/db/schema.ts`, `migrations/`)
- **Sessions**: KV (`SESSIONS` binding), 30-day non-rolling sessions
- **UI**: shadcn/ui-style components on Base UI + Tailwind CSS v4
  (neutral theme, `src/app/components/ui/`). The bottom sheet is a Base UI
  `Drawer` with real drag-to-dismiss, not a restyled `Dialog`. Motion has one
  token system — every duration and easing curve in `src/app` comes from the
  scale in `src/app/index.css`. The sole off-scale exception is the retained
  `animate-pulse` utility — the backup status loop and the loading-state
  illustration; a zero-length transition that suppresses easing
  while a drag gesture is live is also permitted, but that is not a duration
  choice. Transitions name their properties rather than using a
  blanket all-property transition, and one `prefers-reduced-motion` policy
  degrades motion rather than removing feedback.
  List ↔ album-detail navigation animates through the native View Transitions
  API, driven by the router (`src/app/router.tsx`).

## Setup

```bash
pnpm install

# Create the D1 database and KV namespace (once), then paste the ids into wrangler.toml
pnpm exec wrangler d1 create gpot
pnpm exec wrangler kv namespace create SESSIONS

pnpm run db:generate          # generate SQL migrations from the Drizzle schema
pnpm run db:migrate           # apply to local D1
pnpm run db:seed              # create the admin account (prompts for email/name)

# Local sign-in: copy the two Google sign-in credentials and APP_ORIGIN into
# .dev.vars (see "Sign-in with Google" below). Sign-in fails closed without them.
```

`.dev.vars` is the local Worker secret file (git-ignored) and must contain
`APP_ORIGIN=http://localhost:5173` plus the sign-in Web Client's
`GOOGLE_AUTH_CLIENT_ID` / `GOOGLE_AUTH_CLIENT_SECRET`.

## Development

```bash
pnpm run dev        # vite dev — full app + API on one port, local D1/KV bindings
pnpm run typecheck
pnpm run lint
pnpm test           # integration tests against a real workerd runtime
pnpm run format
```

The Vite dev server runs the Worker (with local D1/KV) and the Start SSR app
together, so cookies and origin validation behave as in production.

## Production deploy

```bash
# 1. Resources (once):
pnpm exec wrangler d1 create gpot          # paste database_id into wrangler.toml
pnpm exec wrangler kv namespace create SESSIONS  # paste id into wrangler.toml

# 2. Schema + admin:
pnpm run db:migrate:remote
pnpm run db:seed:remote

# 3. Sign-in secrets (REQUIRED — sign-in fails closed without them):
pnpm exec wrangler secret put APP_ORIGIN            # https://gpot.web.id
pnpm exec wrangler secret put GOOGLE_AUTH_CLIENT_ID
pnpm exec wrangler secret put GOOGLE_AUTH_CLIENT_SECRET

# 4. Custom domain: verify the top-level `routes` block in wrangler.toml
#    matches your hostname (zone must be on Cloudflare DNS), then:
pnpm run deploy

# Tests (vitest + workers pool: real workerd runtime, local D1/KV):
pnpm test
```

## Optional config

- `VITE_EXAMPLE_ALBUM_URL` — example Google Photos album the album list's
  no-albums empty state links to behind a privacy warning (defaults to
  the owner's example album `https://photos.app.goo.gl/6tAMy6efHRPZu8RK6`).
  This is a **build-time** Vite value baked into the client bundle during
  `vite build`: export it in the environment that runs the deploy build
  (before `pnpm run deploy`) to override the default. It is NOT settable via
  `wrangler secret put` (that configures Worker runtime secrets, which the
  client bundle never sees), and rotating it requires a rebuild+redeploy.
- `UPLOAD_PROGRESS_TOKEN` — optional Worker secret enabling live upload
  percentage & ETA updates on the customer album detail page via
  `POST /api/webhooks/upload-progress` and the stock `lumen-cli` wrapper:

  ```bash
  # Configure once on Cloudflare (and optionally in .dev.vars for local dev):
  pnpm exec wrangler secret put UPLOAD_PROGRESS_TOKEN

  # Run an upload for source album #42 using stock lumen-cli:
  GPOT_URL=https://gpot.web.id GPOT_UPLOAD_TOKEN="<token>" \
    pnpm run upload -- --source-id 42 /path/to/album --album "Client Album" --recursive
  ```

  The wrapper spawns `lumen-cli upload ...`, reads live completed counts and
  bytes from Lumen's WAL SQLite history DB (`hash_cache.db`), computes a
  dedup-safe ETA from uploaded bytes, and pushes throttled progress snapshots
  to gpot (cleared automatically once the Google Photos share link is added).

  The same token also authenticates `POST /api/webhooks/separate-backup` so
  separate backup storage (e.g. `teldrive-gpot`) can mark an album's separate
  backup as completed without an admin browser session:

  ```bash
  curl -X POST https://gpot.web.id/api/webhooks/separate-backup \
    -H "Authorization: Bearer <token>" \
    -H "Content-Type: application/json" \
    -d '{"sourceLinkId": 42, "archived": true}'
  ```

## Layout

```
src/
  worker.ts            Worker entry: /api/* → Hono app, everything else → Start SSR
  index.ts             Hono app: middleware + route mounting
  routes/              auth, users, links, me (customer portal), audit
  middleware/          session, role guards, origin validation, error funnel
  db/                  Drizzle schema + D1 binding helper
  sessions.ts          KV session create/resolve/destroy
  audit.ts             append-only audit writes
  app/                 TanStack Start app (routes/, pages/, components/, api client)
  app/components/ui/   shadcn/ui-style primitives on Base UI (button, dialog, input, label, badge, field)
scripts/seed.mjs       idempotent admin seeding
migrations/            D1 SQL migrations (drizzle-kit generated)
```

## Sign-in with Google

Sign-in is a single step: one top-level navigation to `/api/auth/google`
(OAuth 2.0 / OIDC with PKCE, `scope=openid email profile`). There is no email
code, no password, and no Google Identity Services script — which is also why it
works inside the in-app webviews customers arrive from.

- **Flow.** `GET /api/auth/google` redirects to Google with an S256 PKCE
  challenge and sets the `gpot_oauth_state` cookie (HttpOnly, `SameSite=Lax`,
  `Path=/api/auth/google/callback`, 10-minute TTL). `GET
/api/auth/google/callback` validates state, exchanges the code at the pinned
  token endpoint (10s timeout), validates the ID token (`iss`, `aud` =
  `GOOGLE_AUTH_CLIENT_ID`, `exp`/`iat` with 60s skew, verified email, `sub` ≤
  255), and only then issues the 30-day non-rolling KV session. Every failure
  redirects to `/login?error=auth_failed` (cancellation →
  `/login?error=access_denied`) with the state cookie cleared and no session.
- **Account resolution.** By `google_sub` first; otherwise a **one-time**
  conditional link by email (`WHERE google_sub IS NULL`), so a concurrent
  callback cannot overwrite the winner. An email already bound to a different
  subject fails closed rather than merging accounts.
- **Self-signup.** A Google account with no matching `users` row creates its own
  `customer` row (plus a `user.create` audit entry with `source: "google_oauth"`)
  on first sign-in. There is still no signup _endpoint_.
- **`APP_ORIGIN` is required** (`https://gpot.web.id` in production, set as a
  Worker secret; `http://localhost:5173` in `.dev.vars`). It pins the OAuth
  `redirect_uri` and the origin check for every mutating request. An empty or
  malformed value makes sign-in fail closed — it does **not** fall back to the
  request's `Host` header.
- **Dedicated sign-in-only GCP project.** Sign-in must not share credentials
  with the Drive inspection client. `GOOGLE_AUTH_CLIENT_ID` /
  `GOOGLE_AUTH_CLIENT_SECRET` belong to a **separate** Web Client whose
  authorized redirect URI is `<APP_ORIGIN>/api/auth/google/callback` and whose
  consent screen requests only `openid email profile`. Inspection keeps its own
  project and `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` /
  `GOOGLE_REFRESH_TOKEN` with the `drive.readonly` scope (see
  [docs/billing-runbook.md](./docs/billing-runbook.md) §1). Never register the
  sign-in redirect on the Drive project or vice versa.

### Residual first-link risk (pre-created customers)

An admin creating a customer with `POST /api/users` (or a seeded row) leaves
`google_sub` NULL, and the row is bound by whoever completes the first Google
sign-in with that exact email. The link is **silent** — unlike self-signup it
writes no audit entry — and Google's `email_verified` claim only proves the
account controls that mailbox, not that it is the intended person. Mitigate it
out of band: confirm the customer's Google address with them (in writing), or
prefer letting them self-signup rather than pre-creating the row at all. If a
wrong account claims a row, the account is already bound to that `sub` and a
_different_ Google account for the same email fails closed — treat it
as an incident: reconcile the row's email/owner with the operator rather than
editing audit history.

### Rollout notes (manual gates)

The cutover, backup, and rollback procedure lives in
[docs/billing-runbook.md](./docs/billing-runbook.md) §7. It is not automated and
`wrangler deploy --dry-run` does **not** prove remote secrets, Google consent
status, or redirect registration.

## Notes

- Sign-in is Google OAuth (openspec `replace-otp-with-google-auth`); see
  [Sign-in with Google](#sign-in-with-google).
- No signup _endpoints_ exist; a brand-new Google account creates its own
  `customer` row on first sign-in, and all other accounts are admin-created.
- Accounts are never deactivated or deleted; emails are immutable.
- Links are append-only: sources are retired by cancelling them, and a wrong
  share link is superseded by creating a new one (never deleted).
- Source ownership and share→source tracing are immutable after creation.
