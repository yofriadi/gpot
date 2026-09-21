## Why

The shipped v1 rate card (photos 2.000/4.000/6.000 IDR, video 1.000 IDR/min, no bytes component) prices only the upload work and ignores storage value entirely. In testing it priced a 1.9 GB, 6-video folder at Rp 762.000 — about Rp 400.000/GB, or Rp 762.000 against a Google alternative of **Rp 0** (the library fits Google One's free 15 GB tier). Two defects compound this: (1) duration-based video pricing is unbounded, so long, low-bitrate clips (WhatsApp forwards, screen recordings) are billed as if they were 1080p; (2) the "Google cost" reference is a linear Rp 90.000/TB/mo estimate that only approximates Google One's real pricing near the 2 TB tier and reads as a fabricated price everywhere else. Pricing needs a bytes-based storage component anchored to real Google One tiers, a byte ceiling on per-video duration charges, and an honest tiered Google reference so the one-time ("lifetime") value proposition is visible and defensible.

## What Changes

- **Pricing model v2** — quote amount becomes the sum of exactly three integer components:
  - **Fixed job fee** (per quote; recommended default Rp 50.000) covering per-job handling.
  - **Item charges** — photos by megapixel bucket as today (recommended defaults 25 / 50 / 100 IDR); videos by `max(1, ceil(duration_ms/60_000))` minutes × unit price (recommended default Rp 40/min) × resolution multiplier (×1 / ×1.5 / ×2, unchanged), **capped per video** at `ceil(video_ceiling_per_gb_idr × bytes / 10⁹)` (recommended default Rp 3.000/GB; `0` disables the cap). The cap binds only for low-bitrate videos where the duration-based charge exceeds ~3× the storage value.
  - **Bytes charge** — progressive, mirroring real Google One tiers at a ~24-month lifetime break-even: first `bytes_free_gb` (15 GB) free; then per-GB rates for the (free,b1] / (b1,b2] / (b2,b3] / (b3,∞) GB brackets whose upper bounds are rate-card columns (seed 30 / 100 / 400 GB; recommended defaults 12.000 / 8.000 / 3.000 / 1.250 IDR/GB, derived so the bytes charge at every exact purchasable-tier fill stays within 24 months of that tier's price; a bracket rate of 0 makes that bracket free; a free band reaching past a boundary empties the lower brackets).
  - All arithmetic stays exact-integer (num/den rational + single final `ceil`), per the pricing spec's philosophy. No fractional IDR.
- **Rate card schema extended** (new versioned columns: `fixed_job_fee_idr`, `video_ceiling_per_gb_idr`, `bytes_free_gb`, `bytes_bracket_1..3_gb`, `bytes_rate_1..4_idr`); editing creates a new version as today; quotes keep pinning the version. Migration seeds a **v2 card** with the recommended defaults; the existing v1 row gets zeroed monetary columns (fee 0, cap 0 = uncapped, rates 0 = free bytes; bounds default 30/100/400) so v1-pinned drafts recompute exactly as before.
- **All price knobs stay admin-editable via the dashboard** rate-card editor (extended with the new fields) — later price adjustments need **no code change**, exactly like today's unit prices. Bytes-bracket upper bounds (seed 30 / 100 / 400 GB, mirroring Google's purchasable 30 GB / 100 GB / 400 GB tiers), the free band, ceiling, and all bracket rates are rate-card columns; only the resolution multipliers (×1 / ×1.5 / ×2) remain spec-fixed constants.
- **Quotes store the component breakdown** (`fixed_fee_idr`, `items_idr`, `bytes_idr`) alongside the total, frozen at issue; the admin quote panel shows the breakdown.
- **Google-cost reference replaced** — the linear Rp 90.000/TB/mo estimate is replaced with the real Google One Indonesia tier table (monthly prices, decimal GB/TB as Google One markets; provenance recorded in the pricing reference doc — lineup as of July 2026): Free 15 GB Rp 0, 30 GB Rp 14.500, 100 GB Rp 32.000, 400 GB (Google AI Plus) Rp 75.000, 2 TB Rp 158.000, 5 TB (Google AI Pro) Rp 309.000; above 2 TB the reference is the cheaper of ⌈bytes/2 TB⌉ × Rp 158.000 and ⌈bytes/5 TB⌉ × Rp 309.000 per month. Every quote view shows the service price vs the cheapest covering tier's monthly cost plus a **break-even months** line (`ceil(amount ÷ monthly cost)`, e.g. "≈ 13 months of Google One storage, then free"). Still display-only, never part of the charged amount.
- **Pricing reference document** — `docs/pricing-reference.md` records the full rate table, bracket derivations from the real Google One lineup (with source and as-of-date provenance), worked examples, and the break-even table, so future adjustments have a stable written reference.
- **Not changing:** quote lifecycle, payment recording, the billing gate, ledger/inspection mechanics, customer billing visibility (customers still see only the total amount and payment state).

## Capabilities

### New Capabilities

(none — all changes extend the existing billing capability)

### Modified Capabilities

- `billing`: the **Pricing calculation** requirement gains the fixed fee, per-video byte ceiling, and progressive bytes charge with exact integer rules; the **Admin-editable rate card** requirement gains the new configurable fields, the tiered real-Google reference (replacing the Rp 90.000/TB/mo text), and the break-even display; the **Quote generation and single active quote** requirement freezes the new component breakdown on the quote row.

## Impact

- **Pricing engine**: `src/billing/pricing.ts` — `priceVideo` takes `bytes` and applies the ceiling; new pure `bytesChargeIdr(bytes, card)`; `computeQuoteTotals` adds the fixed fee and bytes charge and returns component amounts.
- **Google reference**: `src/billing/google-cost.ts` — tier table replaces the linear formula; new `breakevenMonths(amountIdr, monthlyCost)` helper.
- **Data**: `src/db/schema.ts` + new migration — `rate_cards` columns, `quotes` component columns, v2 seed row (v1 row zero-filled); existing quotes and their pinned v1 amounts untouched.
- **Billing core**: `src/billing/quotes.ts` (rate-card parsing/validation, panel payload with breakdown + tiered reference + break-even), `src/routes/billing.ts` (rate-card create body accepts new fields).
- **Admin UI**: `src/app/components/billing.tsx` — rate-card editor fields (fee, ceiling, bracket rates with fixed boundaries shown read-only), quote panel breakdown, tiered Google reference + break-even line; `src/app/api.ts` types.
- **Tests**: `test/billing-unit.test.ts` / `test/billing.test.ts` — bracket boundaries, ceiling binding, exact-integer rules, zero-cap/zero-rate backward compatibility, v1-pinned recompute invariance.
- **Docs**: `docs/pricing-reference.md` (new) and a short pointer in `docs/billing-runbook.md`.
- **Ordering**: this change's delta MODIFIES the `billing` capability baseline — `add-billing-and-metering` (fully implemented, not yet archived) MUST be archived into `openspec/specs/billing/` **before** this change is validated or archived.
