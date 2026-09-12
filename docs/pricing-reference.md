# Pricing Reference — Byte-Based Pricing v3

Reference for the v3 pricing model (rate card v3, migration `0008_v3_rate_card.sql`; the v2 model and engine shipped via OpenSpec change `add-byte-based-pricing`, migration `0005_byte_based_pricing.sql`). The engine lives in `src/billing/pricing.ts` (pure, exact-integer); the Google One tier constants live in `src/billing/google-cost.ts`.

Every price knob below is **rate-card data** — admin-editable from the dashboard (Billing → Rate card). Adjusting any of them creates a new card version; quotes pin the version they were priced with; previous versions stay read-only. **A price change is never a code change.**

## What changed from v2 → v3 (and why)

|                    | v2 (migration 0005)            | v3 (migration 0008)                                                                                                                                       |
| ------------------ | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fixed job fee      | Rp 50.000                      | **0 (removed)** — the price scales purely with content; the steep first bracket (Rp 12.000/GB over (0,30]) carries the per-job work the fee used to cover |
| Free band          | 15 GB                          | **0 (removed)** — Google One's tiers are a comparison reference only; the pricing no longer mirrors its free tier                                         |
| Bracket rates      | 12.000 / 8.000 / 3.000 / 1.250 | **12.000 / 6.000 / 4.000 / 1.500** — retuned to round, speakable values (bounds unchanged: 30 / 100 / 400 GB mirror purchasable Google One capacities)    |
| Boundary invariant | ≤ 24 months                    | **≤ 30 months** — the guard is a regression bound against drift, not a marketing claim; quote views compute per-quote break-even months                   |

Items are unchanged: photos 25/50/100, video Rp 40/min (×1/×1.5/×2), per-video ceiling Rp 3.000/GB.

---

## 1. Component model

A quote's amount is the exact integer sum of the components:

```
amount_idr = fixed_fee_idr + items_idr + bytes_idr   // v3 seeds fixed_fee_idr = 0
```

| Component       | What it covers                                                                                                | Where computed              |
| --------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `fixed_fee_idr` | Per-job handling — **0 on v3** (zero semantics disable it)                                                    | `card.fixedJobFeeIdr`       |
| `items_idr`     | Photos by megapixel bucket + videos by duration × resolution multiplier, capped per video by the byte ceiling | `pricePhoto` / `priceVideo` |
| `bytes_idr`     | Progressive storage charge over the quote's total billable bytes                                              | `bytesChargeIdr`            |

All arithmetic is exact-integer (the ×1.5 multiplier is a num/den rational; each bracket applies a single final `ceil`). No fractional IDR can appear at any level. Null-bytes ledger rows price at their duration amount and contribute 0 to the billable bytes.

Rules that are **spec constants, not columns** (changing them is a spec change):

- Photo megapixel buckets: (0,12] / (12,50] / (50,∞) MP.
- Video resolution multipliers: **×1** (short side ≤720), **×1.5** (721–2159), **×2** (≥2160).

The bytes-bracket upper bounds are **rate-card columns** (`bytes_bracket_1..3_gb`), not constants: the v3 seed keeps 30 / 100 / 400 GB (decimal GB; 1 GB = 10⁹ bytes), mirroring Google One's purchasable capacities, and the admin can move them from the dashboard without an engine change.

## 2. Full knob table (v3 seeded defaults and derivations)

| Knob (column)                     | v3 default       | Derivation                                                                                                                            |
| --------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `fixed_job_fee_idr`               | **0 (disabled)** | removed in v3 — pure content scaling; first-bracket rate carries per-job work                                                         |
| `photo_bucket_1_idr` (≤12 MP)     | **Rp 25**        | marginal batch handling, ~Rp 3/MB at typical densities                                                                                |
| `photo_bucket_2_idr` (≤50 MP)     | **Rp 50**        | 2× bucket 1                                                                                                                           |
| `photo_bucket_3_idr` (>50 MP)     | **Rp 100**       | 4× bucket 1                                                                                                                           |
| `video_per_minute_idr`            | **Rp 40**        | normal 1080p ≈ 17 min/GB → items ≈ Rp 1.000/GB                                                                                        |
| `video_ceiling_per_gb_idr`        | **Rp 3.000**     | ~3× normal per-GB item value; binds only for low-bitrate clips (~⅓ of normal bitrate or less); **0 disables the cap**                 |
| `bytes_free_gb`                   | **0 (disabled)** | removed in v3 — Google's tiers are comparison-only; every GB charges from the first byte                                              |
| `bytes_bracket_1_gb`              | **30 GB**        | upper bound of the (0,30] bracket; mirrors Google One's 30 GB tier                                                                    |
| `bytes_bracket_2_gb`              | **100 GB**       | upper bound of the (30,100] bracket; mirrors Google One's 100 GB tier                                                                 |
| `bytes_bracket_3_gb`              | **400 GB**       | upper bound of the (100,400] bracket; mirrors Google One's 400 GB tier (the fourth is unbounded)                                      |
| `bytes_rate_1_idr` — (0,30] GB    | **Rp 12.000**    | the steep entry bracket carries the per-job work the fixed fee used to cover; a 30 GB fill totals 360.000 = 24.8 mo of the 30 GB tier |
| `bytes_rate_2_idr` — (30,100] GB  | **Rp 6.000**     | round half of the 100 GB tier's 24-month per-GB rate (24 × 32.000/100 = 7.680); 100 GB fill totals 780.000 = 24.4 mo                  |
| `bytes_rate_3_idr` — (100,400] GB | **Rp 4.000**     | round rate below the 400 GB tier's budget per-GB; 400 GB fill totals 1.980.000 = 26.4 mo of 75.000                                    |
| `bytes_rate_4_idr` — (400,∞) GB   | **Rp 1.500**     | round rate fitting both the 2 TB (27.7 mo) and 5 TB (28.7 mo) fills within the 30-month guard                                         |

Zero semantics: a knob of **0 disables** that component (fee 0 = no fee, ceiling 0 = uncapped videos, free 0 = no free band, rate 0 = free bracket). The migrations zero-fill the v1 card this way so v1-pinned drafts recompute byte-identically.

## 3. The boundary-invariant rule (normative)

> **The bytes charge at every exact purchasable-tier fill stays within 30 months of that tier's monthly price.**

The guard is a **regression bound against drift**, not a marketing claim — quote views compute per-quote break-even months from the live card, so no global months number appears anywhere. It keeps the one-time price honest ("a few years of Google's monthly cost, once") without forcing less-speakable rates.

Check table (v3 seeded rates, unit-tested in `test/billing-unit.test.ts`):

| Exact tier fill | Bytes charge | Tier monthly | 30-month budget | Fit         |
| --------------- | ------------ | ------------ | --------------- | ----------- |
| 30 GB           | 360.000      | Rp 14.500    | 435.000         | ✓ (24.8 mo) |
| 100 GB          | 780.000      | Rp 32.000    | 960.000         | ✓ (24.4 mo) |
| 400 GB          | 1.980.000    | Rp 75.000    | 2.250.000       | ✓ (26.4 mo) |
| 2 TB            | 4.380.000    | Rp 158.000   | 4.740.000       | ✓ (27.7 mo) |
| 5 TB            | 8.880.000    | Rp 309.000   | 9.270.000       | ✓ (28.7 mo) |

If you change a bracket rate, re-run the boundary-invariant unit test to verify the fills still fit the 30-month budget.

## 4. Bracket math (worked)

Brackets charge `(max(lower boundary, free), upper]` — a bracket whose upper boundary is ≤ the free band is empty. Each bracket is `ceil(rate × bytes_in_bracket / 10⁹)` with integer byte counts (bounded overshoot: ≤ 4 IDR per quote, one ceil per bracket).

- **42 GB** (v3: free 0, rates 12.000/6.000): 30 × 12.000 (the (0,30] bracket) + 12 × 6.000 (the (30,42] portion) = **360.000 + 72.000 = 432.000**
- **60 GB with rate 1 = 0**: 30 × 0 + 30 × 6.000 = **180.000**
- **60 GB with free band 50**: bracket 1 (upper 30 ≤ 50) is empty; bracket 2 charges (50,60] → 10 × 6.000 = **60.000**
- **8 GB** (free 0): 8 × 12.000 = **96.000** — every GB charges from the first byte on v3

Per-video byte ceiling: `ceil(video_ceiling_per_gb_idr × bytes / 10⁹)`, applied as `min(duration amount, ceiling)`. Example: a 200-minute 720p 0.5 GB clip has a duration amount of 200 × 40 = 8.000 but a ceiling of ceil(3.000 × 0.5) = **1.500** — the item charges 1.500. This binds only for long, low-bitrate clips (WhatsApp forwards, screen recordings), which is precisely the failure mode of duration-only pricing.

## 5. Google One tier table (provenance)

The reference shown next to every quote — the **cheapest covering real Google One Indonesia plan's monthly price** vs the one-time service price, plus a break-even months line — is display-only and never part of the charged amount. Above 2 TB it is the cheaper of `ceil(bytes/2 TB) × 158.000` and `ceil(bytes/5 TB) × 309.000`.

| Tier    | Capacity | Monthly (IDR) |
| ------- | -------- | ------------- |
| Free    | 15 GB    | 0             |
| Basic   | 30 GB    | 14.500        |
| Lite    | 100 GB   | 32.000        |
| AI Plus | 400 GB   | 75.000        |
| —       | 2 TB     | 158.000       |
| AI Pro  | 5 TB     | 309.000       |

**Provenance:** Google One Indonesia lineup as of **July 2026**, verified via Indonesian press coverage of the July 2026 reshuffle; Google's official plans page (one.google.com) is the source of truth. Prices already shifted in **April 2025** (200 GB Standard, Rp 48.000, retired) and across **2025–2026** (400 GB added at constant price in June 2026 — the 200 GB capacity doubled; 5 TB added with Google AI Pro). **If Google reprices, update the constants in `src/billing/google-cost.ts` (`GOOGLE_ONE_TIERS`) — a one-constant code change noted in the runbook (§5).** Decimal units throughout: 1 GB = 10⁹ bytes, 1 TB = 10¹² bytes, as Google One markets them.

Break-even months: `ceil(service amount ÷ monthly cost)` — whole months, always rounded up (400.000 ÷ 32.000 = 12.5 → 13). No break-even is shown within the free 15 GB band (Rp 0 — honest: Google is free there; the quote sells the service) or for sources with no quote (live-ledger reference).

Reference inputs resolve deterministically: **active quote (draft or issued) → latest non-void quote → live ledger bytes**. Quote-derived references use the quote's _frozen_ bytes and amount, so stale-quote views never drift when the ledger grows.

## 6. Worked example: the test folder

The folder that exposed v1's failure: 6 videos, 1.9 GB total, 762 billable minutes (~127 min and ~0.32 GB each, 720p ×1 → duration amount 127 × 40 = 5.080 ≈ 5.100 per video).

| Component | Math                                         | Amount          |
| --------- | -------------------------------------------- | --------------- |
| Fixed fee | v3: removed                                  | 0               |
| Items     | 6 × min(5.100, ceil(3.000 × 0.32)) = 6 × 960 | 5.760           |
| Bytes     | 1.9 GB × 12.000 (no free band)               | ≈ 22.800        |
| **Total** |                                              | **≈ Rp 28.500** |

Versus **Rp 762.000** under v1 (which priced the same folder ~27× too high) and Rp 55.760 under v2 (which charged a fixed fee the model no longer carries). The exact figure depends on the per-file byte rounding; the panel shows the precise split. On v3, the same folder's **Google reference is the free 15 GB tier** — no break-even line; the quote sells the service (migration work + permanent second copy).

## 6a. Break-even table across library sizes (v3 seeded rates)

| Library | Bytes charge | Covering tier | Tier monthly | Bytes-only break-even             |
| ------- | ------------ | ------------- | ------------ | --------------------------------- |
| 8 GB    | 96.000       | Free 15 GB    | Rp 0         | — (Google is free; no line shown) |
| 42 GB   | 432.000      | 100 GB        | Rp 32.000    | 13.5 → 14 months                  |
| 60 GB   | 504.000      | 100 GB        | Rp 32.000    | 15.75 → 16 months                 |
| 100 GB  | 780.000      | 100 GB        | Rp 32.000    | 24.4 months                       |
| 250 GB  | 1.380.000    | 400 GB        | Rp 75.000    | 18.4 months                       |
| 400 GB  | 1.980.000    | 400 GB        | Rp 75.000    | 26.4 months                       |
| 2 TB    | 4.380.000    | 2 TB          | Rp 158.000   | 27.7 months                       |
| 5 TB    | 8.880.000    | 5 TB          | Rp 309.000   | 28.7 months                       |

(Bytes-only; items add on top and are computed per quote — typical mixed libraries run ~14–30 months of their covering tier. Photo-dense libraries can exceed it; the break-even shown to the customer is always the per-quote computed value, never a global claim.)

## 7. Adjusting prices later (no implementation work)

1. Admin → **Billing** → **Rate card**.
2. Edit any knob (fee, photo buckets, video/min, ceiling, free band, bracket bounds, bracket rates). Zeros disable; only photo megapixel buckets and video resolution multipliers stay fixed (spec constants).
3. **Save as new version** — this creates v4, v5, … ; the edit is audit-logged (`rate_card.create`).
4. New quotes price at the new version; existing quotes keep their pinned version and frozen amounts.

If you change bracket rates or bounds, re-run `pnpm test` — the boundary-invariant unit test verifies every tier fill still fits its 30-month budget under the _current seeded_ values; update the test's `V3_CARD` fixture if the seed itself is being revised deliberately.
