-- Simplify the share-link model and the status pipeline:
--   * Assignments are removed: a gp_share link is visible to exactly the
--     owner of its traced source — no user_links table anymore.
--   * The `new` status is gone: sources start (and are seeded) at
--     `backing_up`, and providing a gp_share link advances them to
--     `backed_up` (enforced in the API, not the DB).
--
-- SQLite cannot ALTER a CHECK constraint, so `links` must be rebuilt to drop
-- 'new' from links_status_values_check. Same approach as 0002:
--   1. promote any pre-existing 'new' sources to 'backing_up';
--   2. drop user_links (assignment is gone; its triggers die with it) —
--      BEFORE the rebuild so no child FK remains on `links`;
--   3. stash links rows + the AUTOINCREMENT high-water mark, DROP `links`
--      (its triggers die with it) and recreate it with the tightened CHECK;
--   4. restore rows — sources first, then shares (self-FK resolves);
--   5. recreate the links triggers and restore the sequence mark.

--> statement-breakpoint
-- Promote any pre-existing 'new' sources to 'backing_up'.
UPDATE links SET status = 'backing_up' WHERE type = 'source' AND status = 'new';

--> statement-breakpoint
-- Assignments are gone entirely. Drop user_links before the links rebuild so
-- nothing references the parent table while it is recreated.
DROP TABLE user_links;

--> statement-breakpoint
-- Stash the AUTOINCREMENT high-water mark before the drop: recreating the
-- table restarts the sequence at the max SURVIVING row id, so ids could be
-- reused that historical audit_log.entity_id values already reference.
CREATE TABLE links_migration_sequence AS
SELECT COALESCE(MAX((SELECT seq FROM sqlite_sequence WHERE name = 'links')), (SELECT MAX(id) FROM links)) AS seq;

--> statement-breakpoint
CREATE TABLE links_migration_links AS SELECT * FROM links;

--> statement-breakpoint
DROP TABLE links;

--> statement-breakpoint
-- Same shape as 0002's rebuild, minus 'new' in links_status_values_check.
-- Unqualified CHECK columns on purpose — this table is never renamed.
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
	CONSTRAINT "links_status_values_check" CHECK("status" IS NULL OR "status" IN ('backing_up', 'backed_up', 'cancelled')),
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
-- Restore the sequence high-water mark (see 0002 for the rationale; the
-- stash is MAX(old sequence, old max id) and can never lower the mark).
DELETE FROM sqlite_sequence WHERE name = 'links';
INSERT INTO sqlite_sequence (name, seq)
SELECT 'links', seq FROM links_migration_sequence WHERE seq IS NOT NULL;

DROP TABLE links_migration_links;
DROP TABLE links_migration_sequence;

--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- Recreate the links triggers (DROP TABLE removed them). Same set as 0002.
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
-- A gp_share's source reference is set at creation and immutable.
CREATE TRIGGER IF NOT EXISTS links_source_link_id_immutable
BEFORE UPDATE ON links
WHEN OLD.type = 'gp_share' AND OLD.source_link_id IS NOT NEW.source_link_id
BEGIN
  SELECT RAISE(ABORT, 'gp_share source_link_id is immutable');
END;

--> statement-breakpoint
-- A source link's owning customer is set at creation and immutable.
CREATE TRIGGER IF NOT EXISTS links_customer_id_immutable
BEFORE UPDATE ON links
WHEN OLD.type = 'source' AND OLD.customer_id IS NOT NEW.customer_id
BEGIN
  SELECT RAISE(ABORT, 'source customer_id is immutable');
END;

--> statement-breakpoint
-- The registry is append-only: no DELETE on links. Retirement is status
-- 'cancelled' for sources.
CREATE TRIGGER IF NOT EXISTS links_no_delete
BEFORE DELETE ON links
BEGIN
  SELECT RAISE(ABORT, 'links are append-only and cannot be deleted');
END;
