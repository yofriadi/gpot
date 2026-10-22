-- Migration 0014: clean-room 4-tier photo pricing column.
-- Nullable: NULL = legacy 3-tier card ((0,12], (12,50], (50,∞) MP) with fixed fee & bytes brackets.
--           NOT NULL = clean-room 4-tier card ((0,4], (4,14], (14,36], (36,∞) MP) with zero fee & zero storage tier.
ALTER TABLE `rate_cards` ADD `photo_bucket_4_idr` integer;