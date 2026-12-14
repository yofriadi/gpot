-- Canonical clean initial schema for gpot (single-price unified backup model).
-- Tables: users, links, audit_log, rate_cards, quotes, payments, ledger_entries, payment_sessions.
-- Includes all row/cross-row invariant triggers, hot-path indexes, and initial v1 rate card
-- synced with PUBLISHED_RATE_CARD (flat byte + file-handling pricing).

CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`email` text NOT NULL,
	`name` text NOT NULL,
	`role` text DEFAULT 'customer' NOT NULL,
	`google_sub` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	CONSTRAINT "users_role_check" CHECK("role" IN ('admin', 'customer'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_google_sub_unique` ON `users` (`google_sub`);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_single_admin` ON `users` (`role`) WHERE role = 'admin';
--> statement-breakpoint
CREATE TRIGGER `users_role_immutable`
BEFORE UPDATE OF role ON users
WHEN NEW.role <> OLD.role
BEGIN
  SELECT RAISE(ABORT, 'user role is immutable');
END;
--> statement-breakpoint
CREATE TABLE `links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL,
	`url` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`status` text,
	`customer_id` integer,
	`source_link_id` integer,
	`billing_ok` integer DEFAULT 0 NOT NULL,
	`billing_unsettled` integer DEFAULT 0 NOT NULL,
	`ledger_revision` integer DEFAULT 0 NOT NULL,
	`cancelled_at` text,
	`inspection_state` text DEFAULT 'idle' NOT NULL,
	`lease_owner` text,
	`lease_expires_at` text,
	`pass_started_at` text,
	`next_page_token` text,
	`folder_queue` text,
	`folders_walked` integer DEFAULT 0 NOT NULL,
	`last_completed_inspection_at` text,
	`failed_reason` text,
	`archived_at` text,
	`broken_link_reported_at` text,
	`broken_link_report_note` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "links_type_check" CHECK("type" IN ('source', 'gp_share')),
	CONSTRAINT "links_url_https_check" CHECK("url" LIKE 'https://%'),
	CONSTRAINT "links_status_values_check" CHECK("status" IS NULL OR "status" IN ('backing_up', 'backed_up', 'cancelled')),
	CONSTRAINT "links_status_source_only_check" CHECK("type" = 'source' OR "status" IS NULL),
	CONSTRAINT "links_customer_source_check" CHECK(("type" = 'source' AND "customer_id" IS NOT NULL) OR ("type" = 'gp_share' AND "customer_id" IS NULL)),
	CONSTRAINT "links_source_ref_share_only_check" CHECK(("type" = 'gp_share' AND "source_link_id" IS NOT NULL) OR ("type" = 'source' AND "source_link_id" IS NULL)),
	CONSTRAINT "links_inspection_state_check" CHECK("inspection_state" IN ('idle', 'running', 'failed')),
	CONSTRAINT "links_source_ops_only_check" CHECK("type" = 'source' OR ("archived_at" IS NULL AND "broken_link_reported_at" IS NULL AND "broken_link_report_note" IS NULL)),
	CONSTRAINT "links_broken_note_requires_report_check" CHECK("broken_link_report_note" IS NULL OR "broken_link_reported_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX `links_broken_reports` ON `links` (`broken_link_reported_at`, `id`) WHERE type = 'source' AND broken_link_reported_at IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER `links_source_status_required_insert`
BEFORE INSERT ON links
WHEN NEW.type = 'source' AND NEW.status IS NULL
BEGIN
  SELECT RAISE(ABORT, 'source links require a status');
END;
--> statement-breakpoint
CREATE TRIGGER `links_source_status_required_update`
BEFORE UPDATE ON links
WHEN NEW.type = 'source' AND NEW.status IS NULL
BEGIN
  SELECT RAISE(ABORT, 'source links require a status');
END;
--> statement-breakpoint
CREATE TRIGGER `links_source_ref_type_insert`
BEFORE INSERT ON links
WHEN NEW.source_link_id IS NOT NULL AND (
  SELECT type FROM links WHERE id = NEW.source_link_id
) IS NOT 'source'
BEGIN
  SELECT RAISE(ABORT, 'source_link_id must reference a source link');
END;
--> statement-breakpoint
CREATE TRIGGER `links_source_ref_type_update`
BEFORE UPDATE ON links
WHEN NEW.source_link_id IS NOT NULL AND (
  NEW.source_link_id = NEW.id OR
  (SELECT type FROM links WHERE id = NEW.source_link_id) IS NOT 'source'
)
BEGIN
  SELECT RAISE(ABORT, 'source_link_id must reference a source link');
END;
--> statement-breakpoint
CREATE TRIGGER `links_type_immutable`
BEFORE UPDATE ON links
WHEN NEW.type <> OLD.type
BEGIN
  SELECT RAISE(ABORT, 'link type is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `links_customer_role_insert`
BEFORE INSERT ON links
WHEN NEW.customer_id IS NOT NULL AND (
  SELECT role FROM users WHERE id = NEW.customer_id
) IS NOT 'customer'
BEGIN
  SELECT RAISE(ABORT, 'customer_id must reference a customer');
END;
--> statement-breakpoint
CREATE TRIGGER `links_customer_role_update`
BEFORE UPDATE ON links
WHEN NEW.customer_id IS NOT NULL AND (
  SELECT role FROM users WHERE id = NEW.customer_id
) IS NOT 'customer'
BEGIN
  SELECT RAISE(ABORT, 'customer_id must reference a customer');
END;
--> statement-breakpoint
CREATE TRIGGER `links_source_link_id_immutable`
BEFORE UPDATE ON links
WHEN OLD.type = 'gp_share' AND OLD.source_link_id IS NOT NEW.source_link_id
BEGIN
  SELECT RAISE(ABORT, 'gp_share source_link_id is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `links_customer_id_immutable`
BEFORE UPDATE ON links
WHEN OLD.type = 'source' AND OLD.customer_id IS NOT NEW.customer_id
BEGIN
  SELECT RAISE(ABORT, 'source customer_id is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER `links_no_delete`
BEFORE DELETE ON links
BEGIN
  SELECT RAISE(ABORT, 'links are append-only and cannot be deleted');
END;
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`actor_user_id` integer NOT NULL,
	`action` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`detail` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audit_log_entity` ON `audit_log` (`entity_type`, `entity_id`, `action`, `id`);
--> statement-breakpoint
CREATE TABLE `rate_cards` (
	`version` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`per_gb_idr` integer NOT NULL,
	`min_order_idr` integer DEFAULT 0 NOT NULL,
	`created_by` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
-- Seed initial v1 rate card synced with PUBLISHED_RATE_CARD (single flat per-GB pricing).
INSERT INTO `rate_cards` (
	`per_gb_idr`, `min_order_idr`
) VALUES (5000, 10000);
--> statement-breakpoint
CREATE TABLE `quotes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source_link_id` integer NOT NULL,
	`rate_card_version` integer NOT NULL,
	`photo_count` integer NOT NULL,
	`video_count` integer NOT NULL,
	`bytes` integer NOT NULL,
	`amount_idr` integer NOT NULL,
	`fixed_fee_idr` integer DEFAULT 0 NOT NULL,
	`items_idr` integer DEFAULT 0 NOT NULL,
	`bytes_idr` integer DEFAULT 0 NOT NULL,
	`status` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`issued_at` text,
	`paid_at` text,
	`overrides` text,
	`item_breakdown_json` text,
	`ledger_revision` integer,
	FOREIGN KEY (`source_link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`rate_card_version`) REFERENCES `rate_cards`(`version`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "quotes_status_check" CHECK("status" IN ('draft', 'issued', 'paid', 'void', 'stale'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quotes_one_active_per_source` ON `quotes` (`source_link_id`) WHERE status IN ('draft', 'issued');
--> statement-breakpoint
CREATE INDEX `quotes_source_status` ON `quotes` (`source_link_id`, `status`);
--> statement-breakpoint
CREATE TABLE `payments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`quote_id` integer NOT NULL,
	`amount_idr` integer NOT NULL,
	`note` text,
	`recorded_by` integer NOT NULL,
	`recorded_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`quote_id`) REFERENCES `quotes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recorded_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `payments_quote` ON `payments` (`quote_id`, `id`);
--> statement-breakpoint
CREATE TABLE `ledger_entries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source_link_id` integer NOT NULL,
	`drive_file_id` text NOT NULL,
	`file_name` text NOT NULL,
	`mime` text NOT NULL,
	`bytes` integer,
	`width` integer,
	`height` integer,
	`duration_ms` integer,
	`drive_modified_time` text NOT NULL,
	`pending_metadata` integer DEFAULT 0 NOT NULL,
	`needs_review` integer DEFAULT 0 NOT NULL,
	`excluded` integer DEFAULT 0 NOT NULL,
	`metered_at` text NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`metadata_polled_at` text,
	FOREIGN KEY (`source_link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ledger_entries_source_file_unique` ON `ledger_entries` (`source_link_id`, `drive_file_id`);
--> statement-breakpoint
CREATE INDEX `ledger_entries_pending_poll` ON `ledger_entries` (`source_link_id`, `pending_metadata`, `metadata_polled_at`, `id`);
--> statement-breakpoint
CREATE TRIGGER `ledger_entry_revision`
AFTER UPDATE OF file_name, mime, bytes, width, height, duration_ms,
  drive_modified_time, pending_metadata, needs_review, excluded, metered_at
ON ledger_entries
WHEN NEW.file_name IS NOT OLD.file_name OR NEW.mime IS NOT OLD.mime
  OR NEW.bytes IS NOT OLD.bytes OR NEW.width IS NOT OLD.width
  OR NEW.height IS NOT OLD.height OR NEW.duration_ms IS NOT OLD.duration_ms
  OR NEW.drive_modified_time IS NOT OLD.drive_modified_time
  OR NEW.pending_metadata IS NOT OLD.pending_metadata
  OR NEW.needs_review IS NOT OLD.needs_review OR NEW.excluded IS NOT OLD.excluded
  OR NEW.metered_at IS NOT OLD.metered_at
BEGIN
  UPDATE ledger_entries SET revision = OLD.revision + 1 WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER `ledger_billable_insert_revision`
AFTER INSERT ON ledger_entries
WHEN NEW.pending_metadata = 0 AND NEW.needs_review = 0 AND NEW.excluded = 0
BEGIN
  UPDATE links SET ledger_revision = ledger_revision + 1 WHERE id = NEW.source_link_id;
END;
--> statement-breakpoint
CREATE TRIGGER `ledger_billable_update_revision`
AFTER UPDATE OF mime, bytes, width, height, duration_ms,
  pending_metadata, needs_review, excluded ON ledger_entries
WHEN (
  (OLD.pending_metadata = 0 AND OLD.needs_review = 0 AND OLD.excluded = 0)
  <> (NEW.pending_metadata = 0 AND NEW.needs_review = 0 AND NEW.excluded = 0)
) OR (
  NEW.pending_metadata = 0 AND NEW.needs_review = 0 AND NEW.excluded = 0
  AND (NEW.mime IS NOT OLD.mime OR NEW.bytes IS NOT OLD.bytes
    OR NEW.width IS NOT OLD.width OR NEW.height IS NOT OLD.height
    OR NEW.duration_ms IS NOT OLD.duration_ms)
)
BEGIN
  UPDATE links SET ledger_revision = ledger_revision + 1 WHERE id = NEW.source_link_id;
END;
--> statement-breakpoint
CREATE TRIGGER `ledger_billable_delete_revision`
AFTER DELETE ON ledger_entries
WHEN OLD.pending_metadata = 0 AND OLD.needs_review = 0 AND OLD.excluded = 0
BEGIN
  UPDATE links SET ledger_revision = ledger_revision + 1 WHERE id = OLD.source_link_id;
END;
--> statement-breakpoint
CREATE TABLE `payment_sessions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`quote_id` integer NOT NULL,
	`source_link_id` integer NOT NULL,
	`customer_id` integer NOT NULL,
	`provider` text DEFAULT 'sumopod' NOT NULL,
	`provider_payment_id` text NOT NULL,
	`order_id` text NOT NULL,
	`amount_idr` integer NOT NULL,
	`fee_idr` integer,
	`net_amount_idr` integer,
	`payment_method` text,
	`payment_link_url` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`expires_at` text NOT NULL,
	`paid_at` text,
	`settled_at` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`quote_id`) REFERENCES `quotes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`customer_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "payment_sessions_status_check" CHECK("status" IN ('pending', 'completed', 'completed_unapplied', 'failed', 'expired')),
	CONSTRAINT "payment_sessions_url_https_check" CHECK("payment_link_url" LIKE 'https://%')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payment_sessions_provider_payment_unique` ON `payment_sessions` (`provider`, `provider_payment_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `payment_sessions_order_id_unique` ON `payment_sessions` (`order_id`);
--> statement-breakpoint
CREATE INDEX `payment_sessions_quote_status` ON `payment_sessions` (`quote_id`, `status`, `expires_at`);
--> statement-breakpoint
CREATE INDEX `payment_sessions_source` ON `payment_sessions` (`source_link_id`, `id`);
