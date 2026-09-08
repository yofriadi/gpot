-- Login codes for email-code login (openspec add-email-code-login):
--   * `login_codes` — one active code per email (PK), hashed at rest:
--     code_hash = SHA-256(salt || code); the plaintext is never stored.
--     Timestamps are epoch-ms integers (see src/db/schema.ts for why).
--   * `login_code_sends` — the TEST transport's send record: written only by
--     the test email transport (gated on EMAIL_TRANSPORT=test) so the suite
--     can read "what the user would have received" from the shared D1.
--     Empty forever in production; Resend is never called in tests.
--
-- Additive only: no changes to existing tables (rollback = drop both tables).
-- login_code_sends DDL ships here because test D1 is built solely from
-- migrations/ (vitest.config.ts -> TEST_MIGRATIONS -> test/setup.ts).

CREATE TABLE `login_codes` (
	`email` text PRIMARY KEY NOT NULL,
	`code_hash` text NOT NULL,
	`salt` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`expires_at` integer NOT NULL,
	`sent_at` integer NOT NULL,
	`window_started_at` integer NOT NULL,
	`window_count` integer DEFAULT 0 NOT NULL,
	`daily_started_at` integer NOT NULL,
	`daily_count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `login_code_sends` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`email` text NOT NULL,
	`code` text NOT NULL,
	`sent_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `login_code_sends_email_idx` ON `login_code_sends` (`email`);
