-- Source-of-truth invariants (openspec add-photo-backup-portal, tasks 5.8–5.10):
--   * gp_share links MUST trace to a source link (required, immutable).
--   * A source link's owning customer is immutable.
--   * The links registry is append-only: no DELETE, ever.
--   * gp_share→source self-FK becomes restrictive (no action) — defense in
--     depth once deletes are blocked.
--
-- SQLite cannot ALTER CHECK constraints or FK actions, so `links` is
-- rebuilt. The rebuild must work inside D1's per-file batch transaction,
-- where PRAGMA foreign_keys is a no-op (FK enforcement stays ON) and
-- ALTER TABLE ... RENAME re-parses every trigger in the schema (which
-- fails while `links` is absent — the user_links triggers reference it).
-- Therefore, no rename:
--   1. stash user_links + links rows in scratch tables (FK-safe: children
--      are emptied before the parent drop, so nothing can cascade away);
--   2. DROP the old `links` (its triggers die with it) and CREATE the new
--      one directly under the final name with the restrictive self-FK;
--   3. restore rows — sources first, then shares (self-FK resolves);
--   4. recreate the 0001 links triggers + the new invariants;
--   5. restore assignments (user_links triggers re-validate every row) and
--      drop the scratch tables.
--
-- The DB is pre-production, so standalone gp_share rows (created before
-- traceability became required) are discarded to enable the NOT NULL.

--> statement-breakpoint
-- Discard pre-existing standalone gp_share rows and their assignments.
DELETE FROM user_links
WHERE link_id IN (
  SELECT id FROM links WHERE type = 'gp_share' AND source_link_id IS NULL
);

--> statement-breakpoint
DELETE FROM links WHERE type = 'gp_share' AND source_link_id IS NULL;

--> statement-breakpoint
-- Stash the AUTOINCREMENT high-water mark before the drop: recreating the
-- table restarts the sequence at the max SURVIVING row id, so if the
-- discarded standalone shares held the highest legacy ids, a later link
-- would reuse one of them and stale audit_log.entity_id values would point
-- at an unrelated new row. Restored below.
CREATE TABLE links_migration_sequence AS
SELECT COALESCE(MAX((SELECT seq FROM sqlite_sequence WHERE name = 'links')), (SELECT MAX(id) FROM links)) AS seq;

-- Re-assert the 0001 single-admin partial unique index: some databases
-- recorded the original 0001 as applied before this index was added to
-- that file (it now lives in both; IF NOT EXISTS makes this idempotent).
CREATE UNIQUE INDEX IF NOT EXISTS users_single_admin ON users(role) WHERE role = 'admin';
-- Stash both tables: emptying user_links first means the DROP below cannot
-- cascade anything away.
CREATE TABLE links_migration_assignments AS SELECT * FROM user_links;

--> statement-breakpoint
DELETE FROM user_links;

--> statement-breakpoint
CREATE TABLE links_migration_links AS SELECT * FROM links;

--> statement-breakpoint
DROP TABLE links;

--> statement-breakpoint
-- New `links`: restrictive self-FK + conditional NOT NULL on source_link_id
-- for gp_share (strengthened check). Unqualified CHECK columns on purpose —
-- this table is never renamed.
CREATE TABLE `links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL,
	`url` text NOT NULL,
	`title` text NOT NULL,
	`note` text,
	`status` text,
	`customer_id` integer,
	`source_link_id` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "links_type_check" CHECK("type" IN ('source', 'gp_share')),
	CONSTRAINT "links_url_https_check" CHECK("url" LIKE 'https://%'),
	CONSTRAINT "links_status_values_check" CHECK("status" IS NULL OR "status" IN ('new', 'backing_up', 'backed_up', 'cancelled')),
	CONSTRAINT "links_status_source_only_check" CHECK("type" = 'source' OR "status" IS NULL),
	CONSTRAINT "links_customer_source_check" CHECK(("type" = 'source' AND "customer_id" IS NOT NULL) OR ("type" = 'gp_share' AND "customer_id" IS NULL)),
	CONSTRAINT "links_source_ref_share_only_check" CHECK(("type" = 'gp_share' AND "source_link_id" IS NOT NULL) OR ("type" = 'source' AND "source_link_id" IS NULL))
);

--> statement-breakpoint
-- Restore sources first (self-FK is NULL for them), then shares (they
-- reference already-restored sources). Original ids are preserved.
INSERT INTO `links` SELECT * FROM links_migration_links WHERE type = 'source';

--> statement-breakpoint
INSERT INTO `links` SELECT * FROM links_migration_links WHERE type = 'gp_share';

--> statement-breakpoint
-- Restore the sequence high-water mark. SQLite creates a sqlite_sequence
-- row (value 0) for ANY insert statement on an AUTOINCREMENT table — even
-- one that copies zero rows — so "row exists" cannot distinguish a
-- pre-set sequence. Clear and set unconditionally instead: the stash is
-- MAX(old sequence, old max id), which is >= anything repopulation can
-- have set, so this never lowers the mark. NULL stash (empty legacy table)
-- leaves sqlite_sequence clean.
DELETE FROM sqlite_sequence WHERE name = 'links';
INSERT INTO sqlite_sequence (name, seq)
SELECT 'links', seq FROM links_migration_sequence WHERE seq IS NOT NULL;

DROP TABLE links_migration_links;
DROP TABLE links_migration_sequence;

--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- Recreate the 0001 triggers that lived ON links (DROP TABLE removed them).
-- ---------------------------------------------------------------------------

-- Source links must always carry a status.
CREATE TRIGGER IF NOT EXISTS links_source_status_required_insert
BEFORE INSERT ON links
WHEN NEW.type = 'source' AND NEW.status IS NULL
BEGIN
  SELECT RAISE(ABORT, 'source links require a status');
END;

--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS links_source_status_required_update
BEFORE UPDATE ON links
WHEN NEW.type = 'source' AND NEW.status IS NULL
BEGIN
  SELECT RAISE(ABORT, 'source links require a status');
END;

--> statement-breakpoint
-- A gp_share's source reference must point at a source link (and not itself).
CREATE TRIGGER IF NOT EXISTS links_source_ref_type_insert
BEFORE INSERT ON links
WHEN NEW.source_link_id IS NOT NULL AND (
  SELECT type FROM links WHERE id = NEW.source_link_id
) IS NOT 'source'
BEGIN
  SELECT RAISE(ABORT, 'source_link_id must reference a source link');
END;

--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS links_source_ref_type_update
BEFORE UPDATE ON links
WHEN NEW.source_link_id IS NOT NULL AND (
  NEW.source_link_id = NEW.id OR
  (SELECT type FROM links WHERE id = NEW.source_link_id) IS NOT 'source'
)
BEGIN
  SELECT RAISE(ABORT, 'source_link_id must reference a source link');
END;

--> statement-breakpoint
-- A link must not change its type (would invalidate references and status).
CREATE TRIGGER IF NOT EXISTS links_type_immutable
BEFORE UPDATE ON links
WHEN NEW.type <> OLD.type
BEGIN
  SELECT RAISE(ABORT, 'link type is immutable');
END;

--> statement-breakpoint
-- A source link's owning customer must actually be a customer (not the admin).
CREATE TRIGGER IF NOT EXISTS links_customer_role_insert
BEFORE INSERT ON links
WHEN NEW.customer_id IS NOT NULL AND (
  SELECT role FROM users WHERE id = NEW.customer_id
) IS NOT 'customer'
BEGIN
  SELECT RAISE(ABORT, 'customer_id must reference a customer');
END;

--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS links_customer_role_update
BEFORE UPDATE ON links
WHEN NEW.customer_id IS NOT NULL AND (
  SELECT role FROM users WHERE id = NEW.customer_id
) IS NOT 'customer'
BEGIN
  SELECT RAISE(ABORT, 'customer_id must reference a customer');
END;

--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- New invariants.
-- ---------------------------------------------------------------------------

-- A gp_share's source reference is set at creation and immutable; a wrong
-- share link is unassigned and recreated, never re-pointed.
CREATE TRIGGER IF NOT EXISTS links_source_link_id_immutable
BEFORE UPDATE ON links
WHEN OLD.type = 'gp_share' AND OLD.source_link_id IS NOT NEW.source_link_id
BEGIN
  SELECT RAISE(ABORT, 'gp_share source_link_id is immutable');
END;

--> statement-breakpoint
-- A source link's owning customer is set at creation and immutable; a wrong
-- ownership is cancelled and recreated, never reassigned.
CREATE TRIGGER IF NOT EXISTS links_customer_id_immutable
BEFORE UPDATE ON links
WHEN OLD.type = 'source' AND OLD.customer_id IS NOT NEW.customer_id
BEGIN
  SELECT RAISE(ABORT, 'source customer_id is immutable');
END;

--> statement-breakpoint
-- The registry is append-only: no DELETE on links. Retirement is status
-- 'cancelled' for sources and unassignment for gp_share links.
CREATE TRIGGER IF NOT EXISTS links_no_delete
BEFORE DELETE ON links
BEGIN
  SELECT RAISE(ABORT, 'links are append-only and cannot be deleted');
END;

--> statement-breakpoint
-- Restore assignments: the surviving user_links triggers re-validate every
-- row (only gp_share links to customer users — the discard above removed
-- any standalone-share assignments from the stash).
INSERT INTO user_links SELECT * FROM links_migration_assignments;

--> statement-breakpoint
DROP TABLE links_migration_assignments;
