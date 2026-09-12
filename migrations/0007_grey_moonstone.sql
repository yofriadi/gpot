-- Amendment to 0005_byte_based_pricing (review follow-up): the bracket upper
-- bounds are rate-card columns (seed 30/100/400), not engine/spec constants,
-- so a price-card tune never touches the engine. This supersedes the 0005
-- comment that called the boundaries spec constants. Multipliers stay spec
-- constants. bounds are validated non-decreasing on write; engine clamps free
-- band past a boundary by construction.
ALTER TABLE `rate_cards` ADD `bytes_bracket_1_gb` integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE `rate_cards` ADD `bytes_bracket_2_gb` integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE `rate_cards` ADD `bytes_bracket_3_gb` integer DEFAULT 400 NOT NULL;