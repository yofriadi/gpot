# Purpose

Drive inspection, media metering, pricing calculation, quotes, and payment gating for backup sources.

## Requirements

### Requirement: Drive metadata inspection

The system SHALL inspect a `source` link whose URL is a shared Drive folder by listing file metadata only (Drive API v3 `files.list`, no content download). Inspection SHALL capture per file: id, name, mimeType, size, modifiedTime, image dimensions, video duration and dimensions. The system MUST NOT download, store, or proxy any customer file content. The admin inspection action SHALL be available only for source links whose URL parses as a Drive folder (hidden or disabled otherwise in the admin UI). The system SHALL normalize accepted Drive folder URL forms: `/drive/folders/<id>`, `/drive/u/N/folders/<id>`, `/drive/folders/<id>?resourcekey=<k>` (other query params stripped), and `drive.google.com/open?id=<id>` when the id resolves to a folder.

#### Scenario: Inspect a shared folder

- **WHEN** the admin triggers inspection on a source link with a Drive folder URL
- **THEN** the system paginates the folder's files, records metadata per file, and downloads no content

#### Scenario: Non-Drive source link

- **WHEN** inspection is triggered on a source link whose URL is not a recognized Drive folder form
- **THEN** the system rejects the operation with a clear error and meters nothing

### Requirement: Folder tree recursion

Inspection SHALL recurse into subfolders of the shared folder (breadth-first), metering media files in the entire tree. The pending-folder queue SHALL be persisted as part of the inspection checkpoint so an interrupted run resumes the same tree walk.

#### Scenario: Nested folders metered

- **WHEN** the shared folder contains subfolders with photos and videos
- **THEN** every media file in the tree is metered, not only direct children

#### Scenario: Resume preserves the queue

- **WHEN** an inspection run is interrupted mid-tree
- **THEN** the resumed run continues from the checkpointed folder queue and page token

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

### Requirement: Resumable chunked inspection

Inspection SHALL run as a checkpointed state machine within Workers free-tier limits: each tree-walking invocation performs at most 5 Drive listing pages (pageSize 100) and keeps total subrequests (Drive + D1 + KV, including token mint, folder resolution, pause and session checks, checkpoint reads/writes, ledger batches, audit writes, the pre-batch reads and writes of any quotation issue, and the auto-issue statement budget) within 50, checkpoints progress (state, next page token, folder queue), and exits. The completion reserve (`RESERVE_FINISH`) SHALL be sized to cover the quotation-issue reads and writes added to the pass-completion batch, with its derivation recorded beside the constant. A metadata-poll invocation performs no listing pages and SHALL re-poll up to `PENDING_POLLS_PER_INVOCATION_POLL_ONLY` (35) `pending_metadata` entries within the same total subrequest budget, reserving enough for its batched writes, staleness update, and audit rows. A quotation re-issue invocation performs no Drive calls and no listing pages. A pass is COMPLETE only when the tree walk finishes. On completion the run SHALL set the completed-pass cursor to the pass's START time (recorded when the pass was claimed), NOT the completion time, and SHALL release the lease. Failures (quota, 5xx) SHALL checkpoint and mark the run retryable without advancing the completed-pass cursor. Inspection runs (start, complete, fail) MUST be audit-logged.

A deterministic pricing failure SHALL record an actionable failed reason and release the lease, without advancing the cursor or committing a partial quotation. A finished tree SHALL retain its completed-tree checkpoint for explicit Retry after correction. Metadata-only failures SHALL retain the original completed cursor and remain metadata-only on Retry. Failed sources SHALL not repeatedly consume cron's unfinished-work tier.

#### Scenario: Chunked execution

- **WHEN** a folder tree requires more Drive calls than one invocation allows
- **THEN** the run checkpoints and exits, and a subsequent invocation (admin Continue or Cron) resumes from the checkpoint

#### Scenario: File modified mid-pass is picked up next pass

- **WHEN** a file is created or modified after its folder was listed but before the pass completes
- **THEN** the completed-pass cursor equals the pass start time, so the next incremental pass lists that file

#### Scenario: Partial failure does not advance cursor

- **WHEN** a run fails partway (quota or 5xx)
- **THEN** the current invocation's token, discovered folder queue, and completed-folder count are checkpointed for Retry, including pages committed earlier in that invocation, and the completed-pass cursor is unchanged

#### Scenario: Poll-only invocation stays within subrequest budget

- **WHEN** a metadata-poll invocation reaches its subrequest reserve
- **THEN** it stops re-polling, commits the re-polled rows it has already resolved, and exits without completing or failing a pass

#### Scenario: Pricing cannot be represented safely

- **WHEN** completion or metadata-only pricing throws a deterministic numeric error
- **THEN** the source records the error, releases its lease, preserves the original cursor and current checkpoint, and leaves automatic selection until an explicit Retry after correction

#### Scenario: Re-issue invocation makes no Drive calls

- **WHEN** a stale-suppressed source with no pending entries is advanced for re-issue after its cooldown window
- **THEN** the invocation reads and writes only D1, and its subrequest count is independent of the size of the folder

#### Scenario: Issue write shares the completion budget

- **WHEN** a pass completes and its quotation is issued in the completion batch
- **THEN** the issue's reads and writes are inside the same 50-subrequest budget and the same transaction as the stale and gate-clear updates

#### Scenario: Run events audited

- **WHEN** an inspection run starts, completes, or fails
- **THEN** an audit entry with actor, source, and outcome is written

### Requirement: Sharing and authentication failure modes

When the Drive API rejects listing because the folder is not shared with the admin account, the system SHALL mark the source `failed` with a message naming the admin email the customer must share with. When the admin OAuth token is invalid or expired, the system SHALL set a global pause flag (KV key `inspection:paused`), pausing all inspection runs with an admin-visible alert; the admin clears the flag after rotating the refresh token. There SHALL be no per-source paused state — the global flag is the only pause mechanism.

#### Scenario: Folder not shared

- **WHEN** inspection is attempted on a folder not shared with the admin account
- **THEN** the source is marked `failed` with a message naming the admin email, and nothing is metered

#### Scenario: Token failure pauses all runs

- **WHEN** the admin OAuth token is rejected mid-run
- **THEN** the global pause flag is set, all inspection runs pause, and the admin sees an alert until the token is rotated and the flag cleared

### Requirement: Metering ledger with billable-attribute change detection

The system SHALL store one ledger entry per inspected file per source (unique per source and drive_file_id) with: file name, mime, bytes, width, height (nullable integers — the pricing source of truth; megapixels derived, never stored), duration_ms (nullable), drive_modified_time, and flags (`pending_metadata`, `needs_review`, `excluded`), metered_at. File classification SHALL follow a single rule, mimeType prefix first: `image/*` with complete imageMediaMetadata (width and height) → billable photo; `video/*` with complete videoMediaMetadata (durationMillis, width, and height) → billable video; `image/*` or `video/*` with missing or incomplete metadata → `pending_metadata`; `application/vnd.google-apps.folder` → subfolder, enqueued and never ledgered; OS junk files (`.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*`) and all non-media files (`application/vnd.google-apps.*`, shortcuts, documents, archives, unknown/non-media mimes) → ignored, never ledgered; `image/*` or `video/*` files missing required metering fields (name, modifiedTime, size) → `needs_review`. A listed file is CHANGED iff its drive_modified_time differs from the stored value. Entries are insert-only EXCEPT named update exceptions: (1) `pending_metadata` rows updated in place until complete — re-polled both during a tree-walking pass and, for a source still inside its metadata-poll window, by a metadata-poll invocation that lists no folders; (2) `needs_review` rows updated in place after enumerated admin resolution; (3) changed files updated in place with an audit-logged ledger-change entry.

The `metered_at` refresh rule: refreshed ONLY when a billable attribute changes (bytes, width, height, duration_ms, mime) or the entry becomes billable. Unchanged content MUST NOT be rewritten; flag-only or non-billable updates MUST NOT refresh `metered_at`. Poll writes SHALL compare row revisions read before files.get. Listing SHALL capture the source's billable-content revision BEFORE files.list and verify it in the same transaction that reads the returned page's dedupe row revisions. A concurrent backfill during Drive SHALL discard that response. Subsequent row compare-and-set guards SHALL protect changes after the snapshot. Inspection writes SHALL also carry the lease owner, so stale responses cannot overwrite Review or a replacement invocation. A conflicted listing page SHALL retain its original token, folder queue, and progress for retry without advancing the completed cursor. Billable revisions and invalidation SHALL commit atomically.

#### Scenario: Listing response races admin backfill

- **WHEN** an admin backfills a needs-review entry during files.list or after the post-list snapshot but before its guarded update
- **THEN** the obsolete response cannot erase the supplied attributes; the invocation retains the page checkpoint and cron/Continue re-fetches that page before advancing

Metadata polling SHALL select pending rows by `(metadata_polled_at ASC, id ASC)`, including never-polled rows first. Every attempted row, including unresolved or failed fetches, SHALL record its attempt time without changing its content revision or `metered_at`. Pending→needs_review keeps `metered_at`; pending→billable refreshes it. Auth rejection during polling SHALL propagate to the global pause flag after already-resolved rows and their invalidations are committed. Quota reasons in Drive 403 responses SHALL be treated as transient, not as missing sharing permissions. `files.get` SHALL request file fields directly, not the `files(...)` listing wrapper.

An OAuth-failed metadata-only poll SHALL return the source to idle under the global pause, not create a failed tree pass. Pause-clear SHALL resume metadata-only processing against the original cursor. Retry of a failed metadata-only invocation identified by its latest persisted inspection.fail audit SHALL likewise never rewalk the tree or restart its hold. Beyond the polling cutoff, such Retry performs database-only pricing. A completed cursor and empty checkpoint alone SHALL NOT identify metadata-only failure.

#### Scenario: OAuth recovery preserves the hold clock

- **WHEN** a metadata-only poll fails authentication at hour 23 and OAuth is repaired and unpaused at hour 25
- **THEN** the next advance prices the known subset against the original hold bound without listing folders or changing the completed cursor

`needs_review` resolutions SHALL be limited to: (a) exclude — mark non-billable; (b) backfill — supply missing dimensions/duration, available only for entries whose mime is `image/*` or `video/*`, making the entry billable. Non-media `needs_review` entries may only be excluded. Resolution is available ONLY for entries currently flagged `needs_review`; a `pending_metadata` entry cannot be excluded or backfilled, so removing a permanently-unresolvable pending entry from the billable path is a recovery-endpoint override, not a review action. Deleted-from-Drive files remain in the ledger.

Flag transitions SHALL keep pending, review, and excluded states mutually exclusive. Review→pending SHALL clear needs_review, exclusion SHALL clear both review and pending, and excluded entries SHALL not be polled or block recovery as pending.

#### Scenario: Review classification becomes pending

- **WHEN** a changed needs-review file is classified as pending metadata
- **THEN** it has pending_metadata=1 and needs_review=0, without refreshing metered_at

#### Scenario: Excluding a previously conflicting review row

- **WHEN** an admin excludes a needs-review row that also carried a pending flag
- **THEN** both pending and review flags are cleared; the excluded row is not polled and does not block recovery quoting

#### Scenario: Idempotent re-inspection

- **WHEN** a source is inspected twice with no folder changes
- **THEN** no ledger entries are inserted, updated, or rewritten

#### Scenario: No-change re-inspection after payment

- **WHEN** a completed inspection after payment finds no changes
- **THEN** no entry's metered_at is refreshed and `billing_ok` stays set

#### Scenario: Changed file updated in place

- **WHEN** a file is replaced in Drive (same id, new drive_modified_time and metadata)
- **THEN** its ledger entry is updated in place and a ledger-change audit entry is written

#### Scenario: Video with lagging dimensions is pending

- **WHEN** a `video/*` file's videoMediaMetadata lacks width/height or durationMillis at listing time
- **THEN** its entry is flagged `pending_metadata` (not needs_review), holds the quotation for its source until resolved or the hold bound is exceeded, and is updated in place once Drive populates the metadata

#### Scenario: Pending rows are re-polled without a tree walk

- **WHEN** a metadata-poll invocation runs on a source inside its poll window
- **THEN** only `pending_metadata` rows are fetched and updated in place, no folder is listed, and rows that became complete turn billable and refresh metered_at

#### Scenario: A pending entry cannot be resolved by review

- **WHEN** the admin attempts a needs_review resolution on an entry flagged `pending_metadata`
- **THEN** the operation is rejected, because only `needs_review` entries are resolvable

#### Scenario: A poll-resolved entry stales the issued quote

- **WHEN** a metadata poll turns a `pending_metadata` row billable while an issued quote exists that was priced without it
- **THEN** that quote is marked stale in the same transaction and the source becomes subject to the re-issue cooldown

#### Scenario: Shortcuts, native docs, and non-media files ignored

- **WHEN** a listed file is a shortcut, a Google-native document, an OS junk file, or any non-media mime
- **THEN** it is ignored and never ledgered or flagged `needs_review`

#### Scenario: Review resolution backfill on media only

- **WHEN** the admin backfills dimensions/duration on a needs_review entry whose mime is `image/*` or `video/*`
- **THEN** the entry becomes billable, its metered_at is refreshed, the change is audit-logged, and the source's active quote is marked stale

#### Scenario: Non-media review can only exclude

- **WHEN** the admin attempts to backfill dimensions on a needs_review entry whose mime is not `image/*` or `video/*`
- **THEN** the operation is rejected; the entry can only be excluded

#### Scenario: Review resolution exclude

- **WHEN** the admin excludes a needs_review entry
- **THEN** the entry is marked excluded, never billed, and its metered_at is not refreshed

### Requirement: Pricing calculation

Quote arithmetic SHALL be a pure calculation from stored width, height, duration_ms, bytes, and rate-card prices. Inputs and persisted outputs SHALL be checked safe integers; intermediate products SHALL use exact integer arithmetic, not floating-point multiplication that can lose precision above 2^53. Total IDR is the exact sum of fixed fee, items, and bytes, with no rounding at the total level.

- Photos: 
  - Clean-room 4-tier model (when photo_bucket_4_idr is defined): buckets (0,4] MP (social/web), (4,14] MP (phone camera), (14,36] MP (pro/mirrorless camera), and (36,∞) MP (extreme specialized).
  - Legacy 3-tier model (when photo_bucket_4_idr is null): buckets (0,12], (12,50], (50,∞) MP.
  Compare integer pixel products to the boundaries, then charge the bucket unit price.
- Videos: minutes=max(1,ceil(duration_ms/60000)); multiplier by the shorter dimension is ×1 at ≤720, ×1.5 at 721–2159, ×2 at ≥2160. Round EACH video's duration charge up, then cap at ceil(video_ceiling_per_gb_idr×bytes/10^9). A zero ceiling disables the cap; legacy null bytes use duration only and contribute zero bytes.
- Clean-room 4-tier cards: fixed fees and progressive storage brackets are eliminated (total IDR is the exact sum of photo and video items).
- Legacy 3-tier cards: total billable bytes are allocated to four progressive ranges (max(lower,bytes_free_gb),upper], with bounds bytes_bracket_1..3_gb, plus fixed_job_fee_idr.

Only fully-priceable rows participate. Pending rows are excluded and hold automatic issuing only until the hold bound, or until a recovery override; needs_review/excluded rows never participate. Frozen v2 detail stores per-tier sums of individual duration and charged video amounts, not aggregate-minute repricing. Invalid or overflowing persisted values SHALL be rejected rather than rounded silently.

Review backfill SHALL validate the proposed billable subset and its frozen quantities/charges before making the row billable. A numeric overflow, including an uncapped video-duration total that cannot be frozen despite a small capped payable amount, SHALL reject without mutating the row, quote coverage, or resolution audit. The successful write SHALL fence the validated source revision, pending count, card version, and row revision.

#### Scenario: Backfill would overflow frozen detail

- **WHEN** otherwise safe integer backfill inputs would make the quote's frozen detail or aggregate totals unrepresentable
- **THEN** the request rejects with an actionable validation error while the entry remains needs_review and the existing quotation remains unchanged

#### Scenario: MP and portrait-video boundaries remain exact (legacy 3-tier card)

- **WHEN** a photo is 4000×3000 under a legacy 3-tier card or a video is 1080×2400 and 95000ms
- **THEN** the photo is bucket 1 and the video is two minutes at ×1.5

#### Scenario: Individually rounded video charges remain explainable

- **WHEN** two one-minute ×1.5 videos cost Rp 1/min with no binding ceiling
- **THEN** each costs Rp 2, the frozen tier charge is Rp 4, not ceil(2×1.5)=Rp 3

#### Scenario: Progressive bytes retain free-band and zero-rate semantics

- **WHEN** total bytes are 42 GB, free band is 15 GB, and rates are Rp 12000/8000 for brackets ending at 30/100 GB
- **THEN** bytes cost 15×12000 + 12×8000 = Rp 276000; a zero bracket rate contributes zero

#### Scenario: Safe final amount with a large intermediate product

- **WHEN** rate×bytes exceeds 2^53 but its rounded quotient is a safe integer
- **THEN** the exact quotient is charged; unsafe inputs or persisted totals are rejected

#### Scenario: MP bucket boundary (legacy 3-tier card)

- **WHEN** a photo is exactly 12.0 MP (e.g. 4000×3000) under a legacy 3-tier card
- **THEN** it is priced in the (0,12] bucket

#### Scenario: MP bucket boundary (clean-room 4-tier card)

- **WHEN** a photo is 4.0 MP (e.g. 2000×2000) under a 4-tier card
- **THEN** it is priced in the (0,4] bucket (social/web)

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

#### Scenario: No free band — every GB charges from the first byte

- **WHEN** total billable bytes are 8 GB and bytes_free_gb=0, bytes_rate_1_idr=6000
- **THEN** the bytes charge is 8×6000 = 48,000 IDR — every GB charges from the first byte

#### Scenario: Fixed fee once per quote (legacy 3-tier card)

- **WHEN** any quote under a legacy 3-tier card is computed
- **THEN** fixed_job_fee_idr is added exactly once, independent of item counts and bytes (clean-room 4-tier cards eliminate the fee completely; legacy v3/v4 cards set it to 0)

#### Scenario: Integer totals

- **WHEN** any quote is computed
- **THEN** every item amount, component amount, and the total are integer IDR values with no fractional rounding at the total level

### Requirement: Admin-editable rate card

The system SHALL provide an admin-editable, versioned rate card in IDR (integer values). For the clean-room 4-tier model, it defines: four photo prices (≤4MP, 4–14MP, 14–36MP, >36MP), video price per minute (multipliers ×1/×1.5/×2 fixed by spec), and the per-video byte ceiling rate (per GB, 0 = uncapped). For legacy cards, it additionally defines fixed job fees, free bytes bands, and progressive storage bracket rates. Quotes MUST record the rate-card version used. Editing the rate card creates a new version (previous versions retained read-only; no version's values are ever updated in place). All price knobs SHALL be adjustable by the admin without code changes. Rate-card edits and version creation MUST be audit-logged. The hold, poll, and re-issue windows are periods, not prices, and SHALL NOT be rate-card columns.

Because quotations are issued against whatever card is current at issue time, **every view of an existing quote SHALL render the rate card at that quote's pinned version** — unit prices, bracket bounds, and reference inputs alike — and MUST NOT substitute the latest version. The latest version is rendered only where no quote exists for the source yet (a forward-looking "what this would cost" view). A quote view whose displayed unit prices cannot reproduce its own frozen amounts is a defect.

Every quote view SHALL additionally display a **Google One tier reference**: the cheapest real Google One plan (Indonesia monthly prices, decimal GB/TB as Google One markets them) whose capacity covers the quote's total billable bytes — 15 GB free = Rp 0/mo, 30 GB = Rp 14.500/mo, 100 GB = Rp 32.000/mo, 400 GB = Rp 75.000/mo, 2 TB = Rp 158.000/mo, 5 TB = Rp 309.000/mo; above 2 TB the referenced monthly cost is the cheaper of ceil(bytes / 2 TB) × Rp 158.000 and ceil(bytes / 5 TB) × Rp 309.000. The reference and break-even inputs SHALL resolve deterministically: the active quote (issued) if present, else the latest non-void quote, else — for a source with no quote at all — the live ledger summary bytes; a quote-derived reference uses that quote's frozen billable bytes and amount, and a live-ledger reference (no quote exists) MUST NOT show a break-even because no service amount exists. The reference SHALL be labeled as an estimate of Google's monthly cost vs the service's one-time price, MUST NOT be part of the charged amount, and — when the referenced monthly cost is greater than 0 and a quote amount exists — SHALL be accompanied by a **break-even months** line computed as ceil(service amount ÷ referenced monthly cost).

#### Scenario: Edit rate card (clean-room 4-tier model)

- **WHEN** the admin edits rate-card values in the dashboard (the four photo tiers, video per-minute, and video byte ceiling)
- **THEN** a new version is created; legacy fee and storage bracket configuration are retired on clean-room cards, while existing quotes keep their pinned version and amounts

#### Scenario: All active price knobs adjustable without code change

- **WHEN** the admin needs to adjust any active price (e.g. adjust photo tier 1–4 rates, raise the video per-minute rate, or adjust the video byte ceiling)
- **THEN** they create a new rate-card version from the dashboard; no deployment or code change is required

#### Scenario: Windows are not price knobs

- **WHEN** the admin opens the rate-card editor
- **THEN** the hold, poll, and re-issue windows are not presented as editable fields

#### Scenario: Panel shows the quote's pinned card, not the latest

- **WHEN** the admin opens the billing panel of a source whose quote is pinned to rate-card version 3 while version 4 is current
- **THEN** the panel displays version 3's unit prices and bracket bounds alongside that quote's frozen amounts, and the two reconcile

#### Scenario: Source without a quote shows the current card

- **WHEN** the admin opens the billing panel of a source that has never had a quote issued
- **THEN** the panel displays the latest rate card as the forward-looking price basis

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

The system SHALL issue a quotation for a source **automatically when an inspection pass completes**, in the same transaction as that pass's other billing side effects (stale-on-growth, gate-clear-on-coverage-violation). No admin action is required to produce a payable amount, and the automatic path SHALL NOT accept precondition overrides. At most one ACTIVE quote (a `draft` or `issued` row; the partial unique index covers both statuses) SHALL exist per source; `stale` is NOT active. `draft` SHALL NOT be created by the automatic path and is not a reachable state in the admin UI; the admin recovery step (`create` → `issue`) MAY still write a transient `draft` row, which is terminal either by issue or by void. Every pre-existing `draft` row SHALL be voided by this change's migration so it cannot hold the single-active index against the automatic issuer. The LATEST ISSUED QUOTE of a source is the quote with the greatest `issued_at` among non-void statuses. Issuing a new quote voids any prior **draft, issued, or stale** quote; `paid` quotes are never voided; payment is accepted only against the active quote.

`needs_review` and `excluded` entries SHALL be excluded from totals with a visible warning on the quote (they never block issuing). Issued quotes MUST freeze item totals, amount, component breakdown (fixed fee, items, bytes), per-bucket quantities, and the source's billable-content revision. Automatic issue SHALL use the rate card current at commit time; recovery issue SHALL retain its draft's pinned card. Frozen v2 item detail SHALL include the pinned prices and per-tier sums of individually rounded video duration charges and capped charges, so photo quantities × prices plus video charged amounts reproduce `items_idr`. Pre-change detail remains NULL and SHALL NOT be reconstructed from today's ledger. A stale quotation SHALL NOT be replaced automatically inside the cooldown. Quote issue, void, and stale transitions, including migration-driven draft voids, MUST be audit-logged.

**Staleness applies to billable content, not to passes.** Every ledger write that changes billable attributes or membership SHALL invalidate the source's active quote and paid coverage in the SAME transaction as the ledger write, including page reconciliation, metadata polling, and review backfill. A monotonically increasing billable-content revision SHALL distinguish same-second changes and removals from the billable subset; `metered_at` alone is insufficient. Quotes with a NULL revision retain a migration baseline of zero plus the legacy timestamp coverage check, without changing historical amounts. Active `draft`/`issued` quotes become `stale`; paid quotes remain paid while their source's gate clears and `billing_unsettled` is set. Deleted-from-Drive files remain in the ledger and cause no change. Excluding a non-billable needs-review row does not stale a price.

**Automatic issuing predicates** (evaluated in this order; every no-op is a clean exit that writes nothing and raises no error):

1. **No billable ledger entries** → not issued. An empty folder is not a bill.
2. **An active `issued` quote is already in force** → not issued. A quotation is not replaced while it is payable, so an inspection that finds no changes MUST NOT withdraw or reprice it. This check SHALL NOT be expressed as a comparison between the quote's `issued_at` and the completed-pass cursor: the cursor is the completing pass's **start** and is advanced in the same batch, so such a comparison either fires vacuously or never fires depending on statement order. Correctness comes from ordering instead — the stale transition of the invariant above is evaluated **before** this predicate in the same transaction, so a quote still `issued` and active *means* the ledger did not move. A source whose content did change has already left `issued`, and the re-issue path remains reachable.
3. **`billing_ok` is set** → not issued (paid and unchanged is the steady state). A coverage violation discovered by the same pass clears `billing_ok` before this predicate is evaluated, so growth on a paid source still produces the next bill.
4. **`pending_metadata > 0`** and `now` is earlier than `last_completed_inspection_at + QUOTATION_HOLD_HOURS` (24) → the source **holds**: that pass is not issued yet. The bound is anchored on the completed-pass cursor — the completing pass's **start**, since the cursor advances in the same batch before this predicate is evaluated — and is evaluated when the source is next advanced, never scheduled. There is deliberately no "has a quote for this cursor" clause: it would reintroduce the cursor-versus-`issued_at` comparison just rejected in predicate 2, and a source already billed at expiry is stopped by predicates 2 and 5, not here. Each completed pass gets its own hold window, because that pass's content has not been priced yet; a metadata-poll invocation never re-arms the clock, since polling completes no pass.
5. **Cooldown**: the latest non-void quote has `issued_at` greater than `now − QUOTE_REISSUE_COOLDOWN_HOURS` (24) → no new quote is issued. Coalescing suppresses only the new issue — it SHALL NOT suppress the stale transition — so a stale-but-suppressed quote is never payable at a stale amount. Once the window elapses the source becomes claimable for re-issue and the price is re-issued without human action and without any Drive call, including when the superseded quote was `paid` and the source carries `billing_unsettled`.

When a hold bound is exceeded with entries still unresolved, the source SHALL be issued from the billable subset, the unresolved-entry count surfaced as a visible warning and the expiry reason recorded in the audit entry. Entries that become billable afterwards stale that quote (or, on a paid source, clear the gate) and are billed by the re-issue path, never retroactively added to the frozen quote.

Recovery issuing (`POST /sources/:id/quotes` + issue) remains available to an admin for the cases the automatic path cannot express — a folder whose metadata never arrives, an empty or Drive-degraded folder that needs an override — and retains the original precondition semantics: it rejects a source with no completed pass, no billable entries, or pending metadata unless an audit-logged override is granted, and rejects a source whose `billing_ok` is set.

Pricing SHALL read its card, ledger quantities, pending count, and billable revision in one snapshot transaction. The issue/void transaction SHALL verify that snapshot's revision and pending count, current automatic card version, source eligibility, and invocation lease before committing. A mismatch SHALL not partially void quotes, advance a completion cursor, release the completion lease, or emit transition audits. Automatic pricing SHALL retry at most three times; exhausted completion attempts retain a resumable tree checkpoint. The five eligibility predicates remain in-batch SQL, after invalidation and cursor advancement. Cancelled and never-inspected sources SHALL not auto-issue.

Automatic no-op, hold, and cooldown outcomes SHALL NOT require calculation of an unused current-card amount. A planner MAY skip calculation using projected SQL eligibility that includes pending invalidation and the completing pass's incoming cursor, provided EVERY completion write rechecks that non-eligibility and the snapshot fence inside the transaction. Concurrent eligibility changes SHALL cause a fresh bounded attempt, not a silent skipped issue.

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

#### Scenario: Current card cannot represent an unused price

- **WHEN** an unchanged issued or paid-and-current source is inspected after a later card would make its unused recalculation overflow
- **THEN** inspection completes without changing the frozen quote, clearing valid payment coverage, or reporting a pricing failure

Void-audit IDs SHALL be captured within the guarded replacement transaction and SHALL match the quotes actually voided, including a recovery draft created after the pricing snapshot. The replacement's issue/create audit SHALL reference that same exact set.

#### Scenario: Recovery replaces a draft during automatic pricing

- **WHEN** a pricing snapshot sees draft A and a concurrent recovery transaction replaces it with draft B before the automatic or recovery-create replacement commits
- **THEN** the replacement transaction voids B and records B, not A, in its void and issue/create audits

#### Scenario: Quotation issued at pass completion

- **WHEN** an inspection pass completes on a source with billable entries, no pending metadata, and no live quote issued within the cooldown window
- **THEN** an `issued` quote with its frozen counts, amount, component breakdown, and per-bucket item quantities exists when the completion batch commits, with no admin action

#### Scenario: Empty folder is a silent no-op

- **WHEN** a pass completes on a source whose ledger has zero billable entries
- **THEN** no quote is issued, no error is raised, and no billing state changes

#### Scenario: No-change inspection does not reprice a payable quote

- **WHEN** an inspection pass completes more than 24 hours after a source's `issued` quote and the ledger produced no billable change, and a second such pass completes later with the quote still older than the cooldown
- **THEN** the issued quote remains active and payable at its original amount and rate-card version across both passes, and no new quote is created

#### Scenario: Paid-and-current source is not re-billed

- **WHEN** a pass completes on a source whose `billing_ok` is set and whose ledger produced no coverage violation
- **THEN** no quote is issued and `billing_ok` remains set

#### Scenario: Pending metadata holds the issue

- **WHEN** a pass completes with pending metadata, billable entries, no active issued quote, and an unexpired hold window
- **THEN** no quote is issued for that pass and the source is presented as holding, with the hold bound being the completed-pass cursor plus 24 hours

#### Scenario: Hold expiry bills the known subset

- **WHEN** a held source is advanced after its hold bound has elapsed with entries still `pending_metadata`
- **THEN** a quote is issued for the billable subset, showing a warning naming the unresolved entry count, and the audit entry records the expiry reason

#### Scenario: Late metadata stales and re-bills without a human

- **WHEN** a held entry becomes billable after its source's quotation was issued at hold expiry
- **THEN** the quote in force is marked stale at that transition and is not payable, and a fresh quote covering the grown ledger is issued by a later automatic advance with no admin pressing Inspect — the earlier quote is never amended

#### Scenario: Review backfill stales the quote in force

- **WHEN** the admin backfills a `needs_review` entry into billable while an issued quote exists for that source
- **THEN** that quote becomes stale in the same transaction and is no longer payable

#### Scenario: Re-issue is coalesced to once per window

- **WHEN** a pass completes that would stale an issued quote whose `issued_at` is less than 24 hours ago
- **THEN** the quote goes stale and unpayable as usual, no replacement is issued inside the window, and the source presents as `awaiting updated quote`

#### Scenario: Suppressed re-issue completes without a human

- **WHEN** the cooldown window elapses on a source whose latest non-void quote is stale and whose pending metadata entries have all resolved
- **THEN** the source is advanced again and the quotation is re-issued, and that invocation performs zero Drive API calls

#### Scenario: A paid source's suppressed next price also self-clears

- **WHEN** a paid source's ledger grows within 24 hours of that quote's issue, clearing `billing_ok` and setting `billing_unsettled`, and no replacement was issued because of the cooldown
- **THEN** once the cooldown elapses the source is claimed for re-issue automatically and a new payable quotation exists, without an admin pressing Inspect

#### Scenario: Auto-issue voids an open recovery draft

- **WHEN** a pass completes and would issue a quotation while a transient `draft` from the recovery path exists for that source
- **THEN** the draft is voided in the same batch and the issued quote is inserted, and neither the unique index nor the enclosing pass-completion transaction fails

#### Scenario: Legacy draft quotes cannot block the issuer

- **WHEN** the migration is applied to a database containing `draft` quotes
- **THEN** those rows become `void`, the source's single-active index is free, and their historical amounts are unchanged

#### Scenario: Recovery issuing still enforces its preconditions

- **WHEN** an admin calls the recovery quote endpoint on a source with pending metadata and no override
- **THEN** the request is rejected with the precondition error, and succeeds with an audit-logged override grant

#### Scenario: Post-issue growth stales the quote

- **WHEN** a completed pass inserts a billable entry or refreshes metered_at while the active quote is issued but unpaid
- **THEN** the active quote is marked stale and is not payable

#### Scenario: Issue freezes the component breakdown

- **WHEN** a quotation is issued by any path
- **THEN** its counts, amount, stored component amounts (fixed fee, items, bytes), and per-bucket item quantities are computed from the current billable ledger at the rate-card version pinned at issue time and frozen; later ledger or rate-card changes never alter the issued quote's numbers

### Requirement: Payment recording and the billing gate

The system SHALL record admin-entered exact-amount payments with quote, note, recording admin, and timestamp. Acceptance SHALL be one conditional UPDATE requiring an issued quote, matching amount, and coverage of the current source revision (with legacy timestamp fallback for NULL revisions). Zero rows changed SHALL reject without a payment row, gate change, or orphan audit. Acceptance sets paid_at to recorded_at, records the payment, sets billing_ok, clears billing_unsettled and the cancellation marker, and audits the transition in one transaction.

Every transition INTO backing_up after source creation SHALL require billing_ok and no outstanding cancellation marker in the guarded source UPDATE, including backed_up→backing_up. Cancelled→backed_up→backing_up SHALL NOT bypass this gate. Reopening after cancellation clears prior coverage and requires a new exact-amount payment. Billable ledger changes clear paid coverage and set billing_unsettled atomically, even during an unfinished pass or Review; status is not reverted when work is already backing_up. Drive deletions retain ledger entries and do not clear coverage.

Paid quotes and payments SHALL NOT be edited or voided by recovery endpoints. There is no partial-payment, difference-only payment, refund, or transfer endpoint. A wrong-quote payment requires operator reconciliation outside this API, not a fabricated ledger change or a difference payment against a full quote.

#### Scenario: Payment with wrong amount rejected

- **WHEN** the admin records a payment whose amount differs from the active quote's amount
- **THEN** the payment is rejected and nothing changes

#### Scenario: Payment against stale quote rejected

- **WHEN** the admin records a payment against a stale quote
- **THEN** the payment is rejected and a fresh quote is required

#### Scenario: Gate blocks unpaid source

- **WHEN** the admin attempts to reopen an unpaid source into `backing_up` from `cancelled`
- **THEN** the system rejects the transition with a clear billing error

#### Scenario: Payment unlocks the gate

- **WHEN** the admin records an accepted payment for the source's active quote
- **THEN** the source becomes billing_ok and transitions into `backing_up` are allowed

#### Scenario: Coverage violation clears billing_ok

- **WHEN** a completed inspection after payment inserts a billable entry or refreshes metered_at on one past the coverage payment's paid_at
- **THEN** billing_ok is cleared, billing_unsettled is set, and transitions into `backing_up` are blocked until a new payment

#### Scenario: Reopen requires new quote

- **WHEN** a cancelled source with a paid quote is cancelled-then-reopened
- **THEN** billing_ok is cleared, billing_unsettled is set, and a new quote/payment is required before the reopen into `backing_up` is accepted

#### Scenario: Payment cannot race ledger growth

- **WHEN** the ledger changes after a payment request reads its issued quote but before acceptance
- **THEN** the conditional acceptance rejects and no payment or gate-set audit is committed

#### Scenario: Accepted exact payment opens the gate

- **WHEN** the current issued quote is paid at its exact amount
- **THEN** payment and audit are recorded atomically, billing_ok is set, billing_unsettled and cancelled_at are cleared

#### Scenario: Indirect reopening cannot bypass cancellation billing

- **WHEN** a cancelled previously-paid source is changed to backed_up and then to backing_up without a new payment
- **THEN** the last transition rejects and prior coverage is cleared

#### Scenario: Growth during backup flags, not reverts

- **WHEN** billable content changes while the paid source is already backing_up
- **THEN** billing_ok clears and billing_unsettled is set without changing backup status

#### Scenario: Drive deletion does not clear billing_ok

- **WHEN** a customer deletes files from Drive after payment
- **THEN** the metered ledger and paid coverage remain unchanged

### Requirement: Source URL edit policy

A source URL SHALL be editable only before ANY quote exists and when no live inspection lease exists. Authorization SHALL be rechecked on the URL reset inside the same transaction as ledger deletion and reset audits. The transaction SHALL guard the observed URL/status; a concurrent quote, claim, or disallowed combined status change SHALL leave the URL, ledger, checkpoint, and reset audit unchanged. A successful reset clears inspection lease, pass start, token, queue, progress, cursor, and failure reason. Once any quote exists, including draft/void/stale/paid, URL edits SHALL reject.

#### Scenario: URL edit resets an unquoted source

- **WHEN** an authorized URL edit commits before any quote and with no live lease
- **THEN** the ledger is deleted and inspection reset is audited in that same transaction

#### Scenario: Rejected reset retains the ledger

- **WHEN** an edit races a quote or lease, or combines a URL reset with an unpaid transition into backing_up
- **THEN** the reset fails without deleting the old ledger or recording a successful reset

#### Scenario: URL edit before any quote resets ledger

- **WHEN** the admin edits a source URL and no quote has ever been issued
- **THEN** inspection state resets and the ledger is emptied, with an audit entry

#### Scenario: URL edit after quoting rejected

- **WHEN** the admin attempts to edit a source URL after any quote exists
- **THEN** the edit is rejected and all billing state is unchanged

### Requirement: Billing panel presents quotation state without lifecycle controls

The admin billing panel SHALL present the source's quotation as read-only: amount, frozen component breakdown, frozen per-bucket item quantities, item counts, pinned rate-card version, the quote's issue time, and — while a quotation is held — a state naming the unresolved-entry count and the hold bound. The panel MUST NOT offer create, issue, or void actions, since issuing is automatic; it SHALL continue to offer payment recording and `needs_review` resolution, which are respectively the settlement step and a ledger data-quality action rather than pricing decisions. `draft` SHALL NOT be a displayed quote state. A `stale` quote suppressed inside the re-issue cooldown MUST be presented as awaiting an updated price and MUST NOT present its amount as payable, since stale quotes are unpayable; likewise a `paid` source carrying `billing_unsettled` inside its cooldown MUST present as awaiting an updated price rather than as payable.

The panel and source list SHALL distinguish cancelled, settled, holding, issued, awaiting_updated_quote, awaiting_quote, and nothing_to_bill from a source never inspected. Recovery drafts SHALL be hidden, including from history/reference selection. Historical quote details SHALL render that row's own pinned prices and issue time. Frozen bracket quantities SHALL be displayed as exact decimal GB down to one byte, and the free Google One reference SHALL remain visible without a break-even line. Never-quoted sources SHALL render the current rate-card basis independently of quote/history sections.

A new UI against an older worker SHALL tolerate absent pinnedRateCards, quotation, and itemBreakdown fields. It SHALL distinguish unavailable quotation status from never inspected, preserve issued amounts/history and payment access, and never substitute a different current card for missing pinned prices.

The API SHALL retain draft recovery action data in activeQuote/history for cached previous clients, while the new UI filters drafts from display. Derived quotation state and server/client price references SHALL use only published quotes; client normalization SHALL rebuild an older worker's draft-derived Google reference from published non-void frozen quotes or live-ledger bytes with no service amount. Distinct historical pinned cards SHALL be loaded in a bounded number of D1 calls independent of history length.

#### Scenario: Cached client can finish recovery

- **WHEN** a previous UI creates a recovery draft against the new worker and reloads the panel
- **THEN** activeQuote retains the draft ID/status so that client's Issue/Void controls work; the new UI still hides the draft

#### Scenario: Older worker chooses an unpublished price reference

- **WHEN** an older worker returns a draft-derived Google price and break-even alongside a hidden draft
- **THEN** the new UI rebuilds the reference from published quotes or live-ledger bytes and never displays the draft's price

#### Scenario: Large historical card set

- **WHEN** a source has sixty legacy quotations pinned to distinct card versions
- **THEN** its panel loads all matching historical prices without one D1 request per version or exceeding the free-tier request budget

#### Scenario: Older worker response remains usable

- **WHEN** the worker omits additive automatic-quotation fields from an issued quote's panel response
- **THEN** the panel renders without crashing, offers payment for that issued quote, and omits unavailable frozen detail/prices instead of using an unrelated current card

#### Scenario: Small frozen byte quantities remain explainable

- **WHEN** a frozen bracket contains 7,000,000 bytes at Rp 6,000 per decimal GB
- **THEN** the panel shows 0.007 GB, consistent with the frozen Rp 42 byte charge, rather than 0 GB

#### Scenario: No lifecycle buttons in the panel

- **WHEN** an admin opens the billing panel of any source
- **THEN** no Create quote, Issue, or Void control is rendered, and Record payment plus needs-review resolution are

#### Scenario: Held source explains itself

- **WHEN** an admin opens the billing panel of a source whose quotation is being held for pending metadata
- **THEN** the panel states that the price follows the metadata fill-in, names the unresolved entry count, and shows the hold bound

#### Scenario: Billable media without a quote is not an empty source

- **WHEN** an unpaid source has billable ledger entries, no pending metadata, and no active or superseded non-void quote
- **THEN** the billing panel and source list present awaiting_quote, explain that cron retries pricing for completed sources, and require completion only if a tree pass is still unfinished

#### Scenario: Stale suppressed quote is not shown as payable

- **WHEN** an admin opens the billing panel of a source whose only non-void quote is stale and awaiting its cooldown
- **THEN** the panel shows the stale amount as superseded and offers no payment action against it

#### Scenario: Unsettled paid source shows the price to follow

- **WHEN** an admin opens the billing panel of a paid source whose gate was cleared by growth inside the cooldown window
- **THEN** the panel presents the source as awaiting an updated price and offers no payment action until a new quotation exists

#### Scenario: Panel of a source with a live quote

- **WHEN** an admin opens the billing panel of a source with an issued quote
- **THEN** the amount, the component breakdown that sums to it, the per-bucket item quantities, item counts, and the pinned rate-card version are displayed with no action that can change them

### Requirement: Customer billing visibility

Customers SHALL be able to view, for their own sources only: item counts, the latest issued quote's amount, and a derived payment state — `not quoted yet` (no non-void quote issued), `unpaid` (an active issued quote exists), `awaiting updated quote` (latest non-void quote is stale, or is paid while `billing_unsettled` is set), or `paid` (latest non-void quote paid, no unsettled flag). This information SHALL be surfaced album-centrically — on the album card (footer stats and status) and the album detail page (total price, item breakdown, status-as-action button) per the `album-portal` capability — rather than as a standalone billing-entries feed; no separate billing section is presented in the customer UI. Counts and amounts are the latest issued quote's frozen values, so displayed counts always match the displayed price. For customer presentation, `unpaid` and `awaiting updated quote` both surface as "awaiting payment"; the underlying four-state model is unchanged. Customers MUST NOT have any billing mutation capability.

#### Scenario: Customer sees their quote on the album

- **WHEN** a customer views an album with an issued quote
- **THEN** the quote's frozen item counts and amount are displayed on the card and detail page, for their own albums only

#### Scenario: Stale quote shows awaiting state

- **WHEN** a customer views an album whose latest non-void quote is stale
- **THEN** the album surfaces as awaiting payment rather than settled

#### Scenario: Customer cannot mutate billing

- **WHEN** a customer calls any billing mutation endpoint
- **THEN** the system returns 403
