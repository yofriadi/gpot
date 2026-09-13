-- v4 rate card seed: every monetary rate of the v3 card HALVED (owner
-- decision, 2026 — "update the pricing to half of current"). Pure data;
-- the engine, brackets, and multipliers are untouched.
--
--   * photos 25 / 50 / 100 → 12 / 25 / 50  (25/2 = 12.5 → 12, rounded DOWN:
--     the only non-integer halving; cheapest for the customer)
--   * video 40/min → 20/min (×1 / ×1.5 / ×2 tiers are spec constants)
--   * per-video byte ceiling 3,000 → 1,500 IDR/GB
--   * fixed_job_fee_idr 0, bytes_free_gb 0, bounds 30/100/400 — unchanged
--     (fee and free band were already removed in v3; bounds mirror the
--     purchasable Google One capacities)
--   * bracket rates 12,000 / 6,000 / 4,000 / 1,500 → 6,000 / 3,000 / 2,000 / 750
--
-- Boundary invariant re-checked (bytes-only at the exact purchasable-tier
-- fills; ≤ 30 months of the tier's monthly price — check table mirrors
-- docs/pricing-reference.md, unit-tested in test/billing-unit.test.ts):
--   30 GB  →   180,000 ≤   435,000  (12.4 mo of 14,500)
--   100 GB →   390,000 ≤   960,000  (12.2 mo of 32,000)
--   400 GB →   990,000 ≤ 2,250,000  (13.2 mo of 75,000)
--   2 TB   → 2,190,000 ≤ 4,740,000  (13.9 mo of 158,000)
--   5 TB   → 4,440,000 ≤ 9,270,000  (14.4 mo of 309,000)
--
-- Data only: the v1/v2/v3 rows and every pinned quote are untouched; new
-- quotes price at v4 (the latest version). Editing via the admin dashboard
-- creates v5, v6, … as before. See docs/pricing-reference.md.

INSERT INTO `rate_cards` (
  `photo_bucket_1_idr`, `photo_bucket_2_idr`, `photo_bucket_3_idr`, `video_per_minute_idr`,
  `fixed_job_fee_idr`, `video_ceiling_per_gb_idr`, `bytes_free_gb`,
  `bytes_bracket_1_gb`, `bytes_bracket_2_gb`, `bytes_bracket_3_gb`,
  `bytes_rate_1_idr`, `bytes_rate_2_idr`, `bytes_rate_3_idr`, `bytes_rate_4_idr`
) VALUES (12, 25, 50, 20, 0, 1500, 0, 30, 100, 400, 6000, 3000, 2000, 750);
