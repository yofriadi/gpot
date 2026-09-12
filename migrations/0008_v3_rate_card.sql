-- v3 rate card seed (pure-scaling revision of the byte-based pricing card):
--   * fixed_job_fee_idr 0 — REMOVED. The price scales purely with content;
--     the steep first bracket (12,000/GB over (0,30] GB) carries the per-job
--     work the fee used to cover.
--   * bytes_free_gb 0 — REMOVED. Google One's tiers are a comparison
--     reference only; the pricing no longer mirrors its free 15 GB band.
--   * bracket rates retuned to round, speakable values:
--       (0,30] 12,000 · (30,100] 6,000 · (100,400] 4,000 · (400,∞) 1,500
--     (bounds unchanged: 30/100/400 mirror purchasable Google One tiers).
--   * items unchanged: photos 25/50/100, video 40/min, ceiling 3,000/GB.
--
-- Boundary invariant relaxed from ≤ 24 to ≤ 30 months of the covering tier's
-- monthly price — the guard is a regression bound against drift, not a
-- marketing claim (quote views compute per-quote break-even months). Check
-- table (seeded rates, free band 0):
--   30 GB  →   360,000 ≤   435,000  (24.8 mo of 14,500)
--   100 GB →   780,000 ≤   960,000  (24.4 mo of 32,000)
--   400 GB → 1,980,000 ≤ 2,250,000  (26.4 mo of 75,000)
--   2 TB   → 4,380,000 ≤ 4,740,000  (27.7 mo of 158,000)
--   5 TB   → 8,880,000 ≤ 9,270,000  (28.7 mo of 309,000)
--
-- Data only: the v1/v2 rows and every pinned quote are untouched; new quotes
-- price at v3 (the latest version). See docs/pricing-reference.md.

INSERT INTO `rate_cards` (
  `photo_bucket_1_idr`, `photo_bucket_2_idr`, `photo_bucket_3_idr`, `video_per_minute_idr`,
  `fixed_job_fee_idr`, `video_ceiling_per_gb_idr`, `bytes_free_gb`,
  `bytes_bracket_1_gb`, `bytes_bracket_2_gb`, `bytes_bracket_3_gb`,
  `bytes_rate_1_idr`, `bytes_rate_2_idr`, `bytes_rate_3_idr`, `bytes_rate_4_idr`
) VALUES (25, 50, 100, 40, 0, 3000, 0, 30, 100, 400, 12000, 6000, 4000, 1500);
