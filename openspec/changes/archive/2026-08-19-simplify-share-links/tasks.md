# Tasks

## 1. Data model + migration

- [x] 1.1 Remove `"new"` from `SourceStatus` (`src/types.ts`, `src/app/api.ts`) and from the
      Drizzle schema's status enum + `links_status_values_check` (`src/db/schema.ts`)
- [x] 1.2 Remove the `userLinks` table from the Drizzle schema
- [x] 1.3 Migration `0003_simplify_shares.sql`: promote existing `new` sources to
      `backing_up`; drop `user_links`; rebuild `links` without `'new'` in the status CHECK
      (0002 pattern: stash rows + sequence, restore sources-then-shares, recreate triggers)
- [x] 1.4 Update `migrations/meta/_journal.json` + `0003_snapshot.json`; verify
      `drizzle-kit check` passes and `drizzle-kit generate` reports no changes

## 2. API

- [x] 2.1 `src/routes/links.ts`: sources (admin create) start at `backing_up`; creating a
      `gp_share` auto-advances the traced source `backing_up → backed_up` in the same batch with a
      `link.status_change` audit row (`onlyWhenChanged`); gp_share create takes only
      url + source_link_id (title defaults to URL, note forced null)
- [x] 2.2 Remove `PUT/DELETE /api/links/:id/assignments`; drop the assignment join and
      `assignedUsers` from `GET /api/links` (nested shares shrink to `id`/`title`/`url`); drop
      `link.assign`/`link.unassign` from `AuditAction`
- [x] 2.3 `src/routes/me.ts`: submissions start at `backing_up`; share visibility = traced to
      the customer's own non-cancelled sources (fixes the old double-push duplication bug); remove
      `GET /api/me/links`

## 3. UI

- [x] 3.1 Admin links tab: share column shows bare clickable GP URLs (no box, note, assigned
      list, Assign/Edit buttons, EditShareDialog, AssignDialog); "+ GP share" dialog takes only the
      URL; `STATUS_FLOW` drops `new`; remove `assignLink`/`unassignLink`/`myLinks` from the API
      client; drop `"new"` from the admin route's search-params zod enum
- [x] 3.2 Customer dashboard: remove the "Your backed-up photos" section and `MyLink`;
      GP share links render inside each source row in "Your shared folders"; `STATUS_LABELS`
      drops `new`

## 4. Tests + docs

- [x] 4.1 `test/api.test.ts`: sources start `backing_up`; share create auto-advances + audits
      (exactly one status_change; no-op on second share); assignment endpoints gone (404/405);
      `/me/links` gone; traced share visible immediately (no assignment step); cancelled source
      hides itself + shares; db invariants reject `new` writes and assert `user_links` is gone;
      pagination seeds use `backing_up`
- [x] 4.2 `test/upgrade.test.ts`: 0003 upgrade-path describe — `new → backing_up` promotion,
      `user_links` drop, row/id/sequence preservation, `new` rejection + trigger liveness
- [x] 4.3 README + this openspec change (proposal/design/spec deltas/tasks)
- [x] 4.4 `npm run typecheck`, `npm run lint`, `npm test` green (53 tests)
