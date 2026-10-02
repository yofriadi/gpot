# Billing

## MODIFIED Requirements

### Requirement: Leased inspection advancement

An invocation SHALL advance a source's inspection only after winning a lease claim: a single conditional UPDATE setting the running state with a fresh lease owner and expiry, succeeding only when no unexpired lease exists. All checkpoint and resolution writes SHALL carry the lease owner so a run that lost its lease writes nothing. Expired leases SHALL be reclaimable by a new claim. Runs SHALL be advanced by admin actions ("Inspect", "Continue", "Retry") via short HTTP calls, by the submission- and share-triggered first-pass kick, and by a scheduled Cron trigger; one Cron tick SHALL advance at most one source (the oldest claimable first).

The Cron claimable set SHALL include, in explicit priority order:

1. a `running` source whose lease has expired OR was released at a budget checkpoint (unfinished work resumes first);
2. a source whose **first pass has never completed** (`idle` and no completed-pass cursor);
3. a source **still holding pending metadata** — `idle`, `pending_metadata > 0`, and its completed-pass cursor is within `QUOTATION_POLL_WINDOW_HOURS` (7 days). This reason is deliberately **not** conditioned on whether the source already has a quotation: a quote issued at hold expiry must remain able to acquire the entries that resolve late, and it must remain able to do so without an admin pressing Inspect. Polling is bounded by the window and terminates when pending drains;
4. a source that **needs a price and no Drive data** — `idle`, a completed-pass cursor, `billing_ok=0`, at least one billable entry, **no active quote**, and either zero pending entries OR a cursor at or before `now − QUOTATION_POLL_WINDOW_HOURS`. Its latest non-void quote is either absent, `stale`, or `paid` with `billing_unsettled`. Any previous non-void issue is at or before `now − QUOTE_REISSUE_COOLDOWN_HOURS`. This completes suppressed re-bills and missing first quotes without walking Drive, even after polling stops with unresolved metadata.

A source is claimable only when it is a non-cancelled `source` whose URL is a Drive URL. Reasons SHALL be selected with the priority as the leading sort key and `updated_at ASC` as the tiebreaker within each priority. Fairness is therefore **within** a tier: no source can be starved by another source claiming the same reason. Across tiers the ordering is deliberately strict — a queue of reason-1 or reason-2 work delays reasons 3 and 4 indefinitely, which is the intended cost of never making a new customer wait behind metadata polling. Each reason's predicate SHALL be able to go false on its own terms: polling ends at the window edge or when pending drains, and reason 4 ends when the re-issue inserts an active quote.

Candidate selection SHALL advance every claimable reason through the same starvation guard: when the selected candidate is rejected without writing anything (e.g. a URL that never resolves as a Drive folder), its `updated_at` SHALL be bumped so it cannot be reselected on every tick and starve the rest of the queue. Every claimed invocation — including a poll and a database-only re-issue, and including one that ends as a no-op — SHALL claim a lease and SHALL bump `updated_at` **at claim time**, in the claim statement itself, so a candidate that writes no billing state still yields its place in its tier's round-robin.

Permanently invalid folder URLs and `open?id=` links resolving to a non-folder SHALL be marked failed, not rotated forever in the first-pass tier. Claim SQL SHALL recheck the URL and non-cancelled status read before folder resolution. A reclaimed metadata-mode lease with no tree checkpoint SHALL be released without fabricating a completed pass. Failed real passes are retried explicitly by the admin; released or expired running checkpoints are resumed by cron.

Failure writes before a lease claim SHALL recheck the observed URL, inspection state/cursor/checkpoint, and absence of an intervening successful lease claim. A resolution error or non-folder response SHALL NOT fail an edited source or a newer completed inspection of the same URL, emit a failure audit, or set the global pause on behalf of an obsolete invocation.

#### Scenario: Retry of a pre-claim reinspection failure

- **WHEN** a previously inspected open?id source fails folder resolution before a new pass claims its lease, then the operator retries after fixing access
- **THEN** Retry resolves and walks the requested folder; it SHALL NOT infer metadata-only work from the prior completed cursor and empty checkpoint

#### Scenario: Folder resolution loses to a source URL edit

- **WHEN** a source URL is edited while resolving the old open?id link and that resolution then fails or returns a non-folder
- **THEN** the old invocation exits without failing the corrected source, which remains eligible for inspection

A metadata-poll invocation SHALL NOT walk the folder tree, SHALL NOT create or complete a pass, and SHALL NOT advance the completed-pass cursor, so polling cannot restart a hold clock. A re-issue invocation for reason 4 SHALL perform no Drive API call at all.

#### Scenario: Same-URL inspection wins during folder resolution

- **WHEN** invocation A waits on folder resolution, invocation B inspects the same URL and releases its lease, and A then fails or returns a non-folder
- **THEN** A exits without changing B's idle state, cursor, audit history, or global pause flag

#### Scenario: Outstanding replacement at the polling cutoff

- **WHEN** late metadata makes a quote stale or clears paid coverage, its cooldown expires at or after seven days from the completed cursor, and another entry is still pending
- **THEN** cron performs database-only reissue from the known billable subset without another Drive call; unresolved flags and earlier frozen amounts remain unchanged

#### Scenario: Missing first quote after the polling cutoff

- **WHEN** a completed billable source has no quote and pending metadata after the seven-day window
- **THEN** it remains claimable for database-only subset pricing, rather than being permanently stranded

#### Scenario: Concurrent cron and admin Continue

- **WHEN** a Cron tick and an admin "Continue" attempt to advance the same source simultaneously
- **THEN** exactly one invocation wins the lease and advances the run; the other exits without side effects

#### Scenario: Expired lease reclaimed

- **WHEN** a run dies without releasing its lease and the lease expires
- **THEN** the next claimer reclaims the source and continues from the last checkpoint

#### Scenario: Held source is claimable by cron

- **WHEN** a source is `idle` and still has pending metadata entries within the poll window
- **THEN** a Cron tick may select it and run a metadata-poll invocation, whether or not the hold bound has elapsed

#### Scenario: A priced source is still polled for late metadata

- **WHEN** a source was issued a quotation at hold expiry and still has pending metadata entries within the poll window
- **THEN** the source remains claimable for polling, and an entry that resolves billable stales the quotation in force; while any entry is still pending the re-price rides a polling invocation, which does call Drive, and it moves to the zero-Drive re-issue path once pending drains

#### Scenario: Polling stops when the window ends or pending drains

- **WHEN** a source's pending entries have all resolved, or its completed-pass cursor is older than the poll window
- **THEN** the source is not claimable as a held source, and no further metadata-poll invocation is scheduled for it

#### Scenario: Polling does not restart the hold clock

- **WHEN** a metadata-poll invocation runs against a held source
- **THEN** `last_completed_inspection_at` is unchanged, no folder is listed, and the hold bound is unaffected

#### Scenario: Expired hold is still reachable

- **WHEN** a source has been holding past its 24-hour hold bound with entries still unresolved
- **THEN** it remains claimable for polling, and the next such invocation issues the quotation from the billable subset rather than leaving the source permanently unpriced

#### Scenario: Suppressed re-issue is self-clearing

- **WHEN** a source's latest non-void quote is stale, was issued more than 24 hours ago, and no metadata entry is still pending
- **THEN** the source is claimable for re-issue, that invocation calls Drive zero times, and it leaves the source with an `issued` quote

#### Scenario: A no-op advance still yields its place

- **WHEN** a claimed poll or re-issue invocation ends having changed no billing state
- **THEN** the source's `updated_at` was advanced by its own claim statement, so the next tick selects a different candidate in that tier

#### Scenario: Rejected candidate cannot starve the queue

- **WHEN** the selected candidate is rejected and writes nothing
- **THEN** its `updated_at` is advanced so the next tick selects a different claimable source

#### Scenario: Released checkpoint is resumable

- **WHEN** an invocation exhausts its page or subrequest budget and releases its lease while the pass remains running
- **THEN** cron selects it in the unfinished-work tier and resumes its checkpoint without starting a new pass

#### Scenario: Completed billable source awaits its first quote

- **WHEN** an idle completed source has billable entries, no pending entries, billing_ok unset, and no non-void quotation
- **THEN** cron schedules database-only pricing rather than waiting for an admin to inspect again
