## ADDED Requirements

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

An invocation SHALL advance a source's inspection only after winning a lease claim: a single conditional UPDATE setting the running state with a fresh lease owner and expiry, succeeding only when no unexpired lease exists. All checkpoint writes SHALL carry the lease owner so a run that lost its lease writes nothing. Expired leases SHALL be reclaimable by a new claim. Runs SHALL be advanced by admin actions ("Inspect", "Continue", "Retry") via short HTTP calls and by a scheduled Cron trigger; one Cron tick SHALL advance at most one source (the oldest claimable first).

#### Scenario: Concurrent cron and admin Continue

- **WHEN** a Cron tick and an admin "Continue" attempt to advance the same source simultaneously
- **THEN** exactly one invocation wins the lease and advances the run; the other exits without side effects

#### Scenario: Expired lease reclaimed

- **WHEN** a run dies without releasing its lease and the lease expires
- **THEN** the next claimer reclaims the source and continues from the last checkpoint

### Requirement: Resumable chunked inspection

Inspection SHALL run as a checkpointed state machine within Workers free-tier limits: each invocation performs at most 5 Drive listing pages (pageSize 100) and keeps total subrequests (Drive + D1 + KV, including token mint, folder resolution, pause and session checks, checkpoint reads/writes, ledger batches, and audit writes) within 50, checkpoints progress (state, next page token, folder queue), and exits. A pass is COMPLETE only when the tree walk finishes. On completion the run SHALL set the completed-pass cursor to the pass's START time (recorded when the pass was claimed), NOT the completion time, and SHALL release the lease. Failures (quota, 5xx) SHALL checkpoint and mark the run retryable without advancing the completed-pass cursor. Inspection runs (start, complete, fail) MUST be audit-logged.

#### Scenario: Chunked execution

- **WHEN** a folder tree requires more Drive calls than one invocation allows
- **THEN** the run checkpoints and exits, and a subsequent invocation (admin Continue or Cron) resumes from the checkpoint

#### Scenario: File modified mid-pass is picked up next pass

- **WHEN** a file is created or modified after its folder was listed but before the pass completes
- **THEN** the completed-pass cursor equals the pass start time, so the next incremental pass lists that file

#### Scenario: Partial failure does not advance cursor

- **WHEN** a run fails partway (quota or 5xx)
- **THEN** progress is checkpointed for retry and the completed-pass cursor is unchanged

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

The system SHALL store one ledger entry per inspected file per source (unique per source and drive_file_id) with: file name, mime, bytes, width, height (nullable integers — the pricing source of truth; megapixels derived, never stored), duration_ms (nullable), drive_modified_time, and flags (`pending_metadata`, `needs_review`, `excluded`), metered_at. File classification SHALL follow a single rule, mimeType prefix first: `image/*` with complete imageMediaMetadata (width and height) → billable photo; `video/*` with complete videoMediaMetadata (durationMillis, width, and height) → billable video; `image/*` or `video/*` with missing or incomplete metadata → `pending_metadata`; `application/vnd.google-apps.folder` → subfolder, enqueued and never ledgered; `application/vnd.google-apps.*` (including shortcuts), unknown mimes, and files missing required non-media fields → `needs_review`. A listed file is CHANGED iff its drive_modified_time differs from the stored value. Entries are insert-only EXCEPT named update exceptions: (1) `pending_metadata` rows updated in place until complete; (2) `needs_review` rows updated in place after enumerated admin resolution; (3) changed files updated in place with an audit-logged ledger-change entry.

The `metered_at` refresh rule: refreshed ONLY when a billable attribute changes (bytes, width, height, duration_ms, mime) or when the entry becomes billable (flag cleared / review resolved as billable). Unchanged rows MUST NOT be rewritten; flag-only or non-billable updates MUST NOT refresh `metered_at`.

`needs_review` resolutions SHALL be limited to: (a) exclude — mark non-billable; (b) backfill — supply missing dimensions/duration, available only for entries whose mime is `image/*` or `video/*`, making the entry billable. Non-media `needs_review` entries may only be excluded. Deleted-from-Drive files remain in the ledger.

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
- **THEN** its entry is flagged `pending_metadata` (not needs_review), blocks quoting, and is updated in place once Drive populates the metadata

#### Scenario: Shortcuts and native docs flagged

- **WHEN** a listed file is a shortcut or a Google-native document or an unknown mime
- **THEN** its entry is flagged `needs_review`

#### Scenario: Review resolution backfill on media only

- **WHEN** the admin backfills dimensions/duration on a needs_review entry whose mime is `image/*` or `video/*`
- **THEN** the entry becomes billable, its metered_at is refreshed, and the change is audit-logged

#### Scenario: Non-media review can only exclude

- **WHEN** the admin attempts to backfill dimensions on a needs_review entry whose mime is not `image/*` or `video/*`
- **THEN** the operation is rejected; the entry can only be excluded

#### Scenario: Review resolution exclude

- **WHEN** the admin excludes a needs_review entry
- **THEN** the entry is marked excluded, never billed, and its metered_at is not refreshed

### Requirement: Pricing calculation

Quote arithmetic SHALL be exactly defined and computable from stored ledger columns (width, height, duration_ms) as a pure function that never writes: photo megapixels = width × height / 1,000,000 with buckets (0,12] / (12,50] / (50,∞); photo amount = unit_price_photo[bucket]; video billable minutes = max(1, ceil(duration_ms / 60,000)); video resolution tier by max(width, height): ≤720 ×1, 721–2159 ×1.5, ≥2160 ×2; video amount = ceil(minutes × unit_price_video_per_minute × multiplier); quote total = exact integer sum of item amounts. Only fully-priceable rows participate; `pending_metadata` rows are never priced (they block quoting) and `needs_review`/`excluded` rows are never priced.

#### Scenario: MP bucket boundary

- **WHEN** a photo is exactly 12.0 MP (e.g. 4000×3000)
- **THEN** it is priced in the (0,12] bucket

#### Scenario: Vertical video tier

- **WHEN** a video is 1080×2400 and 95,000 ms long
- **THEN** it bills as 2 minutes at the 721–2159 tier: ceil(2 × unit × 1.5)

#### Scenario: Odd unit price at ×1.5

- **WHEN** a video's per-minute unit price is 1001, tier ×1.5, 2 minutes
- **THEN** its amount is ceil(2 × 1001 × 1.5) = 3003

#### Scenario: Integer totals

- **WHEN** any quote is computed
- **THEN** every item amount and the total are integer IDR values with no fractional rounding at the total level

### Requirement: Admin-editable rate card

The system SHALL provide an admin-editable, versioned rate card in IDR (integer unit prices) defining photo price per megapixel bucket and video price per minute with resolution multipliers. Quotes MUST record the rate-card version used. Editing the rate card creates a new version (previous versions retained read-only). Every quote view SHALL additionally display a reference "Google cost ≈ Rp 90.000 / TB / month (vs one-time service price)" estimate computed from ledger bytes alongside the service price. Rate-card edits and version creation MUST be audit-logged.

#### Scenario: Edit rate card

- **WHEN** the admin edits rate-card values
- **THEN** a new version is created; existing quotes keep their pinned version and amounts

#### Scenario: Margin reference shown

- **WHEN** any quote is displayed
- **THEN** the service amount and the estimated Google storage cost reference are both shown with one-time vs monthly labeling

### Requirement: Quote generation and single active quote

The system SHALL compute a quote for a source from its ledger entries and the current rate card. At most one ACTIVE quote (status draft or issued; enforced by a partial unique index per source) SHALL exist; `stale` is NOT active. The LATEST ISSUED QUOTE of a source is the quote with the greatest `issued_at` among non-void statuses. Issuing a new quote voids any prior draft, issued, or stale quote; payment is accepted only against the active quote. Issuing a quote REQUIRES: a completed inspection pass and at least one billable ledger entry (audit-logged admin override possible), and zero `pending_metadata` entries (audit-logged admin override possible). Issuing a quote on a source whose `billing_ok` is set MUST be rejected. `needs_review` and `excluded` entries SHALL be excluded from totals with a visible warning on the quote (they never block quoting). Issued quotes MUST freeze item totals and amount. A completed pass that inserts a billable entry or refreshes metered_at on one SHALL mark the source's active quote `stale` via a single conditional UPDATE; stale quotes MUST NOT be payable; a fresh quote must be issued instead. Quote issue, void, and stale transitions MUST be audit-logged.

#### Scenario: Quote from ledger

- **WHEN** the admin requests a quote for a source with a complete ledger and at least one billable entry
- **THEN** the system computes photo/video counts, totals, and an IDR amount, and records the rate-card version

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

### Requirement: Payment recording and the billing gate

The system SHALL record payments (v1: entered manually by the admin with a note) in a `payments` table (quote, amount, note, recorded-by admin, timestamp), audit-logged. Payment acceptance SHALL be a single conditional UPDATE (set paid with paid_at = the payment's recorded_at, only when the quote is issued with the matching amount); zero rows changed means rejection (wrong amount, not the active quote, or stale). An accepted payment sets the source's stored `billing_ok = true` and clears `billing_unsettled`.

ANY transition into `backing_up` SHALL require `billing_ok`, enforced as a single conditional UPDATE on the source row (status transition succeeds only when billing_ok is set); zero rows changed is a billing rejection with a clear error. (The `new` status no longer exists — sources start at `backing_up` at creation — so the only gated transition is a reopen from `cancelled`.) `billing_ok` SHALL be cleared when a completed inspection inserts a billable entry or refreshes metered_at on one with metered_at greater than the paid_at of the most recent payment that set billing_ok (coverage violation; Drive deletions never clear it), or when a source is cancelled and later reopened. A `billing_ok` clear that follows a prior payment SHALL set the stored `billing_unsettled` flag (cleared only by an accepted payment). Gate set/clear events MUST be audit-logged. The gate is enforced at transition time only; coverage violations discovered while a source is already `backing_up` clear billing_ok and set billing_unsettled without reverting status.

#### Scenario: Payment with wrong amount rejected

- **WHEN** the admin records a payment whose amount differs from the active quote's amount
- **THEN** the payment is rejected and nothing changes

#### Scenario: Payment against stale quote rejected

- **WHEN** the admin records a payment against a stale quote
- **THEN** the payment is rejected and a fresh quote is required

#### Scenario: Gate blocks unpaid source

- **WHEN** the admin attempts to move an unpaid source into `backing_up` from either `new` or `cancelled`
- **THEN** the system rejects the transition with a clear billing error

#### Scenario: Payment unlocks the gate

- **WHEN** the admin records an accepted payment for the source's active quote
- **THEN** the source becomes billing_ok and transitions into `backing_up` are allowed

#### Scenario: Coverage violation clears billing_ok

- **WHEN** a completed inspection after payment inserts a billable entry or refreshes metered_at on one past the coverage payment's paid_at
- **THEN** billing_ok is cleared, billing_unsettled is set, and transitions into `backing_up` are blocked until a new payment

#### Scenario: Drive deletion does not clear billing_ok

- **WHEN** the customer deletes files from the Drive folder after payment
- **THEN** billing_ok is unchanged and the ledger (metered record) is unchanged

#### Scenario: Growth during backup flags, not reverts

- **WHEN** a coverage violation is discovered while the source is already `backing_up`
- **THEN** billing_unsettled is set but the status is not reverted

#### Scenario: Reopen requires new quote

- **WHEN** a cancelled source with a paid quote is cancelled-then-reopened
- **THEN** billing_ok is cleared, billing_unsettled is set, and a new quote/payment is required before the reopen into `backing_up` is accepted

### Requirement: Source URL edit policy

Editing a `source` link's URL SHALL be permitted only while no quote exists for the source (any status). When permitted, the edit SHALL reset inspection state to idle (clearing lease, page token, folder queue, and completed-pass cursor) and delete the source's ledger entries, audit-logged. Once any quote exists (paid, void, or stale), URL edits MUST be rejected outright.

#### Scenario: URL edit before any quote resets ledger

- **WHEN** the admin edits a source URL and no quote has ever been issued
- **THEN** inspection state resets and the ledger is emptied, with an audit entry

#### Scenario: URL edit after quoting rejected

- **WHEN** the admin attempts to edit a source URL after any quote exists
- **THEN** the edit is rejected and all billing state is unchanged

### Requirement: Source deletion policy

Deleting a `source` link SHALL be rejected when the source has any ledger entry or any quote (financial records retained; the audit log remains the history). Sources without ledger entries or quotes delete per the link-management rules (assignments and references cleanup).

#### Scenario: Delete with billing history rejected

- **WHEN** the admin attempts to delete a source that has ledger entries or quotes
- **THEN** the deletion is rejected with a clear error

#### Scenario: Delete without billing history allowed

- **WHEN** the admin deletes a source with no ledger entries and no quotes
- **THEN** the deletion follows the standard link-deletion rules

### Requirement: Customer billing visibility

Customers SHALL be able to view, for their own sources only: item counts, the latest issued quote's amount, and a derived payment state — `not quoted yet` (no non-void quote issued), `unpaid` (an active issued quote exists), `awaiting updated quote` (latest non-void quote is stale, or is paid while `billing_unsettled` is set), or `paid` (latest non-void quote paid, no unsettled flag). Sources SHALL be surfaced as billing entries (title, counts, amount, state) without exposing the source URL or any admin-facing source detail. Customers MUST NOT have any billing mutation capability.

#### Scenario: Customer sees their quote

- **WHEN** a customer views their billing entries
- **THEN** item counts, latest issued quote amount, and derived payment state are displayed for their sources only

#### Scenario: Stale quote shows awaiting state

- **WHEN** a customer views a source whose latest non-void quote is stale
- **THEN** the entry shows `awaiting updated quote` rather than `unpaid`

#### Scenario: Customer cannot mutate billing

- **WHEN** a customer calls any billing mutation endpoint
- **THEN** the system returns 403
