## Context

The billing capability shipped in `add-billing-and-metering` with a purely per-item pricing model: photos by megapixel bucket, videos by duration × resolution multiplier, no bytes component, and a display-only "Google cost" reference computed linearly at Rp 90.000/TB/mo. Field testing (a 1.9 GB, 6-video folder quoting Rp 762.000 against a Rp 0 Google alternative — the folder fits Google One's free 15 GB) exposed that the model prices only upload labor, ignores storage value, and lets long low-bitrate videos bill as if they were 1080p. The reference line, meanwhile, understates or overstates Google's real tiered pricing at every library size except near 2 TB.

This change extends the same versioned rate card and the same pure pricing engine with: a fixed job fee, a per-video byte ceiling, a progressive bytes charge, and a tiered real-Google reference with a break-even line. It deliberately reuses every existing mechanism — versioned rate cards, quote freezing, pinned versions, audit logging, the admin editor pattern — so that all new price knobs are dashboard-adjustable with no code change.

Real Google One Indonesia prices anchoring the design (monthly, decimal GB/TB as Google One markets them; press-verified, provenance recorded in `docs/pricing-reference.md`): Free 15 GB Rp 0; 30 GB (Basic) Rp 14.500; 100 GB (Lite) Rp 32.000; 400 GB (Google AI Plus — 200 GB capacity doubled at constant price in June 2026) Rp 75.000; 2 TB Rp 158.000; 5 TB (Google AI Pro, in the July 2026 lineup) Rp 309.000. The former 200 GB Standard tier (Rp 48.000) is no longer sold. **Process prerequisite:** the `billing` capability baseline lives in the unarchived `add-billing-and-metering` change — it must be archived before this change is validated or archived.

## Goals / Non-Goals

**Goals:**

- Quote price = fixed job fee + item charges (with a byte ceiling per video) + progressive bytes charge — all exact integer IDR, all computable from ledger columns by a pure function.
- Bytes charge mirrors Google One's real tiers so a one-time quote roughly equals ≤ 24 months of the customer's cheapest covering plan at every tier fill and is free thereafter ("lifetime" positioning).
- Replace the linear Google reference with the real tier table (cheapest covering plan; >2 TB referenced as the cheaper of stacking 2 TB or 5 TB plans) and surface break-even months, deterministically resolved from the active quote, else latest non-void quote, else the live ledger (no break-even in that last case).
- Every new price knob lives in the rate card (fee, ceiling, free band, three bracket bounds, four bracket rates, plus the existing four) — admin-adjustable, versioned, audit-logged; only the resolution multipliers (×1 / ×1.5 / ×2) remain spec constants.
- Full backward compatibility: v1-pinned quotes recompute identically; existing issued/paid amounts untouched.
- Component breakdown (fee / items / bytes) stored per quote and shown in the panel.

**Non-Goals:**

- No change to quote lifecycle, payments, the billing gate, inspection, the ledger, or customer visibility (customers still see only totals and payment state).
- No recurring billing or storage-duration billing — the bytes charge is a one-time, per-quote component.
- No QRIS or automated payment rails (unchanged deferral).
- No per-GB linear Google reference anywhere (the old formula is fully replaced).
- No admin-configurable resolution multipliers — ×1 / ×1.5 / ×2 are spec constants (resolution classes, not a pricing-strategy knob); the bytes-bracket boundaries ARE configurable rate-card columns.

## Decisions

### D1. Pricing model: three components, exact integer arithmetic

`QUOTE = fixed_job_fee_idr + items_idr + bytes_idr`, where:

- **items_idr** = Σ photo prices (unchanged bucket logic) + Σ min(duration amount, byte ceiling) per video. The ceiling uses `bytes` (already a ledger column): `ceil(video_ceiling_per_gb_idr × bytes / 10⁹)`; a ceiling of 0 disables the cap; a null `bytes` row prices at its duration amount and contributes 0 to the bytes total. This binds only for low-bitrate videos (~⅓ of normal bitrate or less), which is precisely the failure mode of duration-only pricing.
- **bytes_idr** = progressive brackets over the quote's total billable bytes: free band `bytes_free_gb` GB, then rates `bytes_rate_1..4_idr` per GB for the (free, b1] / (b1, b2] / (b2, b3] / (b3, ∞) brackets, where the upper bounds b1/b2/b3 are the rate-card columns `bytes_bracket_1..3_gb` (seed 30 / 100 / 400 — mirroring Google One's purchasable capacities). Each bracket's charged range is `(max(lower boundary, free), upper]`, so a free band reaching past a boundary empties the lower brackets (no double-charging; validation still allows any non-negative free band, and the clamp handles free > b1 by construction). Computed as `ceil(rate × bytes_in_bracket / 10⁹)` per bracket with integer byte counts — one ceil per bracket, no float accumulation. A zero rate makes the bracket free.
- All work stays in the integer domain (num/den rational for the ×1.5 multiplier as today); fractional IDR cannot appear at any level.

Alternative considered: a pure linear per-GB price — rejected because it can't approximate tiered Google pricing across sizes (the whole point of the brackets) and would overprice the 30–100 GB band that anchors most real customers.

Recommended seed defaults (documented with derivations in `docs/pricing-reference.md`, adjustable by the owner):

| Knob | Value | Derivation |
|---|---|---|
| fixed_job_fee_idr | 50,000 | ~30–60 min admin handling per job |
| photoBucket1..3Idr | 25 / 50 / 100 | marginal batch handling, ~Rp 3/MB at typical densities |
| videoPerMinuteIdr | 40 | normal 1080p ≈ 17 min/GB → items ≈ Rp 1.000/GB |
| video_ceiling_per_gb_idr | 3,000 | ~3× normal per-GB item value |
| bytes_free_gb | 15 | mirrors Google's free tier |
| bytes_bracket_1..3_gb | 30 / 100 / 400 | upper bounds mirroring Google's purchasable 30 GB / 100 GB / 400 GB tiers (rate-card columns, non-decreasing) |
| bytes_rate_1_idr ((free,b1] GB) | 12,000 | full-utilization 24-mo rate of the 30 GB tier is 24 × 14.500/30 = 11.600; rounded up to a clean 12.000 (the free band keeps a 30 GB fill at 180.000 ≤ 348.000 = 24 mo of the tier) |
| bytes_rate_2_idr ((b1,b2] GB) | 8,000 | 24 × 32.000/100 = 7.680 → 8.000; 100 GB fill totals 740.000 ≤ 768.000 |
| bytes_rate_3_idr ((b2,b3] GB) | 3,000 | budget rule, not full-utilization (lower brackets already charged above-tier rates): remaining budget at a 400 GB fill is 24 × 75.000 − 740.000 = 1.060.000 over 300 GB → ≤ 3.533/GB; 3.000 keeps the fill at 1.640.000 ≤ 1.800.000 |
| bytes_rate_4_idr ((b3,∞) GB) | 1,250 | must fit both the 2 TB and 5 TB fills: min((3.792.000 − 1.640.000)/1.600, (7.416.000 − 1.640.000)/4.600) = min(1.345, 1.256) → 1.250 |

**Boundary-invariant (normative): the bytes charge at every exact purchasable-tier fill stays within 24 months of that tier's monthly price** — 30 GB → 180.000 ≤ 348.000 ✓; 100 GB → 740.000 ≤ 768.000 ✓; 400 GB → 1.640.000 ≤ 1.800.000 ✓; 2 TB → 3.640.000 ≤ 3.792.000 ✓; 5 TB → 7.390.000 ≤ 7.416.000 ✓. Under-full libraries pay proportionally less than their lumpy covering tier (e.g. a 250 GB library pays 1.190.000 = 66 % of the 400 GB tier's 24-mo cost). This invariant — not a per-tier full-utilization rate — is the derivation rule for every bracket rate, because nested brackets at a tier fill have already consumed part of the tier's 24-month budget. It is unit-tested (task 6.1).

Worked example (the test folder: 6 videos, 1.9 GB, 762 duration-minutes — assumed ~equal at ~127 min and ~0.32 GB each, 720p ×1 so the duration amount is 127 × 40 = 5.080 ≈ 5.100): fee 50.000 + items 6 × min(5.100, ceil(3.000 × 0.32)) = 6 × 960 = 5.760 + bytes 0 (within 15 GB) → **Rp 55.760** ≈ Rp 56k, versus Rp 762.000 under v1.

### D2. Rate card schema: extend columns on the versioned table

New NOT NULL columns on `rate_cards`: `fixed_job_fee_idr`, `video_ceiling_per_gb_idr`, `bytes_free_gb`, `bytes_bracket_1_gb`, `bytes_bracket_2_gb`, `bytes_bracket_3_gb` (seed 30 / 100 / 400, non-decreasing), and `bytes_rate_1_idr` … `bytes_rate_4_idr` (monetary knobs default 0; bounds default 30/100/400). The migration then inserts a v2 seed row with the recommended defaults. The pre-existing v1 row keeps zero monetary defaults — fee 0, ceiling 0 (uncapped), all byte rates 0 (bytes free) — so any draft quote still pinned to v1 recomputes to byte-identical amounts under the new engine (verified by an invariance test). Editing via the dashboard creates v3, v4, … as today; quotes pin versions; previous versions stay read-only.

Alternatives: a JSON rates blob column (rejected — unvalidatable, unindexable, worse DX in SQL and forms); a normalized price-rules table (rejected — overkill for 14 scalar knobs, complicates the single-row "current card" read).

### D3. Quote rows store the component breakdown

`quotes` gains `fixed_fee_idr`, `items_idr`, `bytes_idr` (NOT NULL, default 0). `createQuote`/`issueQuote` compute all three; `amount_idr = fixed + items + bytes` remains the single source of truth for payment validation (unchanged: exact-amount match). The panel displays the breakdown. Freezing semantics are unchanged — issue recomputes and freezes; staleness rules untouched.

Alternative: derive components on read from the pinned rate card + frozen counts — rejected: bytes alone don't determine the split (fee/brackets depend on the card, which the reader would have to trust), and frozen columns make the issued quote self-contained and auditable.

### D4. Google reference: real tier table, covering plan, break-even months

Replace `googleCostReferenceIdr` with a tier table (constant in `src/billing/google-cost.ts`), decimal GB/TB (1 TB = 10¹² bytes, as Google One markets it): Free 15 GB Rp 0, 30 GB Rp 14.500, 100 GB Rp 32.000, 400 GB Rp 75.000, 2 TB Rp 158.000, 5 TB Rp 309.000 per month; bytes above 2 TB are referenced as `min(ceil(bytes/2 TB) × 158.000, ceil(bytes/5 TB) × 309.000)` — with the 5 TB plan in the table, "multiples of Premium" generalizes to "the cheaper of stacking 2 TB or 5 TB plans". The reference shown = cheapest covering plan's monthly price.

`breakevenMonths = ceil(amountIdr / monthly)` (whole months, always rounds up — 400.000 ÷ 32.000 = 12.5 → 13) when a quote amount exists and monthly > 0; within 15 GB the reference is Rp 0 and no break-even is shown (honest: Google is free there; the quote sells the service, not storage savings).

**Input resolution rule (normative):** active quote (draft or issued) → latest non-void quote → live ledger summary bytes (no break-even in that case, no service amount exists). Quote-derived references use the quote's **frozen** bytes and amount, so stale-quote views don't drift when the ledger grows. Tier prices are code constants (Google's public list prices, not the owner's strategy) with provenance and as-of date recorded in `docs/pricing-reference.md`; updating them if Google reprices is a one-constant code change noted in the runbook.

The label text changes from "≈ Rp 90.000 / TB / month" to the tiered wording, e.g. "Google One 100 GB ≈ Rp 32.000/mo (monthly) vs one-time service price · breaks even in ~13 months".

Alternative: keep the linear formula and drop the pretense of real pricing — rejected: it materially misstates the customer's alternative at every size except ~2 TB and undermines the one selling line the modal has.

### D5. Admin editor: extend the existing RateCardEditor form

Add fields: Fixed fee, Video ceiling/GB, Free GB band, Bracket bounds 1–3 (GB, non-decreasing), and Bracket rates 1–4. Bounds and rates are editable; only the resolution multipliers (×1 / ×1.5 / ×2) are shown as read-only labels. The existing "save creates a new version, version history read-only, quote pins version" flow is untouched. This satisfies "configure pricing for later adjustment with no implementation work": after this change ships, every price change is a dashboard edit.

### D6. Backward compatibility & migration

Migration order: (1) `ALTER TABLE rate_cards ADD` the seven new columns with DEFAULT 0 (v1 row becomes fee 0 / uncapped / free bytes); (2) `ALTER TABLE quotes ADD` the three breakdown columns with DEFAULT 0 (existing quotes get 0/0/0 breakdowns; their `amount_idr` is authoritative and never recomputed — only drafts are); (3) `INSERT` the v2 seed row with recommended defaults. Existing drafts pinned to v1 keep their amounts because zeroed knobs are no-ops under the new engine. Rollback: deploy revert + migration down (or leave the columns; they are additive). No data backfill is required anywhere.

### D7. Docs: pricing reference markdown

`docs/pricing-reference.md` captures: the component model, the full knob table with the derivation of each recommended default, the **boundary-invariant rule** and its check table, bracket math from the real Google One lineup **with source and as-of-date provenance** (July 2026 lineup per Indonesian press; Google's official plans page is the source of truth and prices may shift again — they already did in April 2025, with the 200 GB tier retired and 400 GB / 5 TB tiers added in 2025–2026), worked examples (the test folder + typical jobs), the break-even table across library sizes, and how to adjust prices later (dashboard edit → new version). It is the reference for future tuning so the derivations aren't lost in chat history. The billing runbook links to it.

## Risks / Trade-offs

- [Recommended defaults may not fit the owner's market] → Every knob is rate-card data; the doc records derivations; the owner can ship different numbers by editing before first real quote. The engine enforces only structure (brackets, ceiling semantics), never the amounts.
- [The 100 GB fill consumes 96 % of its 24-mo budget (740.000/768.000)] → Deliberate: near-boundary fills use the budget; under-full libraries pay proportionally less. If more headroom is wanted, lower `bytes_rate_2_idr` — a dashboard edit, no code change; the boundary-invariant test then verifies the new rates still fit.
- [Google may reprice again or reshuffle tiers (it did in April 2025 and 2025–2026: 200 GB retired, 400 GB added, 5 TB added)] → Tier constants are one edit away; the runbook documents where; provenance and as-of date live in the doc; the label says "estimate". Bracket bounds default to the current lineup and are editable rate-card columns — a reshuffle is a dashboard edit.
- [Admin sets bytes_free_gb past a boundary (e.g. 50)] → The bracket clamp rule `(max(lower, free), upper]` is defined in the spec, empties lower brackets, and is unit-tested; no validation cap needed, though one could be added later if misconfiguration is observed.
- [Zeroed v1 knobs could surprise someone reading an old card] → Editor displays v1 with zeros and a hint that zeros disable fee/ceiling/bytes on that version; invariance tests pin the recomputation.
- [Bytes charge makes quotes visibly larger for big libraries vs v1] → That is the intent (v1 was ~10–19× under sustainable pricing at mid sizes); the break-even line frames it as ~2 years of Google cost, one-time.
- [Ledger `bytes` can be null on legacy/edge rows] → Spec: null bytes → duration amount only, contributes 0 to totals; tested.
- [Per-bracket ceil could add a few IDR vs exact rational sum] → Bounded by 4 IDR per quote (one ceil per bracket); accepted for integer-domain exactness. (Item-level ceilings are intentional pricing caps, not rounding.)

## Migration Plan

0. **Prerequisite:** archive `add-billing-and-metering` (fully implemented) so `openspec/specs/billing/spec.md` exists; this change's delta then validates and archives cleanly against it.
1. Ship the schema migration (additive ALTERs + v2 seed) — deploy order is safe: old code ignores new columns; new code tolerates zeroed rows.
2. Deploy the Worker (pricing engine, panel, editor, reference).
3. Verify: v1-pinned drafts unchanged (invariance test covers this), new drafts priced under v2.
4. Owner reviews `docs/pricing-reference.md` and, if desired, edits the card (creating v3) before quoting real customers.
5. Rollback: revert deploy; optionally drop the additive columns (or leave them — no data was rewritten).

## Open Questions

- Should customers eventually see the tiered Google reference + break-even, or is it admin-only? (Currently admin-only; unchanged from v1's open question.)
- Are the recommended defaults acceptable to the owner, or should the v2 seed carry different numbers? (Structure ships; amounts are one edit away.)
- The bracket rates trade fill utilization against under-fill value (e.g. rate 3 could be 2.500 for more headroom, or 3.500 to spend the full 400 GB budget); the boundary invariant bounds the choice — final pick is the owner's via rate-card edit.
