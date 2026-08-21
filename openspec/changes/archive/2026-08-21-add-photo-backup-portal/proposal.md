## Why

Customers need their photos/videos backed up into the admin's Google Photos account in original quality, and a simple place to find the resulting Google Photos share links. Today this workflow is fully manual and tracked in the admin's head: which customer shared which Drive folder, which ones are backed up, and which share link belongs to whom. A lightweight portal makes this state explicit and gives each customer a read-only view of their own links.

## What Changes

- New web application (greenfield) hosted entirely on Cloudflare free-tier services (Workers + Static Assets, D1, KV).
- Admin-created customer accounts with email-only login (no passwords, no email-ownership verification — deliberately minimal until the product shape is known; email+code passwordless login is the planned future flow). Two roles: `admin` and `customer`.
- Admin dashboard with:
  - User management: create (email), list, edit (name). No deactivation, no deletion — non-destructive by design.
  - Link management for two link types:
    - **Source links**: Drive (or other) links customers share with the admin, recorded with the sharing customer and tracked through statuses `new → backing_up → backed_up` (+ `cancelled`).
    - **GP share links**: Google Photos share URLs created by the admin (manually in v1), stored as URL + title, optionally traced back to the source link they back up.
  - Assignment of GP share links to customers.
  - Append-only audit log of sensitive operations (assignments, link deletions, user create/edit).
- Customer dashboard: view-only list of the GP share links assigned to them; customers open links in Google Photos' own web/Android UI (the SaaS never serves media).
- Upload to Google Photos stays manual in v1 (admin uploads from their own Android device); GP/Drive API automation is handled by follow-up changes (`add-billing-and-metering` for Drive inspection + pricing).

## Capabilities

### New Capabilities

- `auth`: email-only login for admin-created accounts (no password, no ownership check), server-side sessions, current-identity endpoint, role enforcement, request-origin validation.
- `user-management`: non-destructive admin management — create customer by email, list, edit name.
- `link-management`: registry of the two link types (source links with owning customer and status pipeline, GP share links), source→share traceability, assignment of share links to customers, and audit of sensitive link operations.
- `customer-portal`: read-only customer view of assigned GP share links.

### Modified Capabilities

None (greenfield project; `openspec/specs/` is empty).

## Impact

- **New code**: Cloudflare Workers app (TypeScript, Hono API + React/Vite static frontend), Drizzle schema + migrations for D1 (users, links, user_links, audit_log), Wrangler config for a custom domain.
- **External services**: Cloudflare D1 (data), KV (sessions); no Google APIs are touched in this change.
- **Ops**: secrets via Wrangler secrets; single deployment environment; seed script creates the admin account by email.
- **Deferred (documented, not implemented)**: email+code (passwordless OTP) login and session revocation that comes with it; login abuse protection; customer self-service password change; Drive inspection, pricing and the billing gate (`add-billing-and-metering`); QRIS payments; GP share-link RPC capture; server-side original-quality upload automation.
