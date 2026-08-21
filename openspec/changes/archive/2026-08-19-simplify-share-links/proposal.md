## Why

The admin "Google Photos share links" column buried the one thing that matters — the GP link —
inside a per-share management box (title, note, assignment list, Assign/Edit buttons), and the
`new` status forced a manual status step on every submission: customers' folder submissions sat
at `new` until an admin advanced them, and share links only became customer-visible after a
separate assignment step. All three are redundant — a `gp_share` is always traced to exactly one
source, whose owner is exactly who should see it, and providing the GP link IS the event that
completes the backup.

## What Changes

- **BREAKING** Assignment is removed entirely: `PUT/DELETE /api/links/:id/assignments`, the
  `user_links` table (dropped in migration 0003), the `link.assign`/`link.unassign` audit
  actions, and all admin assign/unassign UI. Traceability to an owned source is now the sole
  customer-visibility rule for share links: providing a GP link makes it appear in the source
  owner's dashboard immediately.
- **BREAKING** The `new` source status is eliminated everywhere (TS types, API validation, DB
  CHECK constraint via migration 0003, status stepper, dashboard labels). Any pre-existing
  `new` rows are promoted to `backing_up` by the migration. Sources — whether customer-submitted
  (`POST /api/me/sources`) or admin-created (`POST /api/links`) — start at `backing_up`.
- Creating a `gp_share` link traced to a source automatically advances that source from
  `backing_up` to `backed_up` (idempotent; never resurrects a cancelled source), audited as
  `link.status_change`.
- Admin share-link column shows just the GP links (clickable URLs) — no title/note/assignment
  box, no Edit dialog, no Assign dialog. The "+ GP share" dialog takes only the URL (title
  defaults to the URL server-side; shares carry no note).
- **BREAKING** `GET /api/me/links` is removed: the customer dashboard's separate "Your
  backed-up photos" section is gone, and GP links render inside each source row in the
  "Your shared folders" list instead.
- Admin list nested share shape shrinks to `id`/`title`/`url`.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `link-management`: share-link assignment requirement removed (traceability becomes the
  visibility rule); `new` status removed from the status pipeline; share create auto-advances
  the traced source to `backed_up`; admin source view shows bare GP links.
- `customer-portal`: assigned-links feed requirement replaced by GP links shown inside the
  customer's own source list; submissions start at `backing_up`.
