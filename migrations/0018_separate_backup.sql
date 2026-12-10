-- Separate backup add-on: dedicated versioned rate card, customer orders, and
-- SumoPod checkout sessions. Additive tables only — leaves base quote/payment
-- tables and ledger revision triggers completely untouched.

CREATE TABLE `separate_backup_rate_cards` (
	`version` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`photo_bucket_1_idr` integer NOT NULL,
	`photo_bucket_2_idr` integer NOT NULL,
	`photo_bucket_3_idr` integer NOT NULL,
	`photo_bucket_4_idr` integer NOT NULL,
	`video_per_minute_idr` integer NOT NULL,
	`video_ceiling_per_gb_idr` integer DEFAULT 0 NOT NULL,
	`created_by` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
CREATE TABLE `separate_backup_orders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source_link_id` integer NOT NULL,
	`base_quote_id` integer NOT NULL,
	`customer_id` integer NOT NULL,
	`rate_card_version` integer,
	`pricing_mode` text NOT NULL,
	`amount_idr` integer NOT NULL,
	`original_amount_idr` integer NOT NULL,
	`breakdown_json` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`paid_at` text,
	`completed_at` text,
	`payment_note` text,
	`recorded_by` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`source_link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`base_quote_id`) REFERENCES `quotes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`customer_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`rate_card_version`) REFERENCES `separate_backup_rate_cards`(`version`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recorded_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "separate_backup_orders_pricing_mode_check" CHECK("separate_backup_orders"."pricing_mode" IN ('half_default', 'rate_card')),
	CONSTRAINT "separate_backup_orders_status_check" CHECK("separate_backup_orders"."status" IN ('pending', 'paid', 'completed', 'cancelled'))
);--> statement-breakpoint
CREATE UNIQUE INDEX `separate_backup_orders_one_paid_per_quote` ON `separate_backup_orders` (`source_link_id`,`base_quote_id`) WHERE status IN ('paid', 'completed');--> statement-breakpoint
CREATE INDEX `separate_backup_orders_source_status` ON `separate_backup_orders` (`source_link_id`,`status`,`id`);--> statement-breakpoint
CREATE TABLE `separate_backup_payment_sessions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`order_row_id` integer NOT NULL,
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
	FOREIGN KEY (`order_row_id`) REFERENCES `separate_backup_orders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`customer_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "separate_backup_payment_sessions_status_check" CHECK("separate_backup_payment_sessions"."status" IN ('pending', 'completed', 'completed_unapplied', 'failed', 'expired')),
	CONSTRAINT "separate_backup_payment_sessions_url_https_check" CHECK("separate_backup_payment_sessions"."payment_link_url" LIKE 'https://%')
);--> statement-breakpoint
CREATE UNIQUE INDEX `separate_backup_payment_sessions_provider_payment_unique` ON `separate_backup_payment_sessions` (`provider`,`provider_payment_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `separate_backup_payment_sessions_order_id_unique` ON `separate_backup_payment_sessions` (`order_id`);--> statement-breakpoint
CREATE INDEX `separate_backup_payment_sessions_order_status` ON `separate_backup_payment_sessions` (`order_row_id`,`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `separate_backup_payment_sessions_source` ON `separate_backup_payment_sessions` (`source_link_id`,`id`);
