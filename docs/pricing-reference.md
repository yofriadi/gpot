# Pricing Reference — Byte-Based Pricing v4

Reference for the v4 pricing model (rate card v4, migration `0009_v4_rate_card.sql`; the v3 engine and card shipped via migration `0008_v3_rate_card.sql`, the v2 model and engine via OpenSpec change `add-byte-based-pricing`, migration `0005_byte_based_pricing.sql`). The engine lives in `src/billing/pricing.ts` (pure, exact-integer); the Google One tier constants live in `src/billing/google-cost.ts`.

Every price knob below is **rate-card data** — admin-editable from the dashboard (Billing → Rate card). Adjusting any of them creates a new card version; quotes pin the version they were priced with; previous versions stay read-only. Clean-room 4-tier cards edit photo and video rates; legacy fee and storage bracket knobs are migration-only history. **A price change is never a code change.**

## What changed from v3 → v4 (and why)

v4 (migration `0009_v4_rate_card.sql`) **halves every monetary rate of the v3 card** — owner decision (2026) to reposition the service price. Pure data; the engine, brackets, multipliers, and bounds are untouched.

|               | v3 (migration 0008)            | v4 (migration 0009)                                                                                             |
| ------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Photo buckets | 25 / 50 / 100                  | **12 / 25 / 50** (25/2 = 12.5 → **12**, rounded DOWN — the only non-integer halving; cheapest for the customer)  |
| Video         | Rp 40/min, ceiling Rp 3.000/GB | **Rp 20/min**, ceiling **Rp 1.500/GB** (×1/×1.5/×2 multipliers are spec constants, unchanged)                   |
| Fixed fee     | 0                              | 0 (unchanged)                                                                                                   |
| Free band     | 0                              | 0 (unchanged)                                                                                                   |
| Bracket rates | 12.000 / 6.000 / 4.000 / 1.500 | **6.000 / 3.000 / 2.000 / 750** (bounds unchanged: 30 / 100 / 400 GB)                                           |

The halving scales the whole card uniformly, so the boundary invariant stays true with margin: every tier fill now breaks even in ≈ 12–14 months of its covering Google plan (bytes-only). The v2 → v3 story:

|                    | v2 (migration 0005)            | v3 (migration 0008)                                                                                                                                       |
| ------------------ | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fixed job fee      | Rp 50.000                      | **0 (removed)** — the price scales purely with content; the steep first bracket (Rp 12.000/GB over (0,30]) carries the per-job work the fee used to cover |
| Free band          | 15 GB                          | **0 (removed)** — Google One's tiers are a comparison reference only; the pricing no longer mirrors its free tier                                         |
| Bracket rates      | 12.000 / 8.000 / 3.000 / 1.250 | **12.000 / 6.000 / 4.000 / 1.500** — retuned to round, speakable values (bounds unchanged: 30 / 100 / 400 GB mirror purchasable Google One capacities)    |
| Boundary invariant | ≤ 24 months                    | **≤ 30 months** — the guard is a regression bound against drift, not a marketing claim; quote views compute per-quote break-even months                   |

Items are halved with the card: photos 12/25/50 (bucket 1 rounded down from 12.5 — the only non-integer halving), video Rp 20/min (×1/×1.5/×2 are spec constants), per-video ceiling Rp 1.500/GB.

---

## 1. Component model

A quote's amount is the exact integer sum of the components:

```
amount_idr = fixed_fee_idr + items_idr + bytes_idr   // v4 seeds fixed_fee_idr = 0
```

| Component       | What it covers                                                                                                | Where computed              |
| --------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `fixed_fee_idr` | Per-job handling — **0 on v4** (zero semantics disable it)                                                    | `card.fixedJobFeeIdr`       |
| `items_idr`     | Photos by megapixel bucket + videos by duration × resolution multiplier, capped per video by the byte ceiling | `pricePhoto` / `priceVideo` |
| `bytes_idr`     | Progressive storage charge over the quote's total billable bytes                                              | `bytesChargeIdr`            |

All arithmetic is exact-integer (the ×1.5 multiplier is a num/den rational; each bracket applies one final ceil). BigInt intermediates prevent precision loss in products above 2^53; inputs and persisted outputs must be safe non-negative integers. Overflow is rejected, not rounded silently. Legacy null-bytes rows price at their duration amount and contribute zero billable bytes; new Drive metadata missing required size is sent to review.

## 1a. Pinned-version rendering & frozen item detail (automatic quotation)

**Pinned-version rule:** a quote's unit prices always come from **its own `rate_card_version`**. The billing panel resolves the card via `rateCardAtVersion(quote.rate_card_version)` whenever a reference quote exists (active issued → latest non-void) and falls back to the current card only for a source that has never been quoted — the panel may never substitute the latest card for a quoted source. A v3-pinned quote on a v4 world renders v3 unit prices that reproduce v3's frozen `bytes_idr`; a never-quoted source renders the current card.

During a mixed-version deployment, the new panel tolerates missing automatic-quotation fields from an older worker. It labels quotation status unavailable but preserves issued amounts, history, and payment access. Missing pinned prices are omitted unless the returned card's immutable version matches the quote. Never-quoted sources show a separate **Current rate card — forward-looking price basis** section.

**Frozen item_breakdown_json:** automatic and recovery issue freeze photo counts per MP bucket, video counts/minutes per resolution tier, capped-video count, and bytes per bracket. The current payload is **v2** and also stores pinned prices plus per-tier sums of each video's individually rounded duration amount and final capped charge. Photos × pinned unit prices + videoChargedIdr sums exactly to items_idr; aggregate minutes alone cannot reproduce per-file rounding or caps. Bracket quantities are stored as integer bytes and displayed as exact decimal GB down to one byte: **7,000,000 bytes = 0.007 GB**, which at Rp 6,000/GB explains a Rp 42 charge. Frozen quantities never use approximate summary rounding.

Quotes issued before this change keep NULL item detail and cannot acquire a reconstruction from today's ledger. Older v1 quantity payloads remain readable but are not presented as exact video-charge replay. Historical 0/0/0 components against a real total remain guarded by hasBreakdown(). Each quote's issue time and pinned rates are shown; Google's free reference remains visible with no break-even line.

Rules that are **spec constants, not columns** (changing them is a spec change):

- Photo megapixel buckets: clean-room 4-tier model (≤4 / 4–14 / 14–36 / >36 MP); legacy 3-tier model ((0,12] / (12,50] / (50,∞) MP).
- Video resolution multipliers: **×1** (short side ≤720), **×1.5** (721–2159), **×2** (≥2160).

The bytes-bracket upper bounds are **rate-card columns** (`bytes_bracket_1..3_gb`) on legacy cards (seed 30 / 100 / 400 GB). On clean-room 4-tier cards, storage brackets and fixed fees are eliminated.

## 2. Full knob table (v4 seeded defaults; v3 derivations kept for history)

| Knob (column)                     | v4 default       | Note                                                                  |
| --------------------------------- | ---------------- | --------------------------------------------------------------------- |
| `fixed_job_fee_idr`               | **0 (disabled)** | unchanged from v3                                                      |
| `photo_bucket_1_idr` (≤12 MP)     | **Rp 12**        | 25/2 = 12.5 → 12 (rounded down)                                        |
| `photo_bucket_2_idr` (≤50 MP)     | **Rp 25**        | 50/2                                                                   |
| `photo_bucket_3_idr` (>50 MP)     | **Rp 50**        | 100/2                                                                  |
| `video_per_minute_idr`            | **Rp 20**        | 40/2; ×1/×1.5/×2 multipliers are spec constants                        |
| `video_ceiling_per_gb_idr`        | **Rp 1.500**     | 3.000/2; binds only for long low-bitrate clips; **0 disables the cap** |
| `bytes_free_gb`                   | **0 (disabled)** | unchanged from v3                                                      |
| `bytes_bracket_1_gb`              | **30 GB**        | unchanged; mirrors Google One's 30 GB tier                             |
| `bytes_bracket_2_gb`              | **100 GB**       | unchanged; mirrors the 100 GB tier                                     |
| `bytes_bracket_3_gb`              | **400 GB**       | unchanged; mirrors the 400 GB tier (the fourth is unbounded)           |
| `bytes_rate_1_idr` — (0,30] GB    | **Rp 6.000**     | 12.000/2; a 30 GB fill totals 180.000 = 12.4 mo of the 30 GB tier      |
| `bytes_rate_2_idr` — (30,100] GB  | **Rp 3.000**     | 6.000/2; 100 GB fill totals 390.000 = 12.2 mo                          |
| `bytes_rate_3_idr` — (100,400] GB | **Rp 2.000**     | 4.000/2; 400 GB fill totals 990.000 = 13.2 mo of 75.000                |
| `bytes_rate_4_idr` — (400,∞) GB   | **Rp 750**       | 1.500/2; 2 TB fill 2.190.000 = 13.9 mo; 5 TB fill 4.440.000 = 14.4 mo  |

The v3 seeded defaults (photos 25/50/100, video 40, ceiling 3.000, rates 12.000/6.000/4.000/1.500) and their per-knob derivations are preserved in the v3 migration (`0008_v3_rate_card.sql`) and in git history. Zero semantics: a knob of **0 disables** that component (fee 0 = no fee, ceiling 0 = uncapped videos, free 0 = no free band, rate 0 = free bracket). The migrations zero-fill the v1 card this way so v1-pinned drafts recompute byte-identically.

## 3. The boundary-invariant rule (normative)

> **The bytes charge at every exact purchasable-tier fill stays within 30 months of that tier's monthly price.**

The guard is a **regression bound against drift**, not a marketing claim — quote views compute per-quote break-even months from the live card, so no global months number appears anywhere. It keeps the one-time price honest ("a few years of Google's monthly cost, once") without forcing less-speakable rates.

Check table (v4 seeded rates, unit-tested in `test/billing-unit.test.ts`):

| Exact tier fill | Bytes charge | Tier monthly | 30-month budget | Fit          |
| --------------- | ------------ | ------------ | --------------- | ------------ |
| 30 GB           | 180.000      | Rp 14.500    | 435.000         | ✓ (12.4 mo)  |
| 100 GB          | 390.000      | Rp 32.000    | 960.000         | ✓ (12.2 mo)  |
| 400 GB          | 990.000      | Rp 75.000    | 2.250.000       | ✓ (13.2 mo)  |
| 2 TB            | 2.190.000    | Rp 158.000   | 4.740.000       | ✓ (13.9 mo)  |
| 5 TB            | 4.440.000    | Rp 309.000   | 9.270.000       | ✓ (14.4 mo)  |

(v3's check table — 360.000/780.000/1.980.000/4.380.000/8.880.000, all 24–29 mo — stays in git history and the `V3_CARD` unit-test fixture.)

If you change a bracket rate, re-run the boundary-invariant unit test to verify the fills still fit the 30-month budget.

## 4. Bracket math (worked)

Brackets charge `(max(lower boundary, free), upper]` — a bracket whose upper boundary is ≤ the free band is empty. Each bracket is `ceil(rate × bytes_in_bracket / 10⁹)` with integer byte counts (bounded overshoot: ≤ 4 IDR per quote, one ceil per bracket).

- **42 GB** (v4: free 0, rates 6.000/3.000): 30 × 6.000 (the (0,30] bracket) + 12 × 3.000 (the (30,42] portion) = **180.000 + 36.000 = 216.000**
- **60 GB with rate 1 = 0**: 30 × 0 + 30 × 3.000 = **90.000**
- **60 GB with free band 50**: bracket 1 (upper 30 ≤ 50) is empty; bracket 2 charges (50,60] → 10 × 3.000 = **30.000**
- **8 GB** (free 0): 8 × 6.000 = **48.000** — every GB charges from the first byte on v3+

Per-video byte ceiling: `ceil(video_ceiling_per_gb_idr × bytes / 10⁹)`, applied as `min(duration amount, ceiling)`. Example: a 200-minute 720p 0.5 GB clip has a duration amount of 200 × 20 = 4.000 but a ceiling of ceil(1.500 × 0.5) = **750** — the item charges 750. This binds only for long, low-bitrate clips (WhatsApp forwards, screen recordings), which is precisely the failure mode of duration-only pricing.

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

The folder that exposed v1's failure: 6 videos, 1.9 GB total, 762 billable minutes (~127 min and ~0.32 GB each, 720p ×1 → duration amount 127 × 20 = 2.540 ≈ 2.550 per video).

| Component | Math                                         | Amount          |
| --------- | -------------------------------------------- | --------------- |
| Fixed fee | v4: removed                                  | 0               |
| Items     | 6 × min(2.550, ceil(1.500 × 0.32)) = 6 × 480 | 2.880           |
| Bytes     | 1.9 GB × 6.000 (no free band)                | ≈ 11.400        |
| **Total** |                                              | **≈ Rp 14.300** |

Versus **Rp 762.000** under v1 (which priced the same folder ~53× too high) and Rp 28.500 under v3. The exact figure depends on the per-file byte rounding; the panel shows the precise split. On v4, the same folder's **Google reference is the free 15 GB tier** — no break-even line; the quote sells the service (migration work + permanent second copy).

## 6a. Break-even table across library sizes (v4 seeded rates)

| Library | Bytes charge | Covering tier | Tier monthly | Bytes-only break-even             |
| ------- | ------------ | ------------- | ------------ | --------------------------------- |
| 8 GB    | 48.000       | Free 15 GB    | Rp 0         | — (Google is free; no line shown) |
| 42 GB   | 216.000      | 100 GB        | Rp 32.000    | 6.75 → 7 months                   |
| 60 GB   | 270.000      | 100 GB        | Rp 32.000    | 8.4 → 9 months                    |
| 100 GB  | 390.000      | 100 GB        | Rp 32.000    | 12.2 months                       |
| 250 GB  | 690.000      | 400 GB        | Rp 75.000    | 9.2 months                        |
| 400 GB  | 990.000      | 400 GB        | Rp 75.000    | 13.2 months                       |
| 2 TB    | 2.190.000    | 2 TB          | Rp 158.000   | 13.9 months                       |
| 5 TB    | 4.440.000    | 5 TB          | Rp 309.000   | 14.4 months                       |

(Bytes-only; items add on top and are computed per quote — typical mixed libraries run ~7–15 months of their covering tier on v4. Photo-dense libraries can exceed it; the break-even shown to the customer is always the per-quote computed value, never a global claim.)

## 7. Adjusting prices later (no implementation work)

1. Admin → **Billing** → **Rate card**.
2. Edit any knob in the active 4-tier model (Photo Tiers 1–4, Video/min, Video ceiling). Clean-room cards eliminate fixed fees and storage brackets. (Legacy 3-tier cards retain their pinned settings). Zeros disable; only video resolution multipliers stay fixed (spec constants).
3. **Save as new version** — v4 already exists as the seed (migration 0009); dashboard edits create v5, v6, … ; each edit is audit-logged (`rate_card.create`).
4. New quotes price at the new version; existing quotes keep their pinned version and frozen amounts.

If you change bracket rates or bounds, re-run `pnpm test` — the boundary-invariant unit test verifies every tier fill still fits its 30-month budget under the _current seeded_ values; update the test's `V4_CARD` fixture if the seed itself is being revised deliberately.

## 8. Clean-Room 4-Tier Photo Model (No Fixed Fee, No Storage Brackets)

In the clean-room model (rate cards with `photo_bucket_4_idr`), progressive storage brackets and fixed handling fees are completely eliminated. The quote amount is the pure integer sum of photo and video item charges (`amount_idr = items_idr`).

### Photo Tiers (Megapixels)
- **Tier 1 (≤4 MP):** `photo_bucket_1_idr` — Social media downloads, WhatsApp forwards, web exports (~0.5–3 MB).
- **Tier 2 (4–14 MP):** `photo_bucket_2_idr` — Standard smartphone 12 MP default output (iPhone, Pixel, Galaxy).
- **Tier 3 (14–36 MP):** `photo_bucket_3_idr` — Dedicated pro/mirrorless cameras (Fujifilm 26 MP APS-C, Sony/Canon/Nikon 24–33 MP).
- **Tier 4 (>36 MP):** `photo_bucket_4_idr` — Extreme specialized commercial cameras (61 MP Sony A7R, 100 MP Fujifilm GFX).

### Video Model
- Continuous minutes × resolution multipliers (≤720p: ×1.0, 1080p: ×1.5, 4K: ×2.0).
- Capped per video by `video_ceiling_per_gb_idr`.

### Legacy Compatibility
- Cards without `photo_bucket_4_idr` (null) continue to price under the legacy 3-tier model ((0,12], (12,50], (50,∞) MP) with fixed fees and storage brackets.
- Cards with `photo_bucket_4_idr` defined strictly reject non-zero fixed fees and storage rates upon creation, ensuring zero hidden or discarded charges.
