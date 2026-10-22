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
pnpm run seed                 # create the admin account (prompts for email/name)
```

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
pnpm run seed:remote

# 3. Origin pinning (optional but recommended):
pnpm exec wrangler secret put APP_ORIGIN   # e.g. https://photos.example.com

# 4. Custom domain: uncomment the top-level `routes` block in wrangler.toml
#    with your hostname (zone must be on Cloudflare DNS), then:
pnpm run deploy

# Tests (vitest + workers pool: real workerd runtime, local D1/KV):
pnpm test
```

## Optional config

- `VITE_EXAMPLE_ALBUM_URL` — example Google Photos album the album list's
  no-albums empty state links to behind a privacy warning (defaults to
  the owner's example album `https://photos.app.goo.gl/Hu9gMxiSTjeXtZdt6`).
  This is a **build-time** Vite value baked into the client bundle during
  `vite build`: export it in the environment that runs the deploy build
  (before `pnpm run deploy`) to override the default. It is NOT settable via
  `wrangler secret put` (that configures Worker runtime secrets, which the
  client bundle never sees), and rotating it requires a rebuild+redeploy.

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

## Notes

- Login is a two-step email-code flow (openspec `add-email-code-login`): a one-time
  6-digit code is emailed via Resend and verified before any session is created.
  Setup: `docs/email-code-setup.md`.
- No signup endpoints exist; all accounts are admin-created except the seeded admin.
- Accounts are never deactivated or deleted; emails are immutable.
- Links are append-only: sources are retired by cancelling them, and a wrong
  share link is superseded by creating a new one (never deleted).
- Source ownership and share→source tracing are immutable after creation.
