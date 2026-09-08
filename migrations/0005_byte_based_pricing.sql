-- Byte-based pricing v2 (openspec add-byte-based-pricing):
--   * `rate_cards` gains seven pricing knobs, all NOT NULL DEFAULT 0:
--     fixed job fee, per-video byte-ceiling rate (Rp/GB, 0 = uncapped),
--     free-bytes band (GB), and the four bytes-bracket per-GB rates
--     ((free,30] / (30,100] / (100,400] / (400,∞) GB).
--   * `quotes` gains the frozen component breakdown fixed_fee_idr /
--     items_idr / bytes_idr. amount_idr = fixed + items + bytes and remains
--     authoritative for payment matching; existing rows default 0/0/0 and are
--     never recomputed (amount_idr untouched).
-- Bracket boundaries (15/30/100/400 GB) and resolution multipliers (×1/×1.5/×2)
-- are spec constants fixed by the pricing spec — deliberately NOT columns.
--
-- Backward compatibility: existing rate-card rows are zero-filled (fee 0,
-- ceiling 0 = uncapped, bytes free), so quotes pinned to v1 recompute
-- byte-identically under the extended engine. The v2 seed below carries the
-- recommended defaults (see docs/pricing-reference.md for derivations).

ALTER TABLE `rate_cards` ADD `fixed_job_fee_idr` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
ALTER TABLE `rate_cards` ADD `video_ceiling_per_gb_idr` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
ALTER TABLE `rate_cards` ADD `bytes_free_gb` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
ALTER TABLE `rate_cards` ADD `bytes_rate_1_idr` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
ALTER TABLE `rate_cards` ADD `bytes_rate_2_idr` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
ALTER TABLE `rate_cards` ADD `bytes_rate_3_idr` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
ALTER TABLE `rate_cards` ADD `bytes_rate_4_idr` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
ALTER TABLE `quotes` ADD `fixed_fee_idr` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
ALTER TABLE `quotes` ADD `items_idr` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
ALTER TABLE `quotes` ADD `bytes_idr` integer DEFAULT 0 NOT NULL;

--> statement-breakpoint
-- Seed the v2 rate card with the recommended defaults (task 1.2):
--   fixed fee 50,000 (per-job handling);
--   photos 25 / 50 / 100 IDR (marginal batch handling);
--   video 40 IDR/min (≈ Rp 1,000/GB at normal 1080p bitrate);
--   per-video byte ceiling 3,000 IDR/GB (~3× the per-GB item value;
--     0 disables);
--   free band 15 GB (mirrors Google One's free tier);
--   bracket rates 12,000 / 8,000 / 3,000 / 1,250 IDR per GB for
--     (15,30] / (30,100] / (100,400] / (400,∞) GB — derived so the bytes
--     charge at every exact purchasable-tier fill stays within 24 months of
--     that tier's monthly price (boundary invariant; check table in
--     docs/pricing-reference.md).
-- Editing via the admin dashboard creates v3, v4, … as before; quotes pin
-- versions; previous versions stay read-only.
INSERT INTO `rate_cards` (
  `photo_bucket_1_idr`, `photo_bucket_2_idr`, `photo_bucket_3_idr`, `video_per_minute_idr`,
  `fixed_job_fee_idr`, `video_ceiling_per_gb_idr`, `bytes_free_gb`,
  `bytes_rate_1_idr`, `bytes_rate_2_idr`, `bytes_rate_3_idr`, `bytes_rate_4_idr`
) VALUES (25, 50, 100, 40, 50000, 3000, 15, 12000, 8000, 3000, 1250);
