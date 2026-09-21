## MODIFIED Requirements

### Requirement: Pricing calculation

Quote arithmetic SHALL be exactly defined and computable from stored ledger columns (width, height, duration_ms, bytes) as a pure function that never writes. The quote total SHALL be the exact integer sum of three components: items (photos + videos), bytes charge, and the fixed job fee.

**Components:**

- **Photo**: megapixels = width × height / 1,000,000 with buckets (0,12] / (12,50] / (50,∞); photo amount = unit_price_photo[bucket]. (12.0 MP exactly → bucket 1.)
- **Video**: billable minutes = max(1, ceil(duration_ms / 60,000)); resolution tier by min(width, height) (the shorter dimension): ≤720 ×1, 721–2159 ×1.5, ≥2160 ×2; duration amount = ceil(minutes × unit_price_video_per_minute × multiplier); the video's **item amount = min(duration amount, per-video byte ceiling)** where the ceiling = ceil(video_ceiling_per_gb_idr × bytes / 10⁹). A `video_ceiling_per_gb_idr` of 0 SHALL disable the ceiling (duration amount uncapped). A video with a null `bytes` ledger value SHALL price at its duration amount (ceiling not applied).
- **Bytes**: the total billable bytes of the quote (sum over priced rows, `bytes ?? 0` per row) are charged progressively in four brackets at `bytes_rate_1_idr` … `bytes_rate_4_idr` (per GB): (0, bytes_free_gb] free, then (bytes_free_gb, b1] / (b1, b2] / (b2, b3] / (b3, ∞) GB, where b1/b2/b3 are the rate-card columns `bytes_bracket_1..3_gb` (seed 30 / 100 / 400) — capacities in decimal GB (1 GB = 10⁹ bytes). Each bracket's charged range is (max(lower boundary, bytes_free_gb), upper boundary] — a bracket whose upper boundary is at or below bytes_free_gb is empty. A bracket rate of 0 SHALL make that bracket free. The charge is exact: per bracket, `ceil(rate × bytes_in_bracket / 10⁹)` with integer byte counts.
- **Fixed job fee**: `fixed_job_fee_idr` added once per quote.

Only fully-priceable rows participate; `pending_metadata` rows are never priced (they block quoting); `needs_review`/`excluded` rows are never priced. Every component amount and the total SHALL be integer IDR values with no fractional rounding at the total level.

#### Scenario: MP bucket boundary

- **WHEN** a photo is exactly 12.0 MP (e.g. 4000×3000)
- **THEN** it is priced in the (0,12] bucket

#### Scenario: Vertical video tier

- **WHEN** a video is 1080×2400 and 95,000 ms long
- **THEN** it bills as 2 minutes at the 721–2159 tier: ceil(2 × unit × 1.5)

#### Scenario: Odd unit price at ×1.5

- **WHEN** a video's per-minute unit price is 1001, tier ×1.5, 2 minutes
- **THEN** its duration amount is ceil(2 × 1001 × 1.5) = 3003

#### Scenario: Per-video byte ceiling binds on a low-bitrate clip

- **WHEN** a 200-minute 720p video is 500 MB (0.5 GB) and the card sets video_per_minute_idr=40, video_ceiling_per_gb_idr=3000
- **THEN** its duration amount (200 × 40 × 1 = 8000) is capped at the ceiling ceil(3000 × 0.5) = 1500, and the item amount is 1500

#### Scenario: Byte ceiling disabled

- **WHEN** the rate card's video_ceiling_per_gb_idr is 0
- **THEN** video items are priced at their duration amount, uncapped

#### Scenario: Video with null bytes

- **WHEN** a priceable video row has bytes = null
- **THEN** it is priced at its duration amount and contributes 0 to the quote's total bytes

#### Scenario: Bytes brackets

- **WHEN** a quote's total billable bytes are 42 GB and the card sets bytes_free_gb=15, bytes_rate_1_idr=12000, bytes_rate_2_idr=8000
- **THEN** the bytes charge is 15×12000 (the (15,30] bracket) + 12×8000 (the (30,42] portion of the (30,100] bracket) = 276,000 IDR

#### Scenario: Bytes bracket rate zero makes bracket free

- **WHEN** total billable bytes are 60 GB and bytes_free_gb=15, bytes_rate_1_idr=0, bytes_rate_2_idr=8000
- **THEN** the bytes charge is 15×0 (the (15,30] bracket, zero rate) + 30×8000 (the (30,60] portion of the (30,100] bracket) = 240,000 IDR

#### Scenario: Free band past a bracket boundary empties lower brackets

- **WHEN** total billable bytes are 60 GB and bytes_free_gb=50, bytes_rate_1_idr=12000, bytes_rate_2_idr=8000
- **THEN** bracket 1 (upper boundary 30 GB ≤ 50) is empty and bracket 2 charges the (50,60] portion: 10×8000 = 80,000 IDR

#### Scenario: Free band within first bracket

- **WHEN** total billable bytes are 8 GB and bytes_free_gb=15
- **THEN** the bytes charge is 0

#### Scenario: Fixed fee once per quote

- **WHEN** any quote is computed
- **THEN** fixed_job_fee_idr is added exactly once, independent of item counts and bytes

#### Scenario: Integer totals

- **WHEN** any quote is computed
- **THEN** every item amount, component amount, and the total are integer IDR values with no fractional rounding at the total level

### Requirement: Admin-editable rate card

The system SHALL provide an admin-editable, versioned rate card in IDR (integer values) defining: the fixed job fee; photo price per megapixel bucket; video price per minute (resolution multipliers ×1 / ×1.5 / ×2 remain fixed by spec); the per-video byte ceiling rate (per GB, 0 = uncapped); the free-bytes band in GB; the three bytes-bracket upper bounds (`bytes_bracket_1..3_gb`, seed 30 / 100 / 400 GB, non-decreasing); and the four bytes-bracket per-GB rates for (free,b1] / (b1,b2] / (b2,b3] / (b3,∞) GB. Quotes MUST record the rate-card version used. Editing the rate card creates a new version (previous versions retained read-only). All price knobs SHALL be adjustable by the admin without code changes. Rate-card edits and version creation MUST be audit-logged.

Every quote view SHALL additionally display a **Google One tier reference**: the cheapest real Google One plan (Indonesia monthly prices, decimal GB/TB as Google One markets them) whose capacity covers the quote's total billable bytes — 15 GB free = Rp 0/mo, 30 GB = Rp 14.500/mo, 100 GB = Rp 32.000/mo, 400 GB = Rp 75.000/mo, 2 TB = Rp 158.000/mo, 5 TB = Rp 309.000/mo; above 2 TB the referenced monthly cost is the cheaper of ceil(bytes / 2 TB) × Rp 158.000 and ceil(bytes / 5 TB) × Rp 309.000. The reference and break-even inputs SHALL resolve deterministically: the active quote (draft or issued) if present, else the latest non-void quote, else — for a source with no quote at all — the live ledger summary bytes; a quote-derived reference uses that quote's frozen billable bytes and amount, and a live-ledger reference (no quote exists) MUST NOT show a break-even because no service amount exists. The reference SHALL be labeled as an estimate of Google's monthly cost vs the service's one-time price, MUST NOT be part of the charged amount, and — when the referenced monthly cost is greater than 0 and a quote amount exists — SHALL be accompanied by a **break-even months** line computed as ceil(service amount ÷ referenced monthly cost).

#### Scenario: Edit rate card

- **WHEN** the admin edits rate-card values (including any of: fixed fee, photo buckets, video per-minute, video ceiling, free GB, bracket bounds, bracket rates)
- **THEN** a new version is created; existing quotes keep their pinned version and amounts

#### Scenario: All price knobs adjustable without code change

- **WHEN** the admin needs to adjust any price (e.g. raise the video ceiling, move a bracket bound, or change the 30–100 GB bracket rate)
- **THEN** they create a new rate-card version from the dashboard; no deployment or code change is required

#### Scenario: Tiered Google reference shown

- **WHEN** a quote with 42 GB of billable bytes is displayed
- **THEN** the view shows the one-time service price and the 100 GB tier's monthly price (Rp 32.000/mo) as the covering-tier reference, labeled one-time vs monthly, and it is not part of the charged amount

#### Scenario: Break-even line rounds up to whole months

- **WHEN** a quote's service amount is 400,000 IDR against a referenced Google monthly cost of Rp 32.000
- **THEN** the view shows a break-even of ceil(400,000 ÷ 32,000) = 13 months alongside the service price

#### Scenario: Free-tier reference

- **WHEN** a quote's total billable bytes are within 15 GB
- **THEN** the Google reference is Rp 0/mo (free) and no break-even line is shown

#### Scenario: Stale quote reference uses frozen bytes

- **WHEN** the billing panel references a stale or issued quote whose frozen billable bytes are 42 GB while the live ledger has since grown to 90 GB
- **THEN** the reference is computed from the quote's frozen 42 GB (the 100 GB tier, Rp 32.000/mo), not the live ledger

#### Scenario: Source panel without a quote

- **WHEN** the admin opens the billing panel of a source that has never been quoted and whose live ledger sums 25 GB
- **THEN** the panel shows the 30 GB tier (Rp 14.500/mo) as the live reference with no break-even line

### Requirement: Quote generation and single active quote

The system SHALL compute a quote for a source from its ledger entries and the current rate card. At most one ACTIVE quote (status draft or issued; enforced by a partial unique index per source) SHALL exist; `stale` is NOT active. The LATEST ISSUED QUOTE of a source is the quote with the greatest `issued_at` among non-void statuses. Issuing a new quote voids any prior draft, issued, or stale quote; payment is accepted only against the active quote. Issuing a quote REQUIRES: a completed inspection pass and at least one billable ledger entry (audit-logged admin override possible), and zero `pending_metadata` entries (audit-logged admin override possible). Issuing a quote on a source whose `billing_ok` is set MUST be rejected. `needs_review` and `excluded` entries SHALL be excluded from totals with a visible warning on the quote (they never block quoting). Issued quotes MUST freeze item totals, amount, AND the component breakdown (fixed fee, items amount, bytes amount). A completed pass that inserts a billable entry or refreshes metered_at on one SHALL mark the source's active quote `stale` via a single conditional UPDATE; stale quotes MUST NOT be payable; a fresh quote must be issued instead. Quote issue, void, and stale transitions MUST be audit-logged.

#### Scenario: Quote from ledger

- **WHEN** the admin requests a quote for a source with a complete ledger and at least one billable entry
- **THEN** the system computes photo/video counts, totals, the component breakdown (fixed fee, items, bytes), and an IDR amount, and records the rate-card version

#### Scenario: Empty or never-inspected source cannot be quoted

- **WHEN** the admin requests a quote on a source with no completed inspection or no billable entries
- **THEN** the quote is blocked with a clear error unless the admin explicitly overrides, which is audit-logged

#### Scenario: Pending metadata blocks quoting

- **WHEN** a quote is requested while ledger entries have `pending_metadata`
- **THEN** the quote is blocked with a clear error unless the admin explicitly overrides, which is audit-logged

#### Scenario: Re-quoting a paid source rejected

- **WHEN** the admin attempts to issue a quote on a source whose `billing_ok` is set
- **THEN** the issue is rejected and nothing changes

#### Scenario: Needs-review excluded with warning

- **WHEN** a quote is computed on a ledger containing `needs_review` or `excluded` entries
- **THEN** those entries are excluded from totals and the quote displays a visible warning

#### Scenario: New issue voids prior quotes

- **WHEN** the admin issues a new quote while a draft, issued, or stale quote exists
- **THEN** the prior quote is voided and only the new quote is payable

#### Scenario: Post-issue growth stales the quote

- **WHEN** a completed pass inserts a billable entry or refreshes metered_at while the active quote is issued but unpaid
- **THEN** the active quote is marked stale and is not payable

#### Scenario: Issue freezes the component breakdown

- **WHEN** a draft quote is issued
- **THEN** its counts, amount, and stored component amounts (fixed fee, items, bytes) are recomputed from the current billable ledger at the pinned rate-card version and frozen; later ledger or rate-card changes never alter the issued quote's numbers
