## Context

The portal's link model already carries the two invariants this change leans on: every `gp_share`
is traced to exactly one `source` (required, immutable — migration 0002), and every `source` has
exactly one owning customer (immutable). Assignment (`user_links`) was therefore a redundant
third relation, and `new` a redundant first status: the moment a folder link is shared it IS
being backed up, and the moment the admin provides the GP link the backup IS done. The database
is pre-production (per migration 0002's note), so data-shape changes remain cheap but must still
be correct upgrades: the migration suite applies every migration to an empty DB, and
`test/upgrade.test.ts` replays 0002/0003 over hand-built legacy data.

## Goals / Non-Goals

**Goals:**

- Visibility of a share link = traceability to an owned source (no assignment step, no
  `user_links`).
- Sources start at `backing_up`; creating a share link auto-advances the source to `backed_up`.
- Admin share column shows bare GP links; adding a share takes only a URL.
- DB schema fully drops `new` and `user_links` with a correct data-bearing upgrade.

**Non-Goals:**

- No gating of status transitions (the `add-billing-and-metering` change owns that).
- No removal of `title`/`note` columns from `links` (sources still use both; shares ignore
  them — a table rebuild for that is not worth it).
- No changes to auth, user management, or the audit log's storage/format.

## Decisions

- **Auto-advance in the same D1 batch as the share insert** — `POST /api/links` (gp_share branch)
  appends `UPDATE links SET status='backed_up' WHERE id = ? AND status = 'backing_up'` plus a
  `link.status_change` audit row guarded by `onlyWhenChanged`. Atomicity for free; the
  `status='backing_up'` predicate makes it idempotent and prevents resurrecting cancelled
  sources (an already-`backed_up` or `cancelled` source matches zero rows → no update, no audit).
  _Alternative rejected_: advance in a follow-up request — non-atomic, and a failure would
  strand a backed-up source at `backing_up`.

- **gp_share title optional, defaulting to the URL; note forced null** — the DB keeps
  `title NOT NULL` (no rebuild just for this); `parseTitle(body?.title ?? url)` satisfies it.
  Since both admin and customer views render the URL itself, the stored title is inert.
  _Alternative rejected_: schema change to drop `title` — table rebuild for no functional gain.

- **Customer share query via correlated subquery** — `/api/me/sources` selects `gp_share` rows
  whose `source_link_id` is IN (the customer's non-cancelled sources). This also fixes the
  previous implementation, which pushed every traced share twice into the map (a real
  duplication bug) and joined through `user_links`.

- **Migration 0003 rebuilds `links`** — SQLite cannot ALTER a CHECK constraint, so removing
  `'new'` from `links_status_values_check` requires the 0002-style rebuild: promote
  `new → backing_up` first, drop `user_links` (no child FK left during the rebuild), stash rows
  - AUTOINCREMENT high-water mark, recreate the table with the tightened CHECK, restore
    sources-then-shares, recreate the links triggers. The drizzle-generated alternative
    (`__new_links` + single INSERT + RENAME) is rejected for the reason 0002 documents: inside a
    D1 batch, `PRAGMA foreign_keys` is a no-op, FK enforcement stays ON, and restoring shares
    (which reference source rows by self-FK) through a rename path can fail. A matching
    `meta/0003_snapshot.json` keeps `drizzle-kit generate` quiet ("No schema changes").

- **`GET /api/me/links` removed outright** rather than kept as an alias: the dashboard now
  renders shares inside source rows, nothing else consumes it, and a 404 is clearer than a
  second divergent feed.

## Risks / Trade-offs

- [Share links previously assigned to customer A but traced to customer B's source become
  visible to B instead of A] → Accepted: that was arguably a mis-filing; visibility now follows
  ownership, which is the documented rule.
- [Auto-advance could surprise an admin who manually reverted a source to `backing_up` while
  adding another share] → Accepted: adding a GP link means the backup exists; the manual status
  stepper remains available afterwards.
- [Rebuild migration loses rows if the restore ordering is wrong] → Covered by
  `test/upgrade.test.ts` (0003 describe block): row/id/sequence preservation, `new` rejection,
  trigger liveness — all replayed over data-bearing legacy state.

## Migration Plan

1. Deploy worker + apply 0003 (`npm run db:migrate:remote`). The migration is a single D1
   batch: idempotent data promotion, `user_links` drop, CHECK-tightening rebuild.
2. Rollback: none needed pre-production; re-pointing at the previous worker deploy suffices
   (the old code tolerates the tightened CHECK — it simply never writes `new` again after
   redeploy).

## Open Questions

(none — all settled during implementation)
