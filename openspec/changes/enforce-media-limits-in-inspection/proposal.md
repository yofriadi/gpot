## Why

Google Photos enforces platform-level ingestion limits even for backups that do not count against storage quotas. Per Google's help page ("Photos up to 200 MB or 200 MP. Videos up to 10 GB. **Items must be larger than 256 x 256**"): videos cannot exceed 10 GB, photos cannot exceed 200 MB or 200 megapixels, and an item must be **larger than** 256×256 in both axes — a file that _is_ 256×256 is rejected.

Currently the inspection pipeline (`classifyFile` in `src/billing/drive.ts`) marks any photo or video with present dimensions and duration as `billable`, regardless of file size or resolution. A customer's 25 GB video or 300 MB panorama is priced, quoted, and paid for, and only fails later when the operator tries to stage it into Google Photos.

Enforcing these limits during Drive inspection keeps un-deliverable files out of the billable subset and puts them in front of an admin with the evidence needed to resolve them.

- **Subtractive Premise Filter:** Can this change be accomplished by removing dead code or relaxing an existing constraint rather than adding new abstractions? No; Google Photos ingestion limits (200 MB, 200 MP, 10 GB, >256px) are external platform constraints that cannot be relaxed, and existing unconstrained classification logic actively prices undeliverable media. The implementation adheres to the 7-Rung Minimalism Ladder by reusing existing columns without database schema migrations.

## What Changes

- **Single media-limits module.** New `src/billing/media-limits.ts` owns the ceilings and the violation test, imported by classification, review resolution, and the review API so one definition serves all three:
  - `MAX_VIDEO_BYTES = 10 * BYTES_PER_GB` (10,000,000,000 bytes — decimal, matching `src/billing/units.ts`).
  - `MAX_PHOTO_BYTES = 200 * BYTES_PER_MB` (200,000,000 bytes; `BYTES_PER_MB = 1e6` is added to `units.ts`).
  - `MAX_PHOTO_PIXELS = 200_000_000` (compared with exact integer arithmetic, not float).
  - `MIN_MEDIA_DIMENSION = 256`, applied **exclusively**: billable requires `width > 256 && height > 256`.
- **Classification precedence in `classifyFile`.** Ceilings are evaluated whenever `bytes` is known — before any metadata-completeness test — so a 25 GB video with lagging metadata is `needs_review`, not `pending_metadata` holding a quote for a week:
  1. folder → subfolder; 2. missing name/mime/modifiedTime → `needs_review`; 3. media with missing/unparseable size → `needs_review`; 4. byte ceiling exceeded → `needs_review`; 5. photo pixels > 200 MP → `needs_review`; 6. known dimension ≤ 256 → `needs_review`; 7. complete metadata → `billable`; 8. otherwise → `pending_metadata`; 9. Google-native/unknown mime → `needs_review`.
     An oversized file therefore never enters `pending_metadata` and never holds a source's quotation.
- **Review reason without a schema change.** `needs_review` rows retain the media attributes that are known (`bytes`, `width`, `height`, `duration_ms`) instead of nulling them, and the reason (`oversized_video`, `oversized_photo`, `oversized_resolution`, `subminimum_dimension`, `missing_size`, `non_media`) is derived from the stored row by the same module. Rows keep no new column, so no migration, no revision-trigger restoration, and no change to the batched-insert parameter count.
- **Limit-aware review resolution.** `backfill` SHALL reject attributes that violate a limit (an oversized file's `bytes` cannot be edited, so backfill would only re-admit it as billable) with an actionable error pointing at `exclude`. A bulk exclude by reason is added because sub-256 thumbnails arrive in volume.
- **Reclassification of already-metered files.** A new admin-triggered `reclassify` pass re-lists the source in full (ignoring the completed cursor) and moves any unchanged row whose classification is now `needs_review` — including `billable → needs_review` — with the usual quote/paid-coverage invalidation. The mode survives checkpointing: it is recovered from the pass's `inspection.start` audit row (the same pattern the engine already uses for `failedMetadataOnly`), so a pass that spans several invocations still lists in full. Transitions _into_ `needs_review` only: admin backfills are never reverted and excluded rows are never resurrected. This is the only route for existing sources; there is **no automatic deploy-time sweep** (see design Non-Goals).
- **Explicit non-change:** flagged files still do not block issuance. The base spec says `needs_review` entries are excluded from totals "with a visible warning on the quote (they never block issuing)". This change keeps that behavior, makes the warning truthful by showing the flagged entries' name, size, and reason in the review queue, and documents the residual risk.

## Capabilities

### New Capabilities

<!-- None -->

### Modified Capabilities

- `billing`: Update the file classification requirement in the metering-ledger specification so media exceeding Google Photos platform limits (video > 10,000,000,000 bytes, photo > 200,000,000 bytes, photo > 200,000,000 pixels, or a known dimension ≤ 256 px) is classified `needs_review` with a derivable reason instead of `billable`; add the reclassification update exception and make review backfill limit-aware.

## Impact

- **Backend, new**: `src/billing/media-limits.ts` (constants, reason type, `mediaLimitViolation()`).
- **Backend, changed**: `src/billing/drive.ts` (`Classified` union gains known attributes on `needs_review`; `classifyFile` precedence), `src/billing/inspection.ts` (persist known attributes on flagged rows; write-on-review-transition condition; `reclassify` advance mode recovered from the pass-start audit row), `src/billing/quotes.ts` (backfill re-validation; chunked bulk exclude; review entry reason), `src/billing/units.ts` (`BYTES_PER_MB`), `src/billing/pricing.ts` (comment/label only), `src/routes/inspection.ts` (reclassify route), `src/routes/billing.ts` (reason + attributes in the review list; bulk exclude).
- **Frontend**: `src/app/api.ts` (types + `reclassifySource` client call), `src/app/components/billing.tsx` (reason and size per review row, bulk exclude by reason, confirm text).
- **Docs**: `docs/billing-runbook.md` (post-deploy reclassify step, and that no automatic sweep exists).
- **Testing**: `test/quotation-unit.test.ts` (classifier units, where `classifyFile` is already covered), `test/billing.test.ts` (inspection/review/backfill/poll flows with `FakeDrive`), and fixture migration plus re-pointed overflow coverage in `test/automatic-quotation.test.ts`, `test/inspection-dispatch.test.ts`, `test/billing.test.ts`, `test/inspection-cron.test.ts`, `test/quotation-adversarial.test.ts`, and `test/quotation-remediation.test.ts`. No test is added to `test/billing-unit.test.ts`, which does not import `classifyFile`.
- **Schema / DB**: no migration and no new column. Existing `needs_review` on `ledger_entries` continues to carry the flag.
- **Retroactivity**: existing metered sources keep their current classification until an operator runs the `reclassify` pass; this is stated in the design's Non-Goals and the runbook task.
