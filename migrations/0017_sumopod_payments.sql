-- SumoPod Managed Payment checkout sessions (online QRIS payments).
-- Additive table: tracks hosted payment links created against issued quotes
-- and reconciles incoming webhooks idempotently without modifying existing
-- quote/payment tables or revision triggers.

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
	CONSTRAINT "payment_sessions_status_check" CHECK("payment_sessions"."status" IN ('pending', 'completed', 'completed_unapplied', 'failed', 'expired')),
	CONSTRAINT "payment_sessions_url_https_check" CHECK("payment_sessions"."payment_link_url" LIKE 'https://%')
);--> statement-breakpoint
CREATE UNIQUE INDEX `payment_sessions_provider_payment_unique` ON `payment_sessions` (`provider`,`provider_payment_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `payment_sessions_order_id_unique` ON `payment_sessions` (`order_id`);--> statement-breakpoint
CREATE INDEX `payment_sessions_quote_status` ON `payment_sessions` (`quote_id`,`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `payment_sessions_source` ON `payment_sessions` (`source_link_id`,`id`);
