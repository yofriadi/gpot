## Context

Builds on the established baseline specs (same app, same D1/KV Worker, React 19 + TanStack Start, shadcn/ui React Aria component foundation with Tailwind v4). The owner confirmed: customers share a Drive folder link; the service reads Drive metadata only (no hosting, no downloads); pricing is computed per photo (megapixels) and per video (duration, with resolution tiers); market is Indonesia (IDR); target price point ~Rp 50.000 per TB-equivalent of Google's ~Rp 90.000/TB/mo cost — deliberately below Google cost as a customer-acquisition deal, with margin visible on every quote; payments via QRIS are deferred — v1 records payment manually by the admin; the billing gate sits on any transition **into** `backing_up`.

> **Amended (2026-09-08):** the below-cost acquisition pricing and the per-item-only model described above were abandoned. See _Amendments_ above; the live pricing is cost-covering with a bytes component. **The `Rp 50.000/TB-equivalent` target no longer applies.**

Drive API facts this design relies on: `files.list` with `fields=files(id,name,mimeType,size,modifiedTime,imageMediaMetadata(width,height),videoMediaMetadata(durationMillis,width,height))` returns full media metadata without downloading content; video metadata may not be populated immediately after upload (needs re-poll); pagination via `pageToken`; listing is read-only and ToS-safe for folders shared with the inspecting account.


## Amendments

### 2026-09-08 — pricing intent superseded by `add-byte-based-pricing`

This change's design is the historical v1 record. Two pricing decisions below were replaced after field testing and must not be read as live policy:

- **Byte-based pricing is now in scope.** The Non-Goal "No byte-based or storage-duration billing" is superseded: `add-byte-based-pricing` adds a one-time, per-quote **bytes charge** (progressive brackets over the quote's total billable bytes) and a per-video byte ceiling on duration charges. *Storage-duration* billing (recurring, time-based) remains a non-goal — the bytes component is one-time at quote time.
- **Acquisition pricing below Google cost is abandoned; cost-covering pricing is adopted.** The original target of ~Rp 50.000 per TB-equivalent (deliberately below Google's ~Rp 90.000/TB/mo as a customer-acquisition deal) no longer holds. The shipped v2 rate card is designed to cover cost: the bytes charge is derived so a one-time quote stays within ~24 months of the customer's cheapest covering real Google One plan at every exact tier fill, and the fixed fee + item charges cover upload labor. Effective bytes-only pricing is therefore roughly Rp 0.67M–5.9M per TB-equivalent depending on library size, not Rp 50k.
- **The Google-cost reference is tiered, not linear.** The display-only reference is now the cheapest covering real Google One Indonesia plan's monthly price (Free 15 GB … 5 TB) with a break-even line, replacing the linear ≈ Rp 90.000/TB/mo estimate.
- **Bracket bounds are rate-card data.** The bytes-bracket upper bounds (30/100/400 GB at seed) are `rate_cards` columns (`bytes_bracket_1..3_gb`), not engine constants, so a price-card tune never touches the engine. Resolution multipliers (×1 / ×1.5 / ×2) remain spec constants.

Rationale and full knob derivations: `openspec/changes/add-byte-based-pricing/design.md` and `docs/pricing-reference.md`.
Cloudflare Workers free-plan limits that shape the design: **10 ms CPU and 50 subrequests per invocation — for HTTP and Cron invocations alike**; D1/KV calls count as subrequests; D1 has no interactive transactions (`batch()` is autocommit, all-or-nothing per batch, no read-then-branch) — every atomic decision is therefore phrased as a **single conditional UPDATE**. Because runs are advanced by BOTH admin actions and a 5-minute Cron trigger, the inspection state machine is concurrent by design and requires an explicit lease.

## Goals / Non-Goals

**Goals:**

- Inspect a customer-shared Drive folder tree (metadata only) as a resumable, crash-safe, _concurrency-safe_ state machine within Workers free-tier limits.
- Build a metering ledger with precise, billable-attribute-based change detection tied to payments — never silently under-billing.
- Compute quotes in IDR from an admin-editable versioned rate card with exactly-defined arithmetic computable entirely from stored ledger data (pricing is a pure function; it never writes).
- Gate upload work: any transition into `backing_up` requires `billing_ok`; growth after payment re-flags but never silently reverts status.
- Show margin (service price vs Google cost reference) on every quote.
- Keep the customer's Drive folder as their own backup; the service never hosts customer bytes.

**Non-Goals:**

- No QRIS or any automated payment rail in v1 — admin records payments manually (QRIS is a follow-up change).
- No per-customer wallets, balances, credits, refunds, or invoices beyond a per-source payment record.
- ~~No byte-based or storage-duration billing — ledger stores bytes, but pricing is per-item, one-time at backup time.~~ **Superseded (2026-09-08):** one-time byte-based pricing is now in scope (see _Amendments_); recurring storage-duration billing remains out of scope.
- No upload execution in this change — the gate unblocks the existing manual upload workflow.
- No deletion of sources with billing history (financial records are retained; matches the owner's non-destructive philosophy).

## Decisions

### D1. Inspection: leased, resumable state machine over Drive API v3, metadata-only, admin's OAuth

The admin's Google account (the same account customers share folders with) provides the OAuth refresh token stored as a Worker secret; access tokens are minted per run and cached in-memory.

**State on the source row:** `inspection_state` (`idle`|`running`|`failed`), `lease_owner` (random id), `lease_expires_at`, `pass_started_at`, `next_page_token`, `folder_queue` (JSON array, BFS order), `last_completed_inspection_at`, `failed_reason`. There is no per-source `paused` state — the ONLY pause mechanism is the global KV flag `inspection:paused`.

**Lease (concurrency safety, normative):** an invocation may advance a source only after winning a claim via a single conditional UPDATE — `UPDATE links SET inspection_state='running', lease_owner=?, lease_expires_at=? WHERE id=? AND inspection_state != 'idle-completed-guard' AND (lease_owner IS NULL OR lease_expires_at < now)` — succeeding iff exactly 1 row changed. All checkpoint writes carry `WHERE lease_owner = ?` (a run that lost its lease writes nothing). Expired leases are reclaimable by the next claimer. Beginning a NEW pass (claim from `idle`) sets `pass_started_at = now`; resumes of a `running` pass keep it.

**Advancement:** admin actions ("Inspect"/"Continue"/"Retry") advance one named source via short HTTP calls. The Cron trigger (every 5 min) advances **at most ONE source per tick** — the oldest claimable (an expired-lease resume, or a source still `idle` that never completed a pass) first. Note: cron does NOT auto-start incremental re-passes of sources that already completed a pass — growth after payment is discovered by an admin-triggered re-inspection (which then clears the gate per the coverage rule), a deliberate choice to keep the auto-advance loop finite — so a cron invocation never exceeds the per-invocation budget regardless of how many sources are active.

**Completion and cursor (never lose mid-pass changes):** a pass is COMPLETE when the tree walk finishes; on completion the run sets `last_completed_inspection_at = pass_started_at` (NOT the completion time) in the same checkpoint write, clears the lease, and returns to `idle`. Files created/modified after their folder was listed but before completion have `modifiedTime > pass_started_at` and are therefore picked up by the next pass — no silent unmetered window.

**Per-invocation budget (CPU-first, closed subrequest accounting):** at most **5 Drive `files.list` pages** with `pageSize=100` (≤500 file objects parsed — fits 10 ms CPU with headroom). Worst-case subrequest table per invocation: OAuth token mint 1 · Drive pages 5 · `open?id=` folder resolution 1 (first pass only) · KV pause check 1 · session lookup 1 (admin-triggered only) · checkpoint (source-row) read 1 · ledger dedupe read ≤2 · ledger batch writes ≤2 · checkpoint write 1 · run start/complete audit writes 2 · completion-time staling/`billing_ok`/`billing_unsettled` updates ≤2 → **worst case ≈ 18 of 50**.

**Listing query per folder (full pass):** `q='<folderId>' in parents and trashed=false`, `fields` as in Context, `pageSize=100`. **Incremental passes** add `and modifiedTime > '<last_completed_inspection_at>'` to `q`. Folder enumeration is always a full tree walk (folder `modifiedTime` is unreliable) — only per-folder listing is incremental.

**File classification (single rule, mimeType prefix first):**

- `image/*` with complete `imageMediaMetadata` (width + height) → billable photo; missing/incomplete → `pending_metadata`.
- `video/*` with complete `videoMediaMetadata` (durationMillis **and** width **and** height) → billable video; missing/incomplete → `pending_metadata` (this covers the documented Drive metadata lag; entries are re-polled on later passes).
- `application/vnd.google-apps.folder` → enqueue into `folder_queue`, never ledgered.
- `application/vnd.google-apps.*` (incl. shortcuts), unknown mimes, files missing required non-media fields → `needs_review` (non-billable until resolved).
- `pending_metadata` entries BLOCK quoting until complete (or audit-logged admin override); pricing never sees incomplete rows and never writes anything.

**Change detection:** a listed file is _changed_ iff its `modifiedTime` differs from the stored `drive_modified_time` (or is not yet ledgered). Unchanged rows are never rewritten (D2's `metered_at` rule).

**Failures:** permission errors (folder not shared with the admin account) set `failed` with `failed_reason` naming the admin email the customer must share with; a rejected OAuth token sets the global pause flag (KV `inspection:paused`), pausing all runs with an admin-visible alert, cleared by the admin after token rotation; quota/5xx errors checkpoint and mark the run retryable (`failed` with checkpoint retained — Retry re-claims and continues the same pass). `last_completed_inspection_at` never advances on partial failure.

- Alternatives: per-customer OAuth (rejected — customers just share a link), downloading files to measure (rejected — hosting cost/abuse), Workers Paid for bigger chunks (not needed at this budget; recorded as an upgrade path).

### D2. Metering ledger: insert-only with named update exceptions; billable-attribute change detection

`ledger_entries` — id, source_link_id, drive_file_id, file_name, mime, bytes, **width, height** (nullable integers; the pricing source of truth — `megapixels` is derived, never stored), duration_ms (nullable), **drive_modified_time**, flags (`pending_metadata`, `needs_review`, `excluded`), metered_at. Constraints: `UNIQUE(source_link_id, drive_file_id)`.

- **Insert-only except:** (1) `pending_metadata` rows updated in place (metadata + flag) until complete; (2) `needs_review` rows updated in place after admin resolution; (3) _changed_ files (per `drive_modified_time`) updated in place with an audit-logged ledger-change entry.
- **`metered_at` refresh rule (normative):** refreshed **only** when a billable attribute changes (bytes, width, height, duration_ms, mime) or when the entry becomes billable (a pending/needs_review flag clears, or a review resolves as billable). Unchanged rows are never rewritten; flag-only or non-billable updates never refresh `metered_at`.
- **`needs_review` resolutions (enumerated):** (a) _exclude_ — mark non-billable (`excluded` flag; never billed; never refreshes `metered_at`); (b) _backfill_ — admin supplies missing dimensions/duration — **available only for `image/*` or `video/*` mime entries**; setting billable attributes makes the entry billable and refreshes `metered_at`. Non-media `needs_review` entries (shortcuts, native docs, unknown mimes) can only be excluded. No manual price entry.
- Deleted-from-Drive files remain in the ledger (metered record); the ledger, not a live listing, is the record.

### D3. Rate card: admin-editable, versioned, IDR, exact arithmetic computable from the ledger

`rate_card` versioned rows — admin-editable via the dashboard (audit-logged); quotes pin the rate-card version. Seed defaults ship draft unit prices (owner revises later); unit prices are integer IDR.

**Pricing calculation (normative, two formulas; pure function over fully-priceable ledger rows):**

- Photo: `amount = unit_price_photo[bucket]` where bucket is by MP = width × height / 1,000,000: `(0,12]` → 1, `(12,50]` → 2, `(50,∞)` → 3. (12.0 MP exactly → bucket 1.)
- Video: `amount = ceil(minutes × unit_price_video_per_minute × multiplier)` where minutes = `max(1, ceil(duration_ms / 60_000))` and the multiplier comes from the tier by `min(width, height)` (the shorter dimension): ≤720 → ×1, 721–2159 → ×1.5, ≥2160 → ×2 — this is what makes the normative 1080×2400 vertical-video scenario land in the 721–2159 tier (×1.5).
- Quote total = exact integer sum of item amounts. No fractional IDR anywhere.
- Worked examples (bare integers; illustrative defaults: photo ≤12MP 2000 / >50MP 6000; video 1000/min): 4000×3000 photo → 12.0 MP → bucket 1 → amount 2000. 1080×2400 vertical video, 95 000 ms → minutes = max(1, ceil(95)) = 2 → tier 721–2159 → ×1.5 → amount = ceil(2 × 1000 × 1.5) = 3000. Odd-price boundary: unit 1001, ×1.5, 2 min → ceil(2 × 1001 × 1.5) = ceil(3003.0) = 3003.

Every quote view additionally shows the reference "Google cost ≈ Rp 90.000 / TB / month (vs one-time service price)" computed from ledger bytes.

### D4. Quotes: one active per source, frozen at issue, staleness enforced

`quotes` — id, source_link_id, rate_card_version, item totals (photo count, video count, bytes), amount_idr, status (`draft`→`issued`→`paid` / `void` / `stale`), created_at, issued_at, paid_at. Constraint: partial unique index `ON quotes(source_link_id) WHERE status IN ('draft','issued')`.

- **Definitions (normative):** the _active quote_ is the quote with status `draft` or `issued` (at most one, enforced by the partial index). `stale` is NOT active. The _latest issued quote_ is the quote with the greatest `issued_at` among non-`void` statuses. `quotes.paid_at` equals the `recorded_at` of the accepted payment.
- **Preconditions to issue:** a completed inspection pass and at least one billable entry; zero `pending_metadata` entries (each precondition overridable with an audit-logged admin override); `needs_review`/`excluded` entries are excluded from totals with a visible warning (they never block). **Guard:** issuing a quote on a source whose `billing_ok` is set is REJECTED — a paid, current source cannot be re-quoted (a new quote would silently close the gate on unchanged content).
- **Single-active rule:** issuing a new quote voids any prior `draft`, `issued`, or `stale` quote. Payment is accepted only against the active quote.
- **Staleness:** a completed pass that inserts a billable entry or refreshes `metered_at` on one marks the source's active quote `stale` via a single conditional UPDATE (`UPDATE quotes SET status='stale' WHERE source_link_id=? AND status='issued'`); `stale` quotes are not payable — a fresh quote must be issued.
- Quote issue/void/stale transitions are audit-logged.

### D5. Payments, the gate, and `billing_unsettled`

`payments` — id, quote_id, amount_idr, note (QRIS transfer reference etc.), recorded_by (admin user id), recorded_at.

- **Acceptance (single conditional UPDATE):** `UPDATE quotes SET status='paid', paid_at=? WHERE id=? AND status='issued' AND amount_idr=?` — 0 rows changed = rejection (wrong amount, not the active quote, or stale); only then is the payment row inserted. Accepted payment sets the source's stored `billing_ok = true` and clears `billing_unsettled`.
- **`billing_ok` lifecycle (stored field, explicit invalidation list):** set by an accepted payment; **cleared** by (a) a completed inspection inserting a billable entry or refreshing `metered_at` on one past the coverage payment's `paid_at` (the most recent payment that set `billing_ok`; Drive deletions never clear it), (b) reopening a source from `cancelled` to `backing_up`, (c) — not applicable for URL edits, which are pre-quote only (D7). Issuing a new quote no longer clears `billing_ok` (the D4 guard makes that path impossible).
- **`billing_unsettled` (stored flag; set only where money is or was owed):** set whenever `billing_ok` is cleared **following a prior payment** (coverage violation or reopen-after-payment); cleared only by an accepted payment. It means "billing unsettled", not "quote missing" — issuing the replacement quote does not clear it.
- **Gate semantics (single conditional UPDATE):** `UPDATE links SET status='backing_up' WHERE id=? AND status='cancelled' AND billing_ok=1` — 0 rows changed = billing rejection with a clear error. The `new` status no longer exists (removed by `simplify-share-links`): sources start at `backing_up` at creation, which predates any billing cycle; the only transition _into_ `backing_up` after creation is a reopen from `cancelled`, and that reopen is gated. Enforced at transition time only; growth discovered while already `backing_up` clears `billing_ok`, sets `billing_unsettled`, flags the source — but never reverts status.
- Gate set/clear events are audit-logged. Billing scope is per-source, one-time (three folders → three quotes).

### D6. Customer view: four-state billing visibility

Customers see, per their source: item counts and a derived payment state — **`not quoted yet`** (no non-void quote issued), **`unpaid`** (active issued quote), **`awaiting updated quote`** (latest non-void quote is `stale`, or is `paid` while `billing_unsettled` is set), **`paid`** (latest non-void quote `paid`, no unsettled flag) — plus that latest issued quote's amount. Surfaced as billing entries (title + state + counts + amount) without the source URL or admin detail. This **modifies** the customer-portal capability via an explicit delta; source titles are admin free text and thereby become customer-visible.

### D7. Source URL edit policy

Editing a `source` link's URL is permitted **only while no quote exists for the source (any status)**; it resets inspection state to `idle` (clearing lease, tokens, queue, cursor), and deletes the source's ledger entries — all audit-logged. Once any quote exists (including `paid`/`void`/`stale`), URL edits are rejected outright: a swapped folder must never silently inherit a ledger, checkpoint, or payment.

Links remain append-only: no delete path exists at all. A source with billing history is retired by cancelling it; the ledger and quotes are retained as financial records. The URL-edit protection prevents rebinding an inspected source to a different folder after a quote exists.

### D9. UI components & admin link list reconciliation

All new admin and customer billing UI surfaces (inspection controls, rate card editor, quote panel, payment dialog, customer billing entries) SHALL consume the shared shadcn/ui React Aria components under `src/app/components/ui/` (`Button`, `Dialog`, `Input`, `Label`, `Badge`, `NativeSelect`, `Field`, `FieldError`) styled with preset `b1Hxdo0a80` theme tokens and Tabler icons. Badges use `default`, `secondary`, or `outline` variants (no `destructive` badge variant exists). As established in `migrate-to-shadcn-ui`, the admin link list continues to display `cancelled` sources by default (retiring in-place), with billing-gate and unsettled indicator flags; this change formally reconciles the `link-management` spec to match this behavior.
## Risks / Trade-offs

- ~~[Pricing below Google cost (Rp 50k vs ~Rp 90k/TB/mo)] → Deliberate owner decision; per-item pricing partially decouples revenue from bytes; quote screen shows both numbers, labeled one-time vs monthly.~~ **Superseded (2026-09-08):** below-cost acquisition pricing was abandoned; the cost-covering byte-based model is described in _Amendments_ and `add-byte-based-pricing`.
- [Admin's OAuth token is a god-credential] → Worker secret, never in D1; `drive.readonly`; runs audit-logged; rotation + pause-clear procedure in the runbook.
- [Drive video metadata lag → underquoting] → Videos with incomplete metadata are `pending_metadata` and **block quoting** until Drive populates them (re-polled automatically) or the admin backfills/excludes (audit-logged override). Chosen strictness: quote later rather than under-bill.
- [Concurrent advancement (cron + admin)] → Lease with conditional claim; checkpoint writes are lease-scoped; expired leases reclaimable; one source per cron tick bounds fan-out.
- [Mid-pass modifications missed by incremental cursor] → Cursor advances to `pass_started_at`, not completion time; the next pass re-lists anything modified during the pass.
- [Small per-invocation budget (5 pages × 100)] → Checkpointed state machine + 5-min Cron auto-advance (one source/tick): a 5,000-file tree ≈ 50 pages ≈ 10 invocations ≈ under an hour unattended; admin Continue accelerates. Workers Paid raises the budget if ever needed.
- [Share-link abuse / folder swapped after quote] → D7 rejects URL edits once any quote exists; coverage predicate catches growth; gate never silently reverts.
- [Manual payment marking can be wrong] → v1 accepted risk (QRIS deferred); payments audit-logged; amount must equal quote; amounts re-derivable from ledger + pinned rate card.
- [needs_review backlog could stall quoting] → `needs_review` never blocks quoting (excluded with warning); admin resolves at leisure.
- [Inspection failure modes] → Permission → `failed` + admin-email message; token → global KV pause + alert; quota/5xx → checkpoint retained, retryable; completed-pass cursor never advances on partial failure.

## Open Questions

- ~~Final unit prices for the rate card (draft defaults ship in seed; owner revises).~~ **Resolved (2026-09-08):** the v2 seed ships reviewed defaults; every price knob is dashboard-editable (see `docs/pricing-reference.md`).
- Whether customers eventually see the Google-cost reference line or only the service price (admin-only for now).
- Cron auto-advance cadence (5 min default; tunable if quota pressure appears).
