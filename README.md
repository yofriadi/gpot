# gpot — Photo Backup Portal

Admin tracks customer photo/video sources and Google Photos share links; each
customer gets a read-only dashboard of their own submissions and the share
links traced to them. Runs entirely on Cloudflare free tier: Workers, D1, KV.

## Stack

- **App**: TanStack Start (React 19 + TanStack Router) with SSR, built by Vite
- **API**: Hono on the same Cloudflare Worker (`/api/*`), mounted in `src/index.ts`
- **DB**: Cloudflare D1 via Drizzle ORM (`src/db/schema.ts`, `migrations/`)
- **Sessions**: KV (`SESSIONS` binding), 30-day non-rolling sessions
- **UI**: shadcn/ui components on React Aria Components + Tailwind CSS v4
  (neutral theme, `src/app/components/ui/`)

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
  app/components/ui/   shadcn/ui primitives on React Aria (button, dialog, input, label, badge, field)
scripts/seed.mjs       idempotent admin seeding
migrations/            D1 SQL migrations (drizzle-kit generated)
```

## Notes

- Login is email-only by deliberate decision (see `openspec/changes/add-photo-backup-portal/design.md`):
  knowing a user's email grants their session until the email+code auth rework.
  Keep the admin email private.
- No signup endpoints exist; all accounts are admin-created except the seeded admin.
- Accounts are never deactivated or deleted; emails are immutable.
- Links are append-only: sources are retired by cancelling them, and a wrong
  share link is superseded by creating a new one (never deleted).
- Source ownership and share→source tracing are immutable after creation.
