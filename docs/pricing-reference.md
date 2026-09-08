# Pricing Reference — Byte-Based Pricing v2

Reference for the v2 pricing model (OpenSpec change `add-byte-based-pricing`; implemented as rate card v2, migration `0005_byte_based_pricing.sql`). The engine lives in `src/billing/pricing.ts` (pure, exact-integer); the Google One tier constants live in `src/billing/google-cost.ts`.

Every price knob below is **rate-card data** — admin-editable from the dashboard (Billing → Rate card). Adjusting any of them creates a new card version; quotes pin the version they were priced with; previous versions stay read-only. **A price change is never a code change.**

---

## 1. Component model

A quote's amount is the exact integer sum of three components:

```
amount_idr = fixed_fee_idr + items_idr + bytes_idr
```

| Component | What it covers | Where computed |
|---|---|---|
| `fixed_fee_idr` | Per-job handling (pickup, communication, delivery) — added once per quote | `card.fixedJobFeeIdr` |
| `items_idr` | Photos by megapixel bucket + videos by duration × resolution multiplier, capped per video by the byte ceiling | `pricePhoto` / `priceVideo` |
| `bytes_idr` | Progressive storage charge over the quote's total billable bytes | `bytesChargeIdr` |

All arithmetic is exact-integer (the ×1.5 multiplier is a num/den rational; each bracket applies a single final `ceil`). No fractional IDR can appear at any level. Null-bytes ledger rows price at their duration amount and contribute 0 to the billable bytes.

Rules that are **spec constants, not columns** (changing them is a spec change):

- Photo megapixel buckets: (0,12] / (12,50] / (50,∞) MP.
- Video resolution multipliers: **×1** (short side ≤720), **×1.5** (721–2159), **×2** (≥2160).
- Bytes bracket boundaries: **15 / 30 / 100 / 400 GB** (decimal GB; 1 GB = 10⁹ bytes), mirroring Google One's purchasable capacities.

## 2. Full knob table (v2 seeded defaults and derivations)

| Knob (column) | v2 default | Derivation |
|---|---|---|
| `fixed_job_fee_idr` | **Rp 50.000** | ~30–60 min admin handling per job |
| `photo_bucket_1_idr` (≤12 MP) | **Rp 25** | marginal batch handling, ~Rp 3/MB at typical densities |
| `photo_bucket_2_idr` (≤50 MP) | **Rp 50** | 2× bucket 1 |
| `photo_bucket_3_idr` (>50 MP) | **Rp 100** | 4× bucket 1 |
| `video_per_minute_idr` | **Rp 40** | normal 1080p ≈ 17 min/GB → items ≈ Rp 1.000/GB |
| `video_ceiling_per_gb_idr` | **Rp 3.000** | ~3× normal per-GB item value; binds only for low-bitrate clips (~⅓ of normal bitrate or less); **0 disables the cap** |
| `bytes_free_gb` | **15 GB** | mirrors Google One's free tier |
| `bytes_rate_1_idr` — (15,30] GB | **Rp 12.000** | full-utilization 24-mo rate of the 30 GB tier is 24 × 14.500/30 = 11.600; rounded up to a clean 12.000 (the free band keeps a 30 GB fill at 180.000 ≤ 348.000 = 24 mo of the tier) |
| `bytes_rate_2_idr` — (30,100] GB | **Rp 8.000** | 24 × 32.000/100 = 7.680 → 8.000; 100 GB fill totals 740.000 ≤ 768.000 |
| `bytes_rate_3_idr` — (100,400] GB | **Rp 3.000** | budget rule, not full-utilization (lower brackets already charged above-tier rates): remaining budget at a 400 GB fill is 24 × 75.000 − 740.000 = 1.060.000 over 300 GB → ≤ 3.533/GB; 3.000 keeps the fill at 1.640.000 ≤ 1.800.000 |
| `bytes_rate_4_idr` — (400,∞) GB | **Rp 1.250** | must fit both the 2 TB and 5 TB fills: min((3.792.000 − 1.640.000)/1.600, (7.416.000 − 1.640.000)/4.600) = min(1.345, 1.256) → 1.250 |

Zero semantics: a knob of **0 disables** that component (fee 0 = no fee, ceiling 0 = uncapped videos, rate 0 = free bracket). The migration zero-fills the v1 card this way so v1-pinned drafts recompute byte-identically.

## 3. The boundary-invariant rule (normative)

> **The bytes charge at every exact purchasable-tier fill stays within 24 months of that tier's monthly price.**

A one-time quote therefore roughly equals ≤ 24 months of the customer's cheapest covering Google One plan and is free thereafter — the "lifetime" positioning. This invariant — *not* a per-tier full-utilization rate — is the derivation rule for every bracket rate, because nested brackets at a tier fill have already consumed part of the tier's 24-month budget.

Check table (seeded rates, unit-tested in `test/billing-unit.test.ts`):

| Exact tier fill | Bytes charge | Tier monthly | 24-month budget | Fit |
|---|---|---|---|---|
| 30 GB | 180.000 | Rp 14.500 | 348.000 | ✓ |
| 100 GB | 740.000 | Rp 32.000 | 768.000 | ✓ (96% — deliberate) |
| 400 GB | 1.640.000 | Rp 75.000 | 1.800.000 | ✓ |
| 2 TB | 3.640.000 | Rp 158.000 | 3.792.000 | ✓ |
| 5 TB | 7.390.000 | Rp 309.000 | 7.416.000 | ✓ |

Under-full libraries pay proportionally less than their lumpy covering tier (e.g. a 250 GB library pays 1.190.000 = 66 % of the 400 GB tier's 24-month cost). If you change a bracket rate, re-run the boundary-invariant test to verify the fills still fit.

## 4. Bracket math (worked)

Brackets charge `(max(lower boundary, free), upper]` — a bracket whose upper boundary is ≤ the free band is empty. Each bracket is `ceil(rate × bytes_in_bracket / 10⁹)` with integer byte counts (bounded overshoot: ≤ 4 IDR per quote, one ceil per bracket).

- **42 GB** (free 15, rates 12.000/8.000): 15 × 12.000 (the (15,30] bracket) + 12 × 8.000 (the (30,42] portion) = **180.000 + 96.000 = 276.000**
- **60 GB with rate 1 = 0**: 15 × 0 (free bracket) + 30 × 8.000 = **240.000**
- **60 GB with free band 50**: bracket 1 (upper 30 ≤ 50) is empty; bracket 2 charges (50,60] → 10 × 8.000 = **80.000**
- **8 GB** (free 15): **0** — within the free band

Per-video byte ceiling: `ceil(video_ceiling_per_gb_idr × bytes / 10⁹)`, applied as `min(duration amount, ceiling)`. Example: a 200-minute 720p 0.5 GB clip has a duration amount of 200 × 40 = 8.000 but a ceiling of ceil(3.000 × 0.5) = **1.500** — the item charges 1.500. This binds only for long, low-bitrate clips (WhatsApp forwards, screen recordings), which is precisely the failure mode of duration-only pricing.

## 5. Google One tier table (provenance)

The reference shown next to every quote — the **cheapest covering real Google One Indonesia plan's monthly price** vs the one-time service price, plus a break-even months line — is display-only and never part of the charged amount. Above 2 TB it is the cheaper of `ceil(bytes/2 TB) × 158.000` and `ceil(bytes/5 TB) × 309.000`.

| Tier | Capacity | Monthly (IDR) |
|---|---|---|
| Free | 15 GB | 0 |
| Basic | 30 GB | 14.500 |
| Lite | 100 GB | 32.000 |
| AI Plus | 400 GB | 75.000 |
| — | 2 TB | 158.000 |
| AI Pro | 5 TB | 309.000 |

**Provenance:** Google One Indonesia lineup as of **July 2026**, verified via Indonesian press coverage of the July 2026 reshuffle; Google's official plans page (one.google.com) is the source of truth. Prices already shifted in **April 2025** (200 GB Standard, Rp 48.000, retired) and across **2025–2026** (400 GB added at constant price in June 2026 — the 200 GB capacity doubled; 5 TB added with Google AI Pro). **If Google reprices, update the constants in `src/billing/google-cost.ts` (`GOOGLE_ONE_TIERS`) — a one-constant code change noted in the runbook (§5).** Decimal units throughout: 1 GB = 10⁹ bytes, 1 TB = 10¹² bytes, as Google One markets them.

Break-even months: `ceil(service amount ÷ monthly cost)` — whole months, always rounded up (400.000 ÷ 32.000 = 12.5 → 13). No break-even is shown within the free 15 GB band (Rp 0 — honest: Google is free there; the quote sells the service) or for sources with no quote (live-ledger reference).

Reference inputs resolve deterministically: **active quote (draft or issued) → latest non-void quote → live ledger bytes**. Quote-derived references use the quote's *frozen* bytes and amount, so stale-quote views never drift when the ledger grows.

## 6. Worked example: the test folder

The folder that exposed v1's failure: 6 videos, 1.9 GB total, 762 billable minutes (~127 min and ~0.32 GB each, 720p ×1 → duration amount 127 × 40 = 5.080 ≈ 5.100 per video).

| Component | Math | Amount |
|---|---|---|
| Fixed fee | once | 50.000 |
| Items | 6 × min(5.100, ceil(3.000 × 0.32)) = 6 × 960 | 5.760 |
| Bytes | 1.9 GB ≤ 15 GB free | 0 |
| **Total** | | **≈ Rp 55.760** |

Versus **Rp 762.000** under v1 (which priced the same folder ~10× too high and ignored that it fits Google One's free tier). The exact figure depends on the per-file byte rounding; the panel shows the precise split.

## 7. Break-even table across library sizes

With the seeded rates (photos at typical density, fee 50.000 amortized), approximate break-even months against the cheapest covering tier:

| Library | Quote (approx.) | Covering tier | Tier monthly | Break-even |
|---|---|---|---|---|
| 8 GB | ~Rp 55–75k | Free 15 GB | Rp 0 | — (Google is free; no line shown) |
| 42 GB | ~Rp 330k | 100 GB | Rp 32.000 | ~10 months |
| 60 GB | ~Rp 490k | 100 GB | Rp 32.000 | ~16 months |
| 100 GB | ~Rp 800k | 100 GB | Rp 32.000 | ~25 months |
| 250 GB | ~Rp 1.19M | 400 GB | Rp 75.000 | ~16 months |
| 400 GB | ~Rp 1.7M | 400 GB | Rp 75.000 | ~22 months |
| 2 TB | ~Rp 3.7M | 2 TB | Rp 158.000 | ~23 months |
| 5 TB | ~Rp 7.4M | 5 TB | Rp 309.000 | ~24 months |

(Bytes-only fills at the exact tier boundaries hit the §3 check-table values, e.g. 100 GB → 740.000 ÷ 32.000 = 23.125 → 24 months.) After break-even the service is free for life — the selling line the quote panel carries.

## 8. Adjusting prices later (no implementation work)

1. Admin → **Billing** → **Rate card**.
2. Edit any knob (fee, photo buckets, video/min, ceiling, free band, bracket rates). Zeros disable; bracket boundaries and multipliers stay fixed (spec constants).
3. **Save as new version** — this creates v3, v4, … ; the edit is audit-logged (`rate_card.create`).
4. New quotes price at the new version; existing quotes keep their pinned version and frozen amounts.

If you change bracket rates, re-run `pnpm test` — the boundary-invariant unit test verifies every tier fill still fits its 24-month budget under the *current seeded* constants; update the test's `V2_CARD` fixture if the seed itself is being revised deliberately.
