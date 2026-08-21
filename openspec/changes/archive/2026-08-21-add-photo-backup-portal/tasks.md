## 1. Project Setup

- [x] 1.1 Scaffold Wrangler project: Workers + Static Assets, TypeScript, Hono; `wrangler.toml` with D1 binding (`DB`) and KV binding (`SESSIONS`), compatibility date
- [x] 1.2 Scaffold React + Vite frontend under `frontend/`, built into the Worker's static assets directory; SPA fallback routing for `/admin` and `/dashboard`
- [x] 1.3 Add Drizzle ORM config for D1 (`drizzle.config.ts`), migrations folder, and npm scripts (`db:generate`, `db:migrate` via `wrangler d1 migrations apply`)
- [x] 1.4 Add dev tooling: eslint/prettier, `wrangler dev` runs API + frontend together

## 2. Database

- [x] 2.1 Drizzle schema: `users` (id, email unique immutable, name, role, created_at, updated_at) — no password/active columns
- [x] 2.2 Drizzle schema: `links` (id, type, url, title, note, status, customer_id nullable FK→users, source_link_id nullable self-FK, created_at, updated_at) and `user_links` (user_id, link_id composite PK)
- [x] 2.3 Drizzle schema: `audit_log` (id, actor_user_id, action, entity_type, entity_id, detail JSON text, created_at); append-only access pattern (insert + read only)
- [x] 2.4 Generate migration 0001 and apply to a local D1 instance; verify with a smoke query
- [x] 2.5 Seed script: create the admin account (email + name prompted); idempotent (skips if admin exists)

## 3. Auth (spec: auth)

- [x] 3.1 `POST /api/auth/login` (email-only: existing email → session; unknown email → same generic error; no ownership verification), session creation (256-bit token → KV `{user_id}` TTL 30d; cookie HttpOnly/Secure/SameSite=Lax/Path=/ Max-Age=30d, non-rolling); `POST /api/auth/logout` deletes KV entry and clears cookie
- [x] 3.2 Session middleware: resolve user from cookie (unknown/expired → 401); `GET /api/auth/me` returns id/email/name/role or 401
- [x] 3.3 Role middleware: `requireAdmin` returns 403 for customers; customer-scoped helper always filters by session user id; origin-validation middleware rejecting mismatched `Origin`/`Sec-Fetch-Site` on all mutating routes with 403
- [x] 3.4 Login page UI (React): email-only form, redirect by role on success (uses `/api/auth/me`)

## 4. User Management (spec: user-management)

- [x] 4.1 API: `POST /api/users` (create customer by unique email + name), `GET /api/users` (list), `PATCH /api/users/:id` (edit name only); admin account rejected as target
- [x] 4.2 Audit writes on user create/edit
- [x] 4.3 Admin UI: users list (email, name, created), create dialog, edit-name dialog

## 5. Link Management (spec: link-management)

- [x] 5.1 API: CRUD for `links` with validation (type enum, absolute https URL, title required); `customer_id` required for `source` links; status enum incl. `cancelled` accepted only for `source` type, free transitions (ungated in this change; entry into `backing_up` becomes payment-gated when `add-billing-and-metering` lands)
- [x] 5.2 API: source-link association on `gp_share` (`source_link_id` set/clear) with validation that target exists and is a `source`
- [x] 5.3 API: assignments `PUT/DELETE /api/links/:id/assignments` (gp_share only); deleting a link removes assignments and nulls incoming `source_link_id` references
- [x] 5.4 API: list filters by type, status, customer (source ownership or gp_share assignment); default list excludes `cancelled`; responses include assigned users, owning customer, and linked source/share titles
- [x] 5.5 Audit writes on link create/edit/status-change/assign/unassign/delete
- [x] 5.6 Admin UI: links table with type/status/customer filters (cancelled hidden by default); add/edit link form with customer picker for sources; status stepper incl. cancel; source↔share association picker
- [x] 5.7 Admin UI: assign/unassign links to customers with confirm showing link title+URL and target user; audit log listing page

## 6. Customer Portal (spec: customer-portal)

- [x] 6.1 API: `GET /api/me/links` — assigned gp_share links for the session user only (title, url); all link mutation endpoints reject customers with 403
- [x] 6.2 Customer UI: `/dashboard` read-only list of links (title, external link opening in new tab), no admin controls rendered

## 7. Hardening & Deploy

- [x] 7.1 API-wide checks: generic login errors verified, customer scope tested (no cross-user data), origin validation tested, error responses contain no stack traces
- [ ] 7.2 Set production secrets, create production D1 + KV, run migrations, seed admin
- [ ] 7.3 Deploy Worker to custom domain (route/DNS configured), verify HTTPS, SPA routes, login flow end-to-end
- [ ] 7.4 Smoke test in production: admin creates customer, adds source link with owning customer, walks status pipeline incl. cancel/reopen (gate-free in this change), adds gp_share linked to source, assigns to customer, customer logs in by email and sees only their link, audit entries present for each sensitive operation
