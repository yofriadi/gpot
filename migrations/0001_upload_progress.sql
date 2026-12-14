-- Live upload progress snapshot per source link (fed by local lumen-cli wrapper).

CREATE TABLE `upload_progress` (
	`source_link_id` integer PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`total_items` integer DEFAULT 0 NOT NULL,
	`completed_items` integer DEFAULT 0 NOT NULL,
	`uploaded_items` integer DEFAULT 0 NOT NULL,
	`skipped_items` integer DEFAULT 0 NOT NULL,
	`failed_items` integer DEFAULT 0 NOT NULL,
	`total_bytes` integer DEFAULT 0 NOT NULL,
	`completed_bytes` integer DEFAULT 0 NOT NULL,
	`uploaded_bytes` integer DEFAULT 0 NOT NULL,
	`bytes_per_sec` integer,
	`eta_seconds` integer,
	`started_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`source_link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "upload_progress_status_check" CHECK("status" IN ('running', 'completed', 'partial', 'failed', 'cancelled')),
	CONSTRAINT "upload_progress_non_negative_check" CHECK("total_items" >= 0 AND "completed_items" >= 0 AND "uploaded_items" >= 0 AND "skipped_items" >= 0 AND "failed_items" >= 0 AND "total_bytes" >= 0 AND "completed_bytes" >= 0 AND "uploaded_bytes" >= 0 AND ("bytes_per_sec" IS NULL OR "bytes_per_sec" >= 0) AND ("eta_seconds" IS NULL OR "eta_seconds" >= 0))
);
