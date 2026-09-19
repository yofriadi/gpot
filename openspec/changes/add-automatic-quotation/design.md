## Context

Issuing a quotation is a human step today, sitting in the middle of an otherwise automatic pipeline. `POST /sources/:id/quotes` creates a `draft` (precondition checks, override grants) and `POST /quotes/:id/issue` freezes it; both are admin UI buttons. Meanwhile inspection already runs unattended: cron advances one source per 5-minute tick (`worker.ts:37` → `cronAdvanceOne` → `pickCronCandidate`), and pass completion already performs automatic billing side effects in a single D1 batch — staling the active quote on growth and clearing `billing_ok` on a coverage violation (`inspection.ts:431-441`). This change adds quotation issuing to that existing batch.

Constraints worth stating before the decisions:

- **The customer's Drive folder is someone else's data on someone else's quota.** Drive listing is rate-limited per project; metadata polls are one `files.get` per row. A scheduled poll path has to budget both.
- **Payment matching is exact-amount** (`recordPayment`: conditional UPDATE on `status='issued' AND amount_idr=X`) and **stale quotes are explicitly rejected** (`quotes.ts:568`). An unattended issuer therefore cannot both keep a quote payable and let it go stale: those two words name the same row state here.
- **`paid` is not an active status.** The stale UPDATE targets `status IN ('draft','issued')` (`inspection.ts:434`), so growth on a paid source never makes its paid quote stale — it clears the gate and sets `billing_unsettled` instead. Any "when do we re-price" rule that speaks only of stale quotes silently misses every paid source.
- **The completed-pass cursor is the pass's START time** (`inspection.ts:464`), deliberately, so a file created mid-pass is picked up next time. The schema stores no pass-completion instant. Any "N hours since the pass" rule is therefore anchored to measurement *start*, which for a multi-hour chunked pass differs materially from completion.
- **Review resolution only touches `needs_review` rows** (`quotes.ts:741`). A `pending_metadata` entry can be neither excluded nor backfilled, so the admin has no per-row remedy for metadata that never arrives; the only lever is the recovery endpoint's `pending_metadata` override.
- **`rate_cards` is append-only.** No UPDATE path exists anywhere in `src/`. A quote plus its pinned card version is a permanent, exact replay of its *prices*. It is not a replay of its *quantities* — those live only in the ledger, which keeps changing (D9).
- **D1 `batch()` is a single transaction; statements chain on `WHERE changes() > 0`.** The established idiom for conditional multi-write, and the basis for making auto-issue race-safe. It also means a failed statement inside the completion batch rolls back the cursor advance.
- **`RESERVE_FINISH` is load-bearing arithmetic.** The completion reserve exists so an invocation can always finish a pass inside 50 subrequests; auto-issue pre-reads spend from that same budget (D6).

Stakeholders: the admin (loses buttons, gains a status), the customer (receives an unattended-generated bill, and will ask what it is made of — the follow-on breakdown change), and the operator of the cron (whose per-tick budget is now shared with metadata polls and re-issues).

## Goals / Non-Goals

**Goals:**

- A completed inspection pass yields a payable quotation with no human in the loop, and *nothing else can prevent a source from ever being priced* — every wait the design introduces must be self-clearing, for unpaid **and** already-paid sources.
- Removing the human must not remove the judgement the human supplied: the cases where an admin would have overridden a block need a defined automatic answer, not a silent failure.
- An unattended process must not withdraw a payable amount, reprice identical content, or emit contradictory amounts for one submission.
- Every existing quote, payment, and pinned rate-card version keeps its meaning.

**Non-Goals:**

- The itemized breakdown *view* (follow-on; depends on this change only for "no buttons"). This change does freeze the data that view needs (D9), because deferring it turns out to be lossy.
- Payment channel integration. QRIS stays manual for now; this change is deliberately flow-correct-first.
- **Scheduled re-inspection** — cron still never re-walks a source that completed a pass, so growth after issue is not detected automatically. The poll and re-issue claims added here finish a first bill and complete a suppressed one; neither *discovers* new content.
- Changing what the customer may see. Today's spec permits counts + latest issued amount + derived state; this change neither widens nor narrows it.
- Repricing historical quotes. Amounts already issued or paid are immutable — including the frozen quantities of D9, absent on rows issued before this change lands.

## Decisions

### D1: Issue inside the pass-completion batch, not as a follow-on call

The pass-completion `finishBatch` already runs two conditional UPDATEs with `onlyWhenChanged` audit rows. Auto-issue joins it as further batched statements.

Alternative considered: a separate `maybeAutoQuote()` invoked by `cronAdvanceOne` after `advanceInspection` returns `completed`. Rejected — it splits one logical transition across two transactions, and it would not fire when a *human* presses Inspect/Continue/Retry, which is the common path. In-batch issuing carries its own lease predicate (`AND EXISTS (SELECT 1 FROM links ll WHERE ll.id=? AND ll.lease_owner=?)` on the void/INSERT guards), so a run that lost its lease cannot issue a price. The completion batch advances the cursor while retaining the lease, runs the guarded quote statements, and only then clears the lease and pass checkpoint. Clearing the lease before issuing would make the ownership predicate fail even for its legitimate owner.

Consequence: a mid-pass source may be `awaiting_quote` without being empty. Completed billable sources missing their first quote are also scheduled by D5 reason 4; unfinished passes retain a resumable checkpoint. D11 defines the snapshot and ledger-write fences used by completion.

### D2: `autoIssueQuote` is a new function; `createQuote`/`issueQuote` stay for recovery

Auto-issue cannot express itself through `createQuote`, which throws conflicts designed for a human to read. Its predicate table is in D3/D4; the shape is that every manual *error* becomes an automatic *no-op*, and overrides are unavailable.

Both paths share `computeQuotePrice` and frozen-column helpers; predicates differ, arithmetic does not. Recovery fixtures must explicitly account for inspection already creating a quote. `overrides` remains recovery-only. Automatic issue uses the current card at commit; recovery issue preserves its draft's pinned version while recomputing quantities.

Because `createQuote` still inserts `status='draft'` (`quotes.ts:315`), retiring `draft` means *not reachable automatically and not offered in the UI*, not *never written*. This has a hard consequence the first draft of this design missed: **the automatic path must void an open recovery draft.** `draft` occupies `quotes_one_active_per_source`, so an `INSERT ... 'issued'` competing with a live draft violates the index and — inside the completion batch — rolls back the cursor advance and every other write, making the same failure repeat on every tick until a human intervenes. The void set therefore stays `draft, issued, or stale`, matching the baseline.

### D3: Automatic issuing predicates — order and content

Five predicates, evaluated in this order. Each no-op writes nothing and raises nothing.

| # | Predicate | Result |
|---|---|---|
| 1 | no billable entries | no-op |
| 2 | an active `issued` quote is in force | **no-op (do not reprice)** |
| 3 | `billing_ok = 1` | no-op |
| 4 | `pending_metadata > 0` and the cursor is younger than the hold bound | **hold** |
| 5 | latest non-void quote issued within the cooldown | **suppress** |

None of the five may be evaluated from a pre-batch read. The completion transaction starts with a snapshot check, applies guarded quote/coverage invalidation, advances the cursor, issues, and finally releases the lease. Ledger-writing transactions already apply invalidation immediately (D11); repeating the invariant before issuing also covers legacy state. All five write predicates are in-batch SQL; supporting reads are for arithmetic and diagnostic labels only.

Predicate 2 is new since the first review round and is the linchpin of D5. Without it, a *no-change* admin Inspect completing more than 24h after an issue would void a payable quote and re-issue one — possibly at a new rate-card version, for identical content. That is an invisible side effect of a diagnostic button, and it is precisely the void-churn that D4 cites when rejecting re-issue-and-void. Content that actually changed is already covered: the staleness invariant (D7) makes the quote `stale`, so it is no longer an *active issued* quote and predicate 2 does not fire. The two rules together mean "polling may run often; repricing happens only when the ledger moved."

**Its first formulation was wrong, and no ordering of the batch could save it.** The draft read `issued_at >= last_completed_inspection_at`. The cursor is the completing pass's **start** (D4) and is advanced in the same batch auto-issue joins, so the comparison depends on where auto-issue's statements sit relative to that advance — and both placements fail. After the advance, a quote issued during a long pass compares against a cursor already ahead of it, so the *first* no-change re-inspection reprices. Before it (or read pre-batch, as D6's supporting reads would), the pass no-ops, but the cursor then jumps past `issued_at`, so the *second* no-change re-inspection reprices. A single-pass test passes either way, which is how it survived two rounds.

The fix is to drop the timestamp comparison entirely: **an active issued quote exists → no-op**. Invalidation runs with every billable write and again before issuing. A quote still active after that check covers the unchanged billable revision. Two consequences remain load-bearing:

- Predicate 2 inherits the same ordering dependency already recorded for predicate 3 (Risks): it must read **in-batch** state, after the stale UPDATE, never a pre-batch TS read. Task 2.5 now covers all five predicates for this reason.
- The no-reprice guard is what makes D5 reason 3's unconditional polling safe. Remove predicate 2 and the follow-on-bill path reopens the repricing hole; remove reason 3's freedom and the follow-on bill is unreachable. Tests 8.4 and 8.7 pin both halves, and 8.4 now runs two consecutive no-change passes for exactly the reason above.

Review remediation: a timestamp alone does NOT establish this equivalence because writes and issues can share a second. A billable-content revision now orders additions, attribute changes, and billable membership removals, while row revisions fence external responses. `metered_at` retains its refresh semantics; it is a legacy fallback, not the sole invalidation signal. See D11.

Predicate 3's placement is not cosmetic: the `billing_ok` read must observe the gate-clear made by the *same* batch, so it cannot be a pre-batch TypeScript read — task 2.5 pins all five predicates to in-batch state, and task 2.10 tests the assertion.

### D4: Hold on pending metadata, anchored to the stored cursor, evaluated on advance

A source with pending metadata holds if it has billable content, no active issued quote, billing_ok unset, and an unexpired **last_completed_inspection_at + 24h** bound. There is no issued-at/cursor comparison.

The anchor is a forced choice, and naming it matters. That column is the pass **start** (`inspection.ts:464`), and no completion instant is stored anywhere. So the hold clock begins when measurement began, not when it ended. Consequences:

- A pass that took 6 hours gets 18 hours of hold rather than 24. Acceptable — metadata has been aging during the walk too.
- A pass longer than 24 hours expires its hold before completing, so its own completion can issue the known subset immediately.

Rejected alternative: adding a `pass_completed_at` column to store the true completion instant. It is one nullable column and would make the rule match its prose, but the cursor's START semantics exist for the incremental-listing invariant and introducing a second, nearby timestamp invites exactly the confusion this note exists to prevent. If this change grows, revisit; do not silently mix the two.

The bound is **not** configurable — periods are not prices, and the repo's "a price change is never a code change" doctrine is about prices. Rejected: a `billing_state='quoting'` column (second source of truth) and a placeholder quote row (fake `amount_idr`, collides with exact-amount matching).

### D5: Four cron claim reasons, priority-ordered, each self-terminating

`pickCronCandidate` returns one id per tick on a `LIMIT 1`. It gains two reasons beyond the existing first-pass claim:

```
 1  running AND lease expired or released        resume unfinished work
 2  idle AND no completed pass yet               first pass
 3  idle AND pending > 0 AND cursor > now − 7d    metadata poll
 4  idle AND completed cursor AND billing_ok = 0
      AND (pending = 0 OR cursor <= now − 7d)
      AND billable > 0 AND no active quote
      AND (no non-void quote OR latest is stale OR (paid AND billing_unsettled))
      AND latest issued_at <= now − 24h          finish a bill without Drive
```

Three corrections from the second review shaped this, and all three were reachability holes rather than wording:

- **Reason 3 must not be conditioned on "no quote for the cursor."** The first draft required it, and that made the promised follow-on bill unreachable: issuing at hold expiry creates exactly such a quote, so still-pending rows were never polled again; pending rows only become billable through polling; scheduled re-inspection is a non-goal; and there is no admin remedy, since Review cannot touch `pending_metadata` (Context). The source simply sat priced-and-stuck. Dropping the clause means a priced source keeps polling late rows, and D3's predicate 2 keeps that polling from churning a fresh quote every window. It terminates on either of two conditions — pending drains, or the 7-day `QUOTATION_POLL_WINDOW_HOURS` edge passes.
- **Reason 4 must cover the paid case.** A paid quote can never go `stale` (D2/Context: the UPDATE excludes `paid`), so a cooldown-suppressed re-price of a *paid* source had no claim path at all and would wait on a human forever, contradicting the same change's own "composes rather than overriding" claim. `billing_unsettled` is the signal to use.
- **Every claimed invocation bumps `updated_at` in its claim statement, no-ops included.** The existing new-pass and resume claims already carry `updated_at=datetime('now')` (`inspection.ts:253-259`); the new poll and reissue claims must follow that idiom rather than invent a finish-time write. A no-op reissue that bumps nothing stays the oldest candidate in its tier and starves every other reason-(4) source — and because strict priority means a reason-(4) source may already wait behind an unlimited queue of higher-tier work, a permanently stuck tier-4 head is the worst case of that ordering, not an edge case.
- **A `rejected` candidate bumps `updated_at` too**, at the rejection site (`routes/inspection.ts:166-173`), so a URL that never resolves as a Drive folder cannot be reselected every tick. This guard is orthogonal to the claim-time bump: it covers candidates selected but never advanced, which no claim statement reaches.

Priority is the leading sort key with `updated_at ASC` **inside each tier**; fairness is within a tier, not across priorities. Reasons 3–4 can wait behind unfinished and first-pass work. Reason 4 performs **zero Drive calls** and recomputes from the ledger at the current card. Inside the polling window, pending rows use reason 3. At and after its seven-day cutoff, reason 4 remains eligible with pending rows: an outstanding cooldown replacement or missing first price must finish without more Drive reads. The cutoff neither clears pending flags nor reprices an unchanged issued/paid quote.

Reason 3 is a **poll-only** invocation: re-polls pending rows and exits. It must not walk the tree, must not create or complete a pass, and must not advance the cursor — otherwise polling moves its own goalposts. `advanceInspection` gains `poll` and `reissue` modes alongside `inspect`/`continue`/`retry`/`cron`.

### D6: Budget arithmetic, stated rather than assumed

`PENDING_POLLS_PER_INVOCATION = 3` with one source per tick is ≤ 864 rows/day, and it also binds in-pass polls (which share the tree walk's budget). A folder of freshly uploaded 4K video does not resolve under that, so the 24h bound would fire for the wrong reason — "we polled too slowly," not "metadata is unavailable." Poll-only invocations get a dedicated bound near 35, budgeted against `MAX_SUBREQUESTS = 50`. In-pass polling keeps 3: the two constants solve different problems.

The per-row cost is one Drive `files.get`; the D1 side is batched (one read for the selected page of pending rows, one batched write flush), *not* one subrequest per row as an earlier draft of this doc claimed. 35 rows therefore fit with room left for the staleness update and audit rows.

Two budget consequences to measure, not assert:

- `RESERVE_FINISH = 11`: three attempts × (one snapshot batch + one guarded completion batch) = 6; one optional diagnostic read; one fallback checkpoint; three spare calls for failure/KV handling. `RESERVE_METADATA_PASS = 9`: one poll flush + six pricing-attempt calls + one diagnostic read + one lease release. Each real Drive call reports actual HTTP cost including token minting. Entry points contribute the two session or cron-selection reads already spent.
- Reason-(4) re-issues consume no Drive allowance, which is why adding them is cheap despite shared ticks.

Honest limit: at ~35 rows/tick, one source per tick, and ticks shared across reasons, a 3,000-video bulk upload cannot resolve within 24h. The bound fires and re-billing continues; the 7-day poll window keeps resolving rows long after that, with each newly-billable row staling the price in force. This improves the case materially; it does not eliminate it. Eliminating it is a throughput decision (sources per tick, polls per budget) that belongs with scheduled re-inspection, not here.

### D7: Staleness keys on billable content, not on passes

The retained rule is that a completed pass stales an issued quote when a billable entry has `metered_at > issued_at`. That rule and this change do not compose: an entry can become billable by two other routes, neither of which triggers it.

```
      entry becomes billable
              │
   ┌──────────┼────────────────────┐
   ▼          ▼                    ▼
 pass      metadata poll      review backfill
 completion (new in D5)      (quotes.ts:778, existing)
   │          │                    │
   └── stale ─┴── stale ───────────┘── NOTHING. quote stays payable
```

The worst case is the third: an admin resolves a `needs_review` row into billable against an issued, payable quote and nothing invalidates it. The gate-clear predicate compares `metered_at` to *payment* `recorded_at`, so a backfill before payment is invisible to that path too — the under-bill is permanent, not deferred. Manual flow had a human re-checking; automatic issuing with the Review action retained in the panel (D10) makes this routine.

Decision after review: apply revision-based invalidation (with legacy timestamp fallback) in EVERY ledger-write transaction, including each listing page and pending-update flush, not just pass completion. That transaction also clears paid coverage. Review exclude remains a no-op for pricing because needs_review was already non-billable. Before issue the same invariant is checked again under the pricing snapshot guard. A stale row is subsequently voided when replaced; its stale audit preserves that transition.

Scope consequence worth naming: this widens the change from "add a trigger" to "make staleness a ledger invariant," and it amends a requirement (`Metering ledger`) the first draft left untouched. Keeping backfill out would have meant shipping an automatic biller whose own panel button defeats it.

### D8: Panels render the pinned rate card

`sourceBillingPanel` calls `currentRateCard()` (`quotes.ts:163`, `ORDER BY version DESC LIMIT 1`) while the quote it displays pins `rate_card_version`; `issueQuote` already loads by version (`quotes.ts:423`). The panel is the outlier. It gains a version-pinned lookup for the quote it renders, falling back to the current card when the source has no quote yet — the forward-looking reading, and the only place the latest card is right.

A bug fix, not a feature, but load-bearing: once issuing is automatic, no human is noticing that the displayed unit prices don't produce the displayed total.

### D9: Freeze the quantities, not just the prices

Append-only rate cards (a premise of D8) freeze *prices*. They do not freeze *quantities*: photos per megapixel bucket, video minutes per resolution tier, and bytes per bracket exist nowhere on the quote row, and the ledger that produced them keeps moving. So the follow-on breakdown view cannot be built later from what this change stores — for a source whose quotation was issued automatically and whose ledger has since grown, the item detail is unrecoverable, and the waterfall would silently describe a ledger that no longer exists.

Decision: write the per-bucket quantities to the quote row at issue, as one nullable `text` column holding compact JSON. Precedent for a frozen JSON artifact on this exact table is `quotes.overrides`. Rejected: a `quote_lines` table (N rows per quote, a join, and columns for a structure fixed by the pricing spec) when the read is always "fetch this quote, show its lines"; recomputing live from the ledger (cannot answer what a bill asks, which is *what did you charge me for*).

Nullable and never backfilled: quotes issued before this change keep exactly the three component totals they have, and the view must degrade for them as `hasBreakdown()` already does.

The current payload is v2: alongside the quantities it freezes the pinned card and per-tier sums of individually rounded video duration charges and final capped charges. Aggregate minutes plus a count of capped videos cannot reconstruct per-file rounding/caps. v1 detail stays readable but is not presented as an exact video replay. All arithmetic uses checked integers with BigInt intermediates and safe JSON/SQLite integer outputs.

### D10: The UI goes read-only on lifecycle, not on everything

Removed: Create quote, Issue, Void, and the `draft` badge. Retained: the quotation display, **Record payment**, and needs-review resolution — the last because it is a data-quality action on ledger rows, not a pricing decision, so it is the one human step this change keeps. Added: a state explaining "being measured, price to follow," and a not-payable presentation for both cooldown cases (a stale quote, and a paid-and-unsettled source inside its window) rather than offering an action that will be rejected.

### D11: Review remediation — atomic ledger writes and pricing snapshots

`links.ledger_revision` starts at zero for the existing ledger. Triggers advance it on billable insertion, attribute changes, membership changes, or ledger deletion. `ledger_entries.revision` fences content updates; attempt-only `metadata_polled_at` writes do not advance it. Historical quotes retain NULL revisions and their original amounts; NULL means baseline zero plus a legacy timestamp coverage check.

Every inspection INSERT/UPDATE checks the invocation's lease owner and non-cancelled status in SQL. Polling compares a row revision read before files.get. Listing does not know page IDs before files.list, so it captures the source's billable revision before the request, then snapshots that revision and the page's dedupe rows in one post-request transaction. A backfill during the request changes the source revision and discards the obsolete response. Row compare-and-set guards protect changes after that snapshot. A failed guard checkpoints the original page token/queue/progress and retries through cron/Continue; it never advances past the conflicted page. Excluded rows remain untouched. Each ledger batch includes stale-quote and paid-coverage invalidation with the same lease fence. Audit INSERTs chain only from actual changes. RETURNING rows count ledger mutations because D1 metadata counts include trigger writes.

Pricing reads the card, source revision, ledger, and pending count in one D1 snapshot. Every void/issue/completion write checks revision, pending count, current automatic card version, source status, and lease owner. A conflict retries at most three times. Exhaustion leaves an unfinished completion checkpoint for cron; no partial cursor advance, quote void, lease release, or success audit is committed. Recovery issue uses its pinned card and returns a conflict instead of silently committing stale quantities. Payment acceptance rechecks quote coverage in its conditional UPDATE.

Automatic planning reads the SQL eligibility projection before calculating: it accounts for quote/paid-coverage invalidation and the incoming completed-pass cursor. If issue is a no-op, hold, or suppression, no current-card amount is calculated. Every completion/invalidation write then rechecks that same projected non-eligibility inside the transaction, as well as the usual snapshot fence. If a concurrent void/payment changes eligibility, the attempt writes nothing and retries with a fresh snapshot. Successful pricing still uses the post-invalidation, post-cursor issue predicates.

The void set is captured inside the replacement transaction, not the earlier pricing snapshot. A guarded `INSERT … SELECT` records the actual draft/issued/stale IDs in a void audit with an invocation UUID; the immediately following UPDATE voids exactly those IDs under the same eligibility guard. The replacement's issue/create audit reads that same operation's IDs. All statements share one D1 transaction, so a concurrent recovery replacement can change the set before commit but cannot produce mismatched immutable audits.

### D12: Review remediation — scheduling, errors, and source edits

Pending rows rotate by `(metadata_polled_at ASC, id ASC)`. Failed or unresolved attempts rotate too, without changing content revision or metered_at. Pending, needs_review, and excluded transitions are mutually exclusive: moving review→pending clears review, and exclusion clears pending as well as review. Poll reads/writes exclude review/excluded rows. Quota-related 403s are transient; files.get uses file fields directly, while listing wraps them in files(...).

Authentication failure during metadata-only polling commits prior resolutions/invalidation, releases to idle, then sets the global pause. Clearing the pause resumes metadata-only work at the original completed cursor, without a new tree pass or hold. Retry uses metadata-only work only when the latest persisted inspection.fail audit explicitly records metadataOnly=true and a completed cursor has no tree checkpoint; after seven days it uses database-only pricing. An empty checkpoint alone is not evidence of metadata work: pre-claim folder resolution failures retry resolution and start the requested tree pass.

Cron's first tier includes released running checkpoints, not only expired leases. The pricing tier includes completed billable sources with no non-void quote and outstanding prices after the polling cutoff. Permanently invalid URLs/non-folders become failed and leave the automatic queue. Failed tree passes require Retry; failures persist the current invocation's token, discovered folder queue, and completed-folder count, not only the checkpoint from a prior invocation. An orphaned metadata lease is released without changing its completed cursor.

Pre-claim reads capture the source state/cursor/checkpoint and the audit-log high-water ID in one query. Claims and pre-claim failure writes recheck that snapshot and the absence of a newer inspection.start audit for that source. This fences URL edits and same-URL runs even if the newer run has already released its lease. Obsolete resolution errors return busy without failure audits or global pause changes.

Deterministic `PricingError` failures are not snapshot contention. Completion retains its finished-tree checkpoint without advancing the cursor; metadata-only pricing leaves the original cursor/checkpoint untouched. Both record an actionable failed reason and release the lease, leaving cron until an explicit Retry after correction. Pricing snapshots are counted even if calculation rejects. Review backfill first validates the proposed billable subset, including aggregate frozen detail, and fences the write against source revision, pending count, card version, and row revision. Unrepresentable inputs return a 400 without changing flags, coverage, or audits.

URL reset rechecks no quote/live lease and the prior URL/status in the same transaction as ledger deletion. A rejected combined URL/status change cannot erase the ledger. Every later transition into backing_up checks billing_ok and the cancellation marker, including an indirect cancelled→backed_up→backing_up route.

### D13: Review remediation — presentation and payment correction

Read-only admin presentation distinguishes cancelled and settled states, hides recovery drafts, uses each historical row's pinned prices and issue time, and shows the free Google reference. Frozen bracket bytes render exact decimal GB down to one byte (7,000,000 bytes → 0.007 GB), never summary rounding. A never-quoted source renders its current-card basis independently of quote sections.

The client normalizes absent additive fields from older workers: pinned cards default to an empty list, frozen detail to null, and quotation status to unavailable (distinct from a current worker's never-inspected state). Payment/history remain usable. A returned card can explain a historical quote only when its immutable version matches; unrelated current prices are never substituted. Customer billing refreshes after submission and on visible timers/focus/visibility events, deduplicates concurrent reads, retains successful data on failure, and provides Retry.

The API retains recovery drafts in activeQuote/history for cached previous clients to reach Issue/Void after Create. The new view filters them from display; server quotation state, pinned-price selection, and Google reference use only published rows. Client normalization rebuilds the Google reference from non-void published quotes (or live-ledger bytes without an amount), so an older worker cannot expose a hidden draft's price or break-even. Historical legacy cards are fetched together using a single JSON-bound version set, not one D1 request per card.

Payments accept the full exact quote amount only. There is no difference-only payment, refund, transfer, or reversal API. Paid quotes cannot be voided, and an unchanged paid source cannot be re-quoted. Wrong-quote payments require operator reconciliation outside these endpoints; the runbook must not prescribe a difference payment or fabricated growth.


## Risks / Trade-offs

- **No human reviews the first price a customer is billed.** → The panel shows the frozen components and quantities, which sum by construction. A wrong price is a wrong rate card, which is the thing the admin *should* be editing.
- **The hold bound silently bills a subset at expiry.** → The warning names the excluded count, the audit row carries the reason, and D5's 7-day poll window keeps resolving rows afterwards so the follow-on bill actually arrives (the failure the first draft had).
- **Polling a priced source costs Drive calls for up to 7 days.** → Bounded by the window, ~35 rows/tick, and gated on `pending > 0` — a settled source is never polled. D3's predicate 2 is what makes this safe for billing: frequent polling, repricing only on real change.
- **Permanently unavailable metadata stays unresolved.** Polling ends at seven days; it does not clear pending flags or reprice an unchanged quote. Outstanding missing prices and suppressed replacements still complete through database-only pricing. Recovery may explicitly issue the known subset with the pending_metadata override. Review cannot resolve pending rows.
- **A cooldown-suppressed re-price leaves the customer nothing to pay.** → Bounded to one window and self-clearing for both stale and paid-and-unsettled sources (D5 reason 4), and surfaced as `awaiting_updated_quote` rather than a silent gap. Accepted deliberately: the alternatives were an under-bill or a shifting amount.
- **Cron throughput is shared, and strict priority makes it asymmetric.** First passes and expired-lease resumes (reasons 1–2) can delay reasons 3–4 indefinitely; `updated_at` fairness holds only within a tier. The seven-day boundary bounds Drive polling, not that scheduling delay: an outstanding price remains claimable afterward. Increasing sources-per-tick is deferred throughput work.
- **`billing_ok = 1` no-op could mask growth on a paid source.** → The gate clear happens in the same batch before the predicate is evaluated, and D5 reason 4 catches the cooldown-suppressed remainder. Because the read must see that in-batch clear, the predicate cannot be a pre-batch TS read — asserted by task 2.5's SQL-level guard and test 2.10, not by reasoning.

## Migration Plan

**BLOCKED by adversarial finding 11.1:** the sequence below is the original proposal, not a safe deployment procedure. Previous-worker writes after 0011 can create NULL-revision quotes against nonzero source revisions, causing rejected payments or duplicate billing on roll-forward. Do not execute this rollout or its unmodified-previous-worker rollback until a revision-aware compatibility release or a drained-write/restricted-rollback contract is approved and verified.

1. Apply 0010 (audit and void legacy drafts; nullable item detail) and 0011 (source/row revisions, polling attempt time/index, nullable quote revision, revision triggers). Historical amounts and item detail are never recomputed.
2. Deploy the worker with auto-issue in the pass-completion batch, the poll and re-issue claim reasons, and the D7 staleness update on the backfill path. Nothing is priced retroactively: sources only get quoted when advanced, so already-issued and paid quotes are untouched.
3. Deploy the UI (buttons removed, held/not-payable states added). Old UI/new worker retains the recovery endpoints; new UI/old worker normalizes missing additive fields, shows quotation status as unavailable, preserves payment/history, and renders only version-matched historical prices.
4. Runbook: state that growth is **not** discovered automatically, that a cooldown-suppressed source is temporarily not payable **by design** and resolves itself, and that a stuck `pending_metadata` row is handled by the recovery override (not Review).
5. **Rollback**: redeploy the previous worker. Auto-issued quotes are ordinary `issued` rows, so the manual panel operates on them unchanged; `item_breakdown_json` is unread by old code. Voiding legacy drafts is not reversed, and cannot be — those drafts were unrecoverable under the new flow by construction.

## Open Questions

- Should reason-(4) re-issue use the *current* rate card (decided, D5) or the card the superseded quote was pinned to? Pinning turns a cooldown into an accidental price lock; the current card means a repricing can move a customer's amount while they were mid-window. Chosen for simplicity and for consistency with "automatic issuing prices at the card current at issue," but this deserves a second look before shipping.
- Is `QUOTATION_POLL_WINDOW_HOURS = 7 days` the right patience? It is now the only thing that ends polling for a stuck row, so it trades Drive-quota spend against the chance metadata arrives late. No data yet on how long video transcode actually takes in this deployment.
- Does `billing_ok = 1` suppress re-issue even when growth *did* appear without the gate clearing? The stale and gate-clear UPDATEs look mutually exclusive by construction; assert it in tests rather than reasoning about it.
- Which panel is the customer's when the breakdown change lands — a detail view, or an expanded entry in the existing billing list?

## Decided since review (do not re-litigate at implementation)

- The review-backfill confirmation **is** in scope (task 6.4) — it became cheap once D7 made backfill invalidate a payable amount.
- Reason-(4) re-issue uses the **current** rate card (D5), subject to the first open question above.
