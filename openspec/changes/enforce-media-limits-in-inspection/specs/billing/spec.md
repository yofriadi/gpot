## MODIFIED Requirements

### Requirement: Metering ledger with billable-attribute change detection

The system SHALL store one ledger entry per inspected file per source (unique per source and drive_file_id) with: file name, mime, bytes, width, height (nullable integers — the pricing source of truth; megapixels derived, never stored), duration_ms (nullable), drive_modified_time, and flags (`pending_metadata`, `needs_review`, `excluded`), metered_at. File classification SHALL follow a single rule, mimeType prefix first, evaluated in this precedence order; every `needs_review` classification SHALL have exactly one reason derivable from the stored row:

1. `application/vnd.google-apps.folder` → subfolder, enqueued and never ledgered.
2. A file missing a required non-media attribute (name, mime, or drive_modified_time) → `needs_review` (reason `non_media`).
3. `image/*` or `video/*` whose byte size is missing or is not a non-negative safe integer → `needs_review` (reason `missing_size`).
4. A media file whose known byte size exceeds its type ceiling → `needs_review`: `video/*` above 10,000,000,000 bytes (10 GB) → reason `oversized_video`; `image/*` above 200,000,000 bytes (200 MB) → reason `oversized_photo`. Byte ceilings SHALL be evaluated whenever the byte size is known, BEFORE any metadata-completeness test, so a file that already exceeds a ceiling is never `pending_metadata`.
5. An `image/*` file whose known width × height exceeds 200,000,000 pixels (200 MP, compared in exact integer arithmetic) → `needs_review` (reason `oversized_resolution`).
6. A media file whose known width or height is 256 pixels or less → `needs_review` (reason `subminimum_dimension`). The floor is exclusive — an item must be **larger than** 256 × 256 — so a 256 × 256 file is not billable.
7. `image/*` with complete imageMediaMetadata (width and height) → billable photo; `video/*` with complete videoMediaMetadata (durationMillis, width, and height) → billable video.
8. `image/*` or `video/*` with metadata still missing or incomplete, and no rule above triggered → `pending_metadata`.
9. `application/vnd.google-apps.*` (including shortcuts) and unknown mimes → `needs_review` (reason `non_media`).

The byte ceilings use the decimal convention defined for billing units: 10 GB = 10 × 10⁹ bytes and 200 MB = 200 × 10⁶ bytes (never binary GiB/MiB). Pixel and dimension limits SHALL be compared in exact integer arithmetic. A `needs_review` row SHALL retain the media attributes that are known at inspection time (bytes, width, height, duration_ms), so the review reason and its evidence are derivable from the row itself; the flag needs no reason column and no additional audit payload.

A listed file is CHANGED iff its drive_modified_time differs from the stored value. Entries are insert-only EXCEPT named update exceptions: (1) `pending_metadata` rows updated in place until complete — re-polled both during a tree-walking pass and, for a source still inside its metadata-poll window, by a metadata-poll invocation that lists no folders; (2) `needs_review` rows updated in place after enumerated admin resolution; (3) changed files updated in place with an audit-logged ledger-change entry; (4) a reclassification pass — an admin-invoked full listing that ignores the completed cursor without clearing it — SHALL update in place any entry whose stored flags no longer match its current classification, including `billable → needs_review` for an unchanged drive_modified_time, audit-logged with the prior and the new classification. An entry whose drive_modified_time is unchanged and whose classification is unchanged MUST NOT be rewritten.

The `metered_at` refresh rule: refreshed ONLY when a billable attribute changes (bytes, width, height, duration_ms, mime) or the entry becomes billable. Unchanged content MUST NOT be rewritten; flag-only or non-billable updates MUST NOT refresh `metered_at`. A flag-only reclassification out of the billable subset SHALL NOT refresh `metered_at`, and SHALL invalidate the source's active quote and paid coverage in the same transaction, exactly as any other billable-membership change. Poll writes SHALL compare row revisions read before files.get. Listing SHALL capture the source's billable-content revision BEFORE files.list and verify it in the same transaction that reads the returned page's dedupe row revisions. A concurrent backfill during Drive SHALL discard that response. Subsequent row compare-and-set guards SHALL protect changes after the snapshot. Inspection writes SHALL also carry the lease owner, so stale responses cannot overwrite Review or a replacement invocation. A conflicted listing page SHALL retain its original token, folder queue, and progress for retry without advancing the completed cursor. Billable revisions and invalidation SHALL commit atomically.

#### Scenario: Listing response races admin backfill

- **WHEN** an admin backfills a needs-review entry during files.list or after the post-list snapshot but before its guarded update
- **THEN** the obsolete response cannot erase the supplied attributes; the invocation retains the page checkpoint and cron/Continue re-fetches that page before advancing

Metadata polling SHALL select pending rows by `(metadata_polled_at ASC, id ASC)`, including never-polled rows first. Every attempted row, including unresolved or failed fetches, SHALL record its attempt time without changing its content revision or `metered_at`. Pending→needs_review keeps `metered_at`; pending→billable refreshes it. Auth rejection during polling SHALL propagate to the global pause flag after already-resolved rows and their invalidations are committed. Quota reasons in Drive 403 responses SHALL be treated as transient, not as missing sharing permissions. `files.get` SHALL request file fields directly, not the `files(...)` listing wrapper.

An OAuth-failed metadata-only poll SHALL return the source to idle under the global pause, not create a failed tree pass. Pause-clear SHALL resume metadata-only processing against the original cursor. Retry of a failed metadata-only invocation identified by its latest persisted inspection.fail audit SHALL likewise never rewalk the tree or restart its hold. Beyond the polling cutoff, such Retry performs database-only pricing. A completed cursor and empty checkpoint alone SHALL NOT identify metadata-only failure.

#### Scenario: OAuth recovery preserves the hold clock

- **WHEN** a metadata-only poll fails authentication at hour 23 and OAuth is repaired and unpaused at hour 25
- **THEN** the next advance prices the known subset against the original hold bound without listing folders or changing the completed cursor

`needs_review` resolutions SHALL be limited to: (a) exclude — mark non-billable; (b) backfill — supply missing dimensions/duration, available only for entries whose mime is `image/*` or `video/*`, making the entry billable, and ONLY when the resulting attributes satisfy the media limits above. A backfill that would produce an entry above its byte ceiling, above 200 MP, or at or below 256 px in either axis SHALL be rejected, because the byte size is not editable and the entry could never be deliverable; such an entry can only be excluded. Non-media `needs_review` entries may only be excluded. Resolution is available ONLY for entries currently flagged `needs_review`; a `pending_metadata` entry cannot be excluded or backfilled, so removing a permanently-unresolvable pending entry from the billable path is a recovery-endpoint override, not a review action. Bulk exclusion of every currently flagged entry matching a given review reason SHALL be a single transaction that writes one resolution audit row per entry and SHALL NOT refresh `metered_at`, invalidate a quote, or clear paid coverage. Deleted-from-Drive files remain in the ledger.

Flag transitions SHALL keep pending, review, and excluded states mutually exclusive. Review→pending SHALL clear needs_review, exclusion SHALL clear both review and pending, and excluded entries SHALL not be polled or block recovery as pending.

#### Scenario: Video exceeding 10 GB flagged for review

- **WHEN** a `video/*` file has complete dimensions and duration but its byte size exceeds 10,000,000,000 bytes (10 GB decimal)
- **THEN** its entry is flagged `needs_review` with reason `oversized_video` and is not included in billable items for quotes

#### Scenario: Photo exceeding 200 MB or 200 MP flagged for review

- **WHEN** an `image/*` file has complete dimensions but its byte size exceeds 200,000,000 bytes (200 MB decimal) or its width × height exceeds 200,000,000 pixels
- **THEN** its entry is flagged `needs_review` with reason `oversized_photo` or `oversized_resolution` respectively, and is not included in billable items for quotes

#### Scenario: Exact ceilings remain billable

- **WHEN** a `video/*` file is exactly 10,000,000,000 bytes, or an `image/*` file is exactly 200,000,000 bytes or exactly 200,000,000 pixels, with complete metadata and both dimensions greater than 256
- **THEN** each entry is classified `billable`

#### Scenario: 256x256 is below the floor

- **WHEN** a media file has complete metadata and its width or height is exactly 256 pixels
- **THEN** its entry is flagged `needs_review` with reason `subminimum_dimension`; a 257 × 257 file with otherwise valid attributes is `billable`

#### Scenario: Oversized media with lagging metadata is not pending

- **WHEN** a `video/*` file is 25 GB and Drive has not yet populated its videoMediaMetadata
- **THEN** its entry is flagged `needs_review` with reason `oversized_video` — not `pending_metadata` — so it neither holds the source's quotation nor enters the metadata-poll queue

#### Scenario: Review reason is derivable from the row

- **WHEN** an admin opens the review list for a source containing a flagged 300 MB panorama
- **THEN** the entry retains its byte size and any known dimensions, and the review payload reports `oversized_photo` with the file name and size, without any reason column or extra audit payload

#### Scenario: Review classification becomes pending

- **WHEN** a changed needs-review file is classified as pending metadata because its metadata is now incomplete and no media limit is exceeded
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

#### Scenario: Billable file replaced by an over-limit file

- **WHEN** a previously billable file is replaced in Drive by a version above a media limit
- **THEN** its entry becomes `needs_review`, `metered_at` is not refreshed, and the source's active quote and paid coverage are invalidated in the same transaction

#### Scenario: Reclassification pass flags an already-metered file

- **WHEN** an admin runs a reclassification pass on a source whose unchanged 25 GB video is already stored as `billable`
- **THEN** the entry is updated in place to `needs_review` with a ledger-change audit entry, `metered_at` is not refreshed, and the active quote and paid coverage are invalidated; a second reclassification pass writes nothing

#### Scenario: Video with lagging dimensions is pending

- **WHEN** a `video/*` file's byte size is within the video ceiling but its videoMediaMetadata lacks width/height or durationMillis at listing time
- **THEN** its entry is flagged `pending_metadata` (not needs_review), holds the quotation for its source until resolved or the hold bound is exceeded, and is updated in place once Drive populates the metadata

#### Scenario: Pending rows are re-polled without a tree walk

- **WHEN** a metadata-poll invocation runs on a source inside its poll window
- **THEN** only `pending_metadata` rows are fetched and updated in place, no folder is listed, and rows that became complete turn billable and refresh metered_at

#### Scenario: A poll resolves to a limit violation

- **WHEN** a metadata poll completes dimensions for a pending row and those dimensions violate the pixel ceiling or the 256 px floor
- **THEN** the row becomes `needs_review` with the matching reason and `metered_at` is not refreshed

#### Scenario: A pending entry cannot be resolved by review

- **WHEN** the admin attempts a needs_review resolution on an entry flagged `pending_metadata`
- **THEN** the operation is rejected, because only `needs_review` entries are resolvable

#### Scenario: A poll-resolved entry stales the issued quote

- **WHEN** a metadata poll turns a `pending_metadata` row billable while an issued quote exists that was priced without it
- **THEN** that quote is marked stale in the same transaction and the source becomes subject to the re-issue cooldown

#### Scenario: Shortcuts and native docs flagged

- **WHEN** a listed file is a shortcut or a Google-native document or an unknown mime
- **THEN** its entry is flagged `needs_review` with reason `non_media`

#### Scenario: Review resolution backfill on media only

- **WHEN** the admin backfills dimensions/duration on a `needs_review` entry whose mime is `image/*` or `video/*` and whose resulting attributes satisfy every media limit
- **THEN** the entry becomes billable, its metered_at is refreshed, the change is audit-logged, and the source's active quote is marked stale

#### Scenario: Backfill cannot re-admit an over-limit entry

- **WHEN** the admin attempts to backfill dimensions on a `needs_review` entry whose stored byte size exceeds its type ceiling, or whose supplied dimensions exceed 200 MP or are at or below 256 px
- **THEN** the operation is rejected with a message naming the violated limit and pointing at exclusion; the entry can only be excluded

#### Scenario: Bulk exclude by reason

- **WHEN** the admin excludes every `needs_review` entry of a source carrying the reason `subminimum_dimension`
- **THEN** each matching entry is marked excluded in one transaction with its own resolution audit row, `metered_at` is not refreshed, and an issued quote is not invalidated

#### Scenario: Non-media review can only exclude

- **WHEN** the admin attempts to backfill dimensions on a needs_review entry whose mime is not `image/*` or `video/*`
- **THEN** the operation is rejected; the entry can only be excluded

#### Scenario: Review resolution exclude

- **WHEN** the admin excludes a needs_review entry
- **THEN** the entry is marked excluded, never billed, and its metered_at is not refreshed
