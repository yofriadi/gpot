## 1. Schema & Migration

- [x] 1.1 Extend `rate_cards` in `src/db/schema.ts`: NOT NULL columns `fixed_job_fee_idr`, `video_ceiling_per_gb_idr`, `bytes_free_gb` (default 0), `bytes_bracket_1_gb`/`bytes_bracket_2_gb`/`bytes_bracket_3_gb` (default 30/100/400), and `bytes_rate_1_idr` … `bytes_rate_4_idr` (default 0); extend `quotes` with NOT NULL default-0 `fixed_fee_idr`, `items_idr`, `bytes_idr` (comment: `amount_idr = fixed + items + bytes` remains authoritative for payment matching)
- [x] 1.2 New migration: additive ALTERs for the ten original columns plus the three bracket-bound columns (existing rows get bounds 30/100/400 and zeroed monetary knobs — v1 card becomes fee 0 / ceiling 0 = uncapped / bytes free; existing quotes get 0/0/0 breakdowns, amounts never recomputed), then INSERT the v2 seed row with recommended defaults (fee 50,000; photos 25/50/100; video/min 40; ceiling 3,000; free 15 GB; bounds 30/100/400; rates 12,000/8,000/3,000/1,250) — brackets and rates are rate-card data; only the multipliers ×1/×1.5/×2 are spec constants
- [x] 1.3 Verify migration locally (wrangler D1) and confirm: v1 row zero-filled, v2 row seeded, old quotes untouched
- [x] 1.4 Amendment (2026-09-08 review follow-up): migration `0007_grey_moonstone` adds `bytes_bracket_1..3_gb` (default 30/100/400) and `bytesChargeIdr` reads the bounds from the rate card, so a v3+ price-card tune never touches the engine

## 2. Pricing Engine (pure, never writes)

- [x] 2.1 `src/billing/pricing.ts`: extend `RateCardPrices` with the seven new knobs (0 = disabled semantics); `priceVideo` gains the `bytes` input and applies the per-video ceiling `ceil(video_ceiling_per_gb_idr × bytes / 1e9)` as `min(duration_amount, ceiling)` — ceiling 0 = uncapped, null `bytes` = duration amount only (add `bytes` to the priceable-row type; null-tolerant)
- [x] 2.2 New `bytesChargeIdr(bytes, card)`: integer-domain progressive brackets — free band `bytes_free_gb` GB, then `(max(free, 0), 30] / (max(30, free), 100] / (max(100, free), 400] / (max(400, free), ∞)` GB at `bytes_rate_1..4_idr`, per bracket `ceil(rate × bytes_in_bracket / 1e9)` (a bracket with upper boundary ≤ free band is empty and charges 0), zero rate = free bracket; exact integers, no floats
- [x] 2.3 `computeQuoteTotals`: add fixed fee + bytes charge to the total; return component amounts (`fixedFeeIdr`, `itemsIdr`, `bytesIdr`) alongside existing totals; `bytes` totals sum `bytes ?? 0` over priced rows only (unchanged rows basis)
- [x] 2.4 Backward-compat invariance: with all new knobs = 0 (the zero-filled v1 card), totals equal the old engine's output byte-for-byte (fee 0, bytes 0, uncapped videos) — unit test

## 3. Google Reference (display-only)

- [x] 3.1 Rewrite `src/billing/google-cost.ts`: real tier table with decimal GB/TB (1 TB = 1e12 bytes as Google One markets): Free 15 GB Rp 0, 30 GB Rp 14,500, 100 GB Rp 32,000, 400 GB Rp 75,000, 2 TB Rp 158,000, 5 TB Rp 309,000 per month; bytes > 2 TB referenced as min(ceil(bytes/2 TB) × 158,000, ceil(bytes/5 TB) × 309,000); `googleCostReferenceIdr(bytes)` returns the cheapest covering tier's monthly amount + tier label
- [x] 3.2 Add `breakevenMonths(amountIdr, monthlyCost)` helper: integer months = ceil(amount / monthly), returned as null/omitted when monthly = 0 or no quote amount exists
- [x] 3.3 Update `GOOGLE_COST_LABEL` wording: covering-tier monthly price + "vs one-time service price" + break-even months when present; drop the "Rp 90.000/TB/mo" text everywhere (engine, UI, tests)

## 4. Billing Core & API

- [x] 4.1 `src/billing/quotes.ts`: rate-card parse/validate accepts the seven new fields (whole-number validation; negatives rejected); `createQuote`/`issueQuote` compute and store `fixed_fee_idr`, `items_idr`, `bytes_idr` and freeze them at issue (amount still = exact sum; payment match unchanged)
- [x] 4.2 `sourceBillingPanel`: reference resolution rule — active quote (draft or issued) → latest non-void quote → live ledger summary bytes; quote-derived references use frozen bytes/amount with `breakevenMonths` (ceil); live-ledger reference shows the tier monthly price with NO break-even; extend `rateCard` mapping with the new knobs; extend quotes/`activeQuote` mapping with the three component amounts
- [x] 4.3 `src/routes/billing.ts`: POST /rate-cards accepts the new fields; validation errors stay 400-shaped
- [x] 4.4 `src/app/api.ts`: update `RateCard`, `QuoteRow`, `BillingPanel` types **and the `createRateCard` request-payload type** (component amounts, tier label + monthly reference, breakevenMonths)

## 5. Admin UI (dashboard-configurable pricing)

- [x] 5.1 `RateCardEditor`: add fields for fixed fee, video ceiling/GB, free-GB band, bracket bounds 1–3 (GB, non-decreasing), and bracket rates 1–4; render only the resolution multipliers (×1/×1.5/×2) as read-only spec constants; keep the new-version-per-edit + version-history flow; v1's zeros display with a "0 disables" hint. (Amendment 1.4: the bound fields replaced the original read-only boundary labels.)
- [x] 5.2 Quote panel (`BillingPanelDialog`): render the breakdown (Fee / Items / Bytes → Total) for the active quote and history rows; replace the Google line with the tiered reference + break-even months (hidden within the free band; hidden for no-quote sources); keep one-time vs monthly labeling
- [x] 5.3 Payment dialog: show total with the component note so the admin can explain the amount to the customer (amount validation unchanged)

## 6. Tests

- [x] 6.1 Pricing engine unit tests: bracket boundaries at the seed values (30/100/400 GB bounds incl. exactly-15 free, exactly-30, exactly-100, exactly-400), custom bounds (a card with non-seed bounds reprices identically to hand-computed brackets — bounds are card data, not engine constants), zero rates/free bands, free band past a boundary (free=50 → bracket 1 empty, (50,60] charged at rate 2), ceiling binding (200 min × 0.5 GB → 1,500 not 8,000), ceiling 0 uncapped, null-bytes video, per-bracket ceil exactness, component sums equal totals, the 42 GB → 276,000 and 60 GB → 240,000 scenario totals, and the boundary-invariant check (bytes charge at every exact tier fill — 30 GB/100 GB/400 GB/2 TB/5 TB — within 24 months of that tier's monthly price for the seeded rates); API test rejects non-decreasing bounds (400)
- [x] 6.2 Invariance tests: zero-knob card reproduces v1 amounts on identical fixtures (photos, vertical video, odd-unit ×1.5 → 3003); v1-pinned draft recomputes unchanged; existing issued/paid quotes never recomputed
- [x] 6.3 Google reference tests: covering tier at 1.9 GB → Free Rp 0 (no break-even), 42 GB → 100 GB tier 32,000 + break-even ceil, 250 GB → 400 GB tier 75,000, 3 TB → min(2×158,000, 1×309,000) = 309,000, 12 TB → min(6×158,000, 3×309,000) = 927,000; breakevenMonths integer ceil (400,000/32,000 → 13); label text assertions
- [x] 6.4 API/panel tests: rate-card create with new fields (valid + 400 on negatives/non-integers), quote breakdown stored + returned, panel payload shape incl. reference resolution (active quote → latest non-void → live ledger, stale-quote frozen bytes), audit entries for new versions

## 7. Docs

- [x] 7.1 Create `docs/pricing-reference.md`: component model, full knob table with derivation of each recommended default, the boundary-invariant rule (bytes charge at every exact purchasable-tier fill ≤ 24 months of that tier) with its check table, bracket math from the real Google One lineup **with source + as-of-date provenance** (July 2026 lineup, Indonesian press; note the 200 GB tier's retirement and the 400 GB / 5 TB additions), the test-folder worked example (→ Rp 55,760), break-even table across library sizes, and the "adjust prices later = dashboard edit → new version" procedure
- [x] 7.2 Update `docs/billing-runbook.md`: §5 note the v2 card and link the pricing reference; note where the Google tier constants live if Google reprices
