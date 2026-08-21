## Context

Greenfield project. The admin backs up customer photos/videos into their own Google Photos account in original quality (manual Android upload in v1), creates Google Photos share links manually, and currently tracks which link belongs to which customer in their head. Customers have no self-service place to find their links.

The entire system runs on Cloudflare free-tier services and touches no Google APIs in this change — it is a state registry (users, sources, links) plus a customer-facing read-only portal.

Decisions settled with the owner: manual upload flow for v1; admin-created accounts; link metadata is URL + title only; both link types (incoming sources, outgoing GP share links) are first-class; custom domain; Cloudflare Workers + D1. Auth is deliberately minimal — email-only login with no ownership verification — because the login flow will be redesigned (planned: email + one-time code) once the product shape is known. User management is non-destructive: create, list, edit only.

## Goals / Non-Goals

**Goals:**

- Admin can manage customer accounts (create by email, list, edit name) with no destructive operations.
- Admin can register and track the two link types: source links (owning customer + status pipeline) and GP share links (assignable to customers, optionally traced to a source).
- Each customer gets a read-only dashboard listing exactly the GP share links assigned to them.
- Sensitive operations (assignments, link deletions, user create/edit) leave an append-only audit trail.
- Zero-cost hosting: Workers + Static Assets, D1, KV, all free tier.
- Simple, auditable data model that later changes (Drive inspection, billing, GP RPC integration, upload automation) can build on without rework.

**Non-Goals:**

- No Google Photos or Drive API calls, no billing in this change — see `add-billing-and-metering`.
- No media upload/download/proxying through the SaaS — customers view content in Google Photos' own UI.
- No self-signup, no customer write permissions, no billing, no notifications.
- No email-ownership verification, no passwords, no OTP codes — the login flow is intentionally unsafe-but-simple until the product shape is known; email+code login is the planned replacement.
- No backup-progress visibility for customers (customers see only finished share links; the admin absorbs "is it done yet?" — recorded choice).
- No user deactivation or deletion — accounts and data are kept forever; access concerns are deferred to the auth rework.
- No multi-admin; exactly one admin account (seeded).

## Decisions

### D1. Platform: single Cloudflare Worker serving API + static frontend

Hono (TypeScript) handles `/api/*`; the React (Vite) build is served via Workers Static Assets on the same custom domain. Alternatives: separate Pages app (extra origin, CORS) or a VPS with Postgres (cost + ops). One Worker keeps auth same-origin and fits free tiers.

### D2. Data: D1 via Drizzle ORM + wrangler migrations

Schema (this change):

- `users` — id, email (unique, immutable), name, role (`admin`|`customer`), created_at, updated_at. No password columns, no active flag.
- `links` — id, type (`source`|`gp_share`), url, title, note, status (`new`|`backing_up`|`backed_up`|`cancelled`, only meaningful for `source`), customer_id (nullable FK → users; REQUIRED for `source` links, records who shared it), source_link_id (nullable self-FK on gp_share → source), created_at, updated_at.
- `user_links` — user_id, link_id (composite PK) for gp_share assignments.
- `audit_log` — id, actor_user_id, action, entity_type, entity_id, detail (JSON text), created_at. Append-only; no update/delete paths.

Alternative: raw SQL — rejected; Drizzle gives typed queries and clean migrations at no real cost.

### D3. Auth (deliberately minimal): email-only login, KV sessions

- **Login**: `POST /api/auth/login {email}` — if the email belongs to an existing user, a session is created; unknown emails get the same generic error (no user enumeration). There is deliberately NO second factor: the system does not verify that the requester owns the email. Recorded risk (accepted until the auth rework): anyone who knows a user's email can view that user's links; anyone who knows the admin email has full admin access — keep the admin address private/non-obvious. The planned rework (email + one-time code) will add verification and reintroduce session revocation (e.g. a session epoch).
- **Sessions**: 256-bit random token → KV entry `session:<token>` = `{user_id}` with 30-day TTL. Cookie: `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=<30 days>`. Sessions are **non-rolling** (no session-store writes on authenticated requests — login/logout are the only session writes, keeping the Free-tier 1,000 KV writes/day budget trivially).
- **Revocation**: none in this change — there are no passwords to reset and no deactivation. Logout is per-session. (Deferred to the auth rework.)
- Alternatives considered: password auth (rejected — more machinery than the product currently justifies), email+code now (deferred by owner decision).

### D4. Authorization and request integrity

- Role middleware: admin routes → 403 for customers; customer data queries always filter by the session's user id (no client-supplied user ids trusted).
- All mutating API routes validate `Origin`/`Sec-Fetch-Site` against the deployed origin and reject mismatches with 403. `SameSite=Lax` is the second layer.
- User-management routes operate on customers only; targets with role `admin` are rejected (the admin account is managed by the seed script).

### D5. Frontend: React + Vite, two views

- `/admin` (users, links with type/status/customer filters, assignment UI, audit log listing)
- `/dashboard` (customer: list of assigned links, title + external URL)
  Plain `fetch` against `/api/*` (including `GET /api/auth/me` for session identity on reload); no state library needed at this size.

### D6. Seed and deploy

`wrangler d1 create` → migrations → seed script creates the admin account (email + name supplied via prompt; idempotent) → deploy Worker → custom domain route in Cloudflare DNS. Rollback = redeploy previous Workers version.

### D7. Audit log

Append-only `audit_log` writes on: link assign/unassign, link delete, user create/edit. Each entry records actor, action, entity, detail JSON, timestamp. Admin dashboard shows a simple chronological listing. No retention/purge policy (volume is tiny; non-destructive by design).

## Risks / Trade-offs

- [Email-only login: knowing an email grants access; knowing the admin email grants full admin] → Accepted by owner decision until the product shape is known; mitigations: keep the admin email private, HTTPS-only, origin validation blocks cross-site mutations. The email+code rework is the real fix.
- [No user deactivation/deletion] → Accepted: non-destructive by design; if a customer must lose access before the auth rework, rotate their email via script (operational escape hatch, not a product feature).
- [GP share links can die/be disabled by Google and the SaaS won't know in v1] → Accept for v1 (manual spot-check); later phase adds a Cron health check against the GP web API (`GetSharedLinksPage`).
- [Manual workflow error: wrong link assigned to wrong customer] → Assignment UI shows link title+URL and target user before confirming; audit log answers "was this customer ever able to see that link?" after the fact. Note: GP "anyone with the link" URLs remain guessable regardless of the portal.
- [All customer data lives in one personal Google account (ban/lockout risk)] → Out of scope for the portal itself; mitigated by originals staying on customers' Drives and the admin's device until confirmed backed up. Recorded so automation changes address redundancy.
- [D1/KV free-tier limits] → Data volume is trivial (text rows); non-rolling sessions keep KV writes to login/logout only. No action needed.
- [Custom domain requires the zone on Cloudflare] → Deployment prerequisite; documented in tasks.

## Open Questions

- Is the custom domain already on Cloudflare DNS with the zone active? (Blocks only the final deploy step.)
- Exact link title conventions (e.g. "Backup — <customer> — 2026-02") are left to admin free text in v1.
