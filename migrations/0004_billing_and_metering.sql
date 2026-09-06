-- Billing & metering (openspec add-billing-and-metering):
--   * `links` gains the billing gate flags (billing_ok, billing_unsettled),
--     the cancellation timestamp (reopen billing discriminator), and the
--     leased, resumable Drive-inspection state machine fields.
--   * New tables: ledger_entries (metering), rate_cards (versioned pricing),
--     quotes (single-active lifecycle), payments (manual v1 recording).
--   * Partial unique index: at most one ACTIVE (draft|issued) quote/source.
--   * Composite unique: one ledger entry per file per source.
-- Existing sources default to billing_ok = 0 (gate closed until first
-- payment); nothing else is backfilled. Table creation order follows FK
-- dependencies: rate_cards → quotes → payments → ledger_entries.

CREATE TABLE `rate_cards` (
	`version` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`photo_bucket_1_idr` integer NOT NULL,
	`photo_bucket_2_idr` integer NOT NULL,
	`photo_bucket_3_idr` integer NOT NULL,
	`video_per_minute_idr` integer NOT NULL,
	`created_by` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);

--> statement-breakpoint
CREATE TABLE `quotes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source_link_id` integer NOT NULL,
	`rate_card_version` integer NOT NULL,
	`photo_count` integer NOT NULL,
	`video_count` integer NOT NULL,
	`bytes` integer NOT NULL,
	`amount_idr` integer NOT NULL,
	`status` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`issued_at` text,
	`paid_at` text,
	`overrides` text,
	FOREIGN KEY (`source_link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`rate_card_version`) REFERENCES `rate_cards`(`version`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "quotes_status_check" CHECK("quotes"."status" IN ('draft', 'issued', 'paid', 'void', 'stale'))
);

--> statement-breakpoint
-- Single active quote per source: the active quote is draft|issued; stale
-- is NOT active (billing spec: "Quote generation and single active quote").
CREATE UNIQUE INDEX `quotes_one_active_per_source` ON `quotes` (`source_link_id`) WHERE status IN ('draft', 'issued');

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
	FOREIGN KEY (`source_link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE no action
);

--> statement-breakpoint
-- One ledger entry per file per source.
CREATE UNIQUE INDEX `ledger_entries_source_file_unique` ON `ledger_entries` (`source_link_id`,`drive_file_id`);

--> statement-breakpoint
ALTER TABLE `links` ADD `billing_ok` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
ALTER TABLE `links` ADD `billing_unsettled` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
ALTER TABLE `links` ADD `cancelled_at` text;

--> statement-breakpoint
ALTER TABLE `links` ADD `inspection_state` text DEFAULT 'idle' NOT NULL
	CHECK (`inspection_state` IN ('idle', 'running', 'failed'));

--> statement-breakpoint
ALTER TABLE `links` ADD `lease_owner` text;

--> statement-breakpoint
ALTER TABLE `links` ADD `lease_expires_at` text;

--> statement-breakpoint
ALTER TABLE `links` ADD `pass_started_at` text;

--> statement-breakpoint
ALTER TABLE `links` ADD `next_page_token` text;

--> statement-breakpoint
ALTER TABLE `links` ADD `folder_queue` text;

--> statement-breakpoint
ALTER TABLE `links` ADD `folders_walked` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
ALTER TABLE `links` ADD `last_completed_inspection_at` text;

--> statement-breakpoint
ALTER TABLE `links` ADD `failed_reason` text;

--> statement-breakpoint
-- Seed the draft rate card (task 2.1): photos ≤12MP 2000 / ≤50MP 4000 /
-- >50MP 6000 IDR; video 1000 IDR per billable minute (×1 / ×1.5 / ×2 tiers
-- are fixed by the pricing spec). Draft defaults — the owner revises via the
-- admin rate-card editor, which creates new versions.
INSERT INTO `rate_cards` (`photo_bucket_1_idr`, `photo_bucket_2_idr`, `photo_bucket_3_idr`, `video_per_minute_idr`)
VALUES (2000, 4000, 6000, 1000);
