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
	FOREIGN KEY (`source_link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "links_type_check" CHECK("links"."type" IN ('source', 'gp_share')),
	CONSTRAINT "links_url_https_check" CHECK("links"."url" LIKE 'https://%'),
	CONSTRAINT "links_status_values_check" CHECK("links"."status" IS NULL OR "links"."status" IN ('new', 'backing_up', 'backed_up', 'cancelled')),
	CONSTRAINT "links_status_source_only_check" CHECK("links"."type" = 'source' OR "links"."status" IS NULL),
	CONSTRAINT "links_customer_source_check" CHECK(("links"."type" = 'source' AND "links"."customer_id" IS NOT NULL) OR ("links"."type" = 'gp_share' AND "links"."customer_id" IS NULL)),
	CONSTRAINT "links_source_ref_share_only_check" CHECK("links"."type" = 'gp_share' OR "links"."source_link_id" IS NULL)
);
--> statement-breakpoint
CREATE TABLE `user_links` (
	`user_id` integer NOT NULL,
	`link_id` integer NOT NULL,
	PRIMARY KEY(`user_id`, `link_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`link_id`) REFERENCES `links`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`email` text NOT NULL,
	`name` text NOT NULL,
	`role` text DEFAULT 'customer' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	CONSTRAINT "users_role_check" CHECK("users"."role" IN ('admin', 'customer'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);