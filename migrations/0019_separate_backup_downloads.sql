-- Separate backup download request flow and rolling-window trigger limits.
-- Additive migration only: adds per-order admin bonus credits and a dedicated
-- download requests table with DB-enforced single-active-request and HTTPS-URL
-- invariants. Base quote/payment tables and triggers remain untouched.

ALTER TABLE `separate_backup_orders` ADD COLUMN `extra_download_credits` integer DEFAULT 0 NOT NULL CHECK(`extra_download_credits` >= 0);--> statement-breakpoint

CREATE TABLE `separate_backup_download_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`order_row_id` integer NOT NULL,
	`source_link_id` integer NOT NULL,
	`customer_id` integer NOT NULL,
	`status` text DEFAULT 'requested' NOT NULL,
	`customer_note` text,
	`operator_note` text,
	`download_url` text,
	`expires_at` text,
	`used_bonus_credit` integer DEFAULT 0 NOT NULL,
	`fulfilled_by` integer,
	`fulfilled_at` text,
	`download_count` integer DEFAULT 0 NOT NULL,
	`last_downloaded_at` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`order_row_id`) REFERENCES `separate_backup_orders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`customer_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`fulfilled_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "sb_dl_req_status_check" CHECK("separate_backup_download_requests"."status" IN ('requested', 'ready', 'expired', 'cancelled')),
	CONSTRAINT "sb_dl_req_url_https_check" CHECK("separate_backup_download_requests"."download_url" IS NULL OR "separate_backup_download_requests"."download_url" LIKE 'https://%'),
	CONSTRAINT "sb_dl_req_ready_fields_check" CHECK("separate_backup_download_requests"."status" != 'ready' OR ("separate_backup_download_requests"."download_url" IS NOT NULL AND "separate_backup_download_requests"."expires_at" IS NOT NULL)),
	CONSTRAINT "sb_dl_req_bonus_bool_check" CHECK("separate_backup_download_requests"."used_bonus_credit" IN (0, 1)),
	CONSTRAINT "sb_dl_req_download_count_check" CHECK("separate_backup_download_requests"."download_count" >= 0)
);--> statement-breakpoint

CREATE UNIQUE INDEX `separate_backup_download_requests_one_active` ON `separate_backup_download_requests` (`order_row_id`) WHERE status IN ('requested', 'ready');--> statement-breakpoint
CREATE INDEX `separate_backup_download_requests_order_created` ON `separate_backup_download_requests` (`order_row_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `separate_backup_download_requests_status_created` ON `separate_backup_download_requests` (`status`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `separate_backup_download_requests_source` ON `separate_backup_download_requests` (`source_link_id`,`id`);
