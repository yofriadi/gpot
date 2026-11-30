## 1. Limits module and units

- [ ] 1.1 Add `BYTES_PER_MB = 1e6` to `src/billing/units.ts` (keeping the file's decimal convention comment intact).
  - **Verify:** `pnpm typecheck`
- [ ] 1.2 Create `src/billing/media-limits.ts` exporting `MediaLimitReason`, `MAX_VIDEO_BYTES = 10 * BYTES_PER_GB`, `MAX_PHOTO_BYTES = 200 * BYTES_PER_MB`, `MAX_PHOTO_PIXELS = 200_000_000`, `MIN_MEDIA_DIMENSION = 256`, and `mediaLimitViolation({ mime, bytes, width, height, name, modifiedTime })` returning the first failing reason in the precedence order of design decision 2 (including `missing_size` and `non_media` for missing name/timestamp). No raw `1e9`/`2 ** 30`/`1024` literals anywhere in the module.
  - **Verify:** `pnpm vitest run test/quotation-unit.test.ts`
- [ ] 1.3 Compare the pixel product in exact integer arithmetic (`BigInt(width) * BigInt(height) > 200_000_000n`, mirroring `integer()` in `src/billing/pricing.ts`), never in float.
  - **Verify:** `pnpm vitest run test/quotation-unit.test.ts`

## 2. Classification

- [ ] 2.1 Extend the `needs_review` variant of `Classified` in `src/billing/drive.ts` with nullable `width`, `height`, `durationMs` (keeping `bytes`, `mime`, `name`, `modifiedTime`).
  - **Verify:** `pnpm typecheck`
- [ ] 2.2 Rewrite `classifyFile` to the nine-step precedence in design decision 2: retain the existing missing-`size` → `needs_review` rule explicitly; evaluate byte ceilings before the metadata-completeness test; apply the pixel ceiling and the **exclusive** `width > 256 && height > 256` floor; return known attributes on the `needs_review` variant.
  - **Verify:** `pnpm vitest run test/quotation-unit.test.ts`
- [ ] 2.3 Annotate the `photoBucket4Idr` comment in `src/billing/pricing.ts` (and the rate-card editor label) that 200 MP is now the reachable upper bound of the "(36,∞) MP" tier. No pricing behavior changes.
  - **Verify:** `pnpm typecheck`

## 3. Ledger writes

- [ ] 3.1 In `src/billing/inspection.ts` (insert path and both flagged update branches), persist known `width`/`height`/`duration_ms` for `image/*` and `video/*` `needs_review` rows instead of forcing `NULL`; keep `NULL` for non-media rows. Do not add a column: `INSERT_ROWS_PER_STMT` and the batched-insert parameter count must stay as they are.
  - **Verify:** `pnpm vitest run test/billing.test.ts`
- [ ] 3.2 Add the kind-change write condition to the listing reconciliation: write when the classified kind differs from the stored flags, even with an unchanged `drive_modified_time`. Preserve the existing "never rewrite an unchanged, same-kind row" early exit so a second pass is a no-op.
  - **Verify:** `pnpm vitest run test/billing.test.ts`
- [ ] 3.3 Ensure every kind-change update goes through the existing `ledgerInvalidationBatch` (flag-only advertisement: `metered_at` not refreshed for `billable → needs_review`), and audit-log it as `ledger.change` with the previous and new kind.
  - **Verify:** `pnpm vitest run test/billing.test.ts`

## 4. Reclassify pass

- [ ] 4.1 Add `"reclassify"` to `AdvanceMode` in `src/billing/inspection.ts` and extend `AuditAction` union with `"inspection.reclassify"` in `src/audit.ts`. Treat it as `inspect` for state/lease pre-checks, force a full listing (cursor `null` across all checkpoint/continuation pages of the pass until complete), and audit-log `inspection.reclassify`. Do not clear or null `last_completed_inspection_at` and do not add a persistence column.
  - **Verify:** `pnpm vitest run test/inspection-dispatch.test.ts`
- [ ] 4.2 Expose it: `POST /api/inspection/sources/:id/reclassify` in `src/routes/inspection.ts`, `api.reclassifySource` in `src/app/api.ts`, and a confirm-guarded "Reclassify all files" action on the billing panel (`src/app/components/billing.tsx`) that warns a paid source may become unsettled.
  - **Verify:** `pnpm vitest run test/billing-api.test.ts test/inspection-dispatch.test.ts`
- [ ] 4.3 Document the deploy-time operator step in `docs/billing-runbook.md`: after release, run reclassify on every active or paid source; until then, existing metered rows keep their old classification. State that there is no automatic sweep.
  - **Verify:** confirm documentation file updated.

## 5. Review resolution and UI

- [ ] 5.1 In `resolveLedgerEntry` (`src/billing/quotes.ts`), reject a `backfill` whose proposed `width`/`height` (with the entry's stored `bytes` and mime) violate `mediaLimitViolation`; return a 400 naming the rule and pointing at `exclude`. Keep the existing media-only and positive-integer checks.
  - **Verify:** `pnpm vitest run test/billing.test.ts`
- [ ] 5.2 Add bulk exclude: `POST /api/billing/sources/:id/review/exclude` with optional `reason`, a single batched transaction, one `review.resolve` audit row per cleared entry, no `metered_at` refresh, no quote invalidation. Reject `pending_metadata` and non-matching rows exactly as the single-entry path does.
  - **Verify:** `pnpm vitest run test/billing-api.test.ts test/billing.test.ts`
- [ ] 5.3 Return `review_reason`, `width`, and `height` from `GET /api/billing/sources/:id/review` and from the billing panel's review entries; update `ReviewEntry` and add `api.bulkExcludeReview` in `src/app/api.ts`.
  - **Verify:** `pnpm typecheck`
- [ ] 5.4 In `src/app/components/billing.tsx`, render `review_reason` badge and formatted size (`bytes`) on each review row, and render the "Bulk Exclude" action dropdown/button with confirm dialog and toast error/success handling.
  - **Verify:** verify rendered billing review table and confirm/toast interactions via `agent_browser` at mobile `390x844` and desktop `1440x900` viewports with clean console.

## 6. Fixture migration (required before the suite is green)

- [ ] 6.1 Replace sub-256 dimensions with `640 × 480` in every fixture that must stay billable. This keeps photos in pricing bucket 1 (0.3 MP ≤ 4 MP), so existing price assertions are unaffected. Files and approximate sites:
  - `test/quotation-unit.test.ts` (~1 site; also the `classifyFile` "billable" assertion at the missing-size test).
  - `test/automatic-quotation.test.ts` (~15 sites, incl. the `photo_count`/`photo_count: 351` and mixed-page budget assertions, and the `3.5 review backfill` case whose backfill payload `{ width: 100, height: 100 }` becomes `{ width: 640, height: 480 }`).
  - `test/billing.test.ts` (~16 sites, incl. the zero-billable "No billable ledger entries" and customer-visibility cases).
  - `test/inspection-dispatch.test.ts` (~10 sites, incl. checkpoint-resume and submission kicks).
  - `test/inspection-cron.test.ts` (~6 sites; seeded rows, no quote assertion).
  - `test/quotation-remediation.test.ts` (~10 sites with 100x100 fixtures and backfill payload adjustments).
  - `test/quotation-adversarial.test.ts` (update sub-256 dimension fixtures).
  - **Verify:** `pnpm vitest run test/automatic-quotation.test.ts test/quotation-remediation.test.ts`
- [ ] 6.2 Audit each site rather than blind-replacing: keep intentionally invalid fixtures (shortcuts, docs, unknown mimes, `videoPending`) as they are, and update any assertion that reads a literal `width`/`height` back from the ledger.
  - **Verify:** `pnpm vitest run test/billing.test.ts`
- [ ] 6.3 Re-point "a deterministic pricing failure does not consume every production cron tick" (`test/inspection-dispatch.test.ts`, the `Number.MAX_SAFE_INTEGER` photo) at a directly-seeded ledger row, using the seeding pattern from `test/inspection-cron.test.ts`. Note that media byte/pixel ceilings bound file size, while duration/rate-card overflow tests remain necessary.
  - **Verify:** `pnpm vitest run test/inspection-dispatch.test.ts`

## 7. Tests

- [ ] 7.1 Unit tests in `test/quotation-unit.test.ts` covering: video > 10,000,000,000; photo > 200,000,000; photo > 200,000,000 px; dimension 256 → `needs_review`; dimension 257 → `billable`; exact boundaries 10,000,000,000, 200,000,000, 200,000,000 px, and 257×257 → `billable`; missing/unparseable `size` → `needs_review`; missing name/modifiedTime → `needs_review`; oversized video with absent `videoMediaMetadata` → `needs_review` (not `pending_metadata`); in-range media with incomplete metadata → `pending_metadata`.
  - **Verify:** `pnpm vitest run test/quotation-unit.test.ts`
- [ ] 7.2 `mediaLimitViolation` precedence tests (size before pixels before dimension) and a test that a flagged row's reason is derivable from stored `bytes`/`width`/`height`/metadata.
  - **Verify:** `pnpm vitest run test/quotation-unit.test.ts`
- [ ] 7.3 Integration tests in `test/billing.test.ts`: an inspection pass with a >10 GB video writes a `needs_review` row with `width`/`height` retained, keeps it out of the issued quote's totals, and shows it in the review list with `review_reason`.
  - **Verify:** `pnpm vitest run test/billing.test.ts`
- [ ] 7.4 Integration: `backfill` on an over-size entry is rejected with the actionable message; `backfill` with sub-256 attributes is rejected; bulk exclude by reason clears the expected rows, writes one audit row each, and does not stale an issued quote.
  - **Verify:** `pnpm vitest run test/billing.test.ts`
- [ ] 7.5 Integration: `reclassify` on a source whose unchanged 25 GB video is already `billable` flips it to `needs_review`, writes a `ledger.change` audit row, does not refresh `metered_at`, stales the active quote, and clears `billing_ok`; test checkpoint/continuation to confirm subsequent pages continue with full listing (null cursor) rather than reverting to incremental, and assert subrequest count stays under 50-ceiling and `duration_ms` is retained.
  - **Verify:** `pnpm vitest run test/billing.test.ts`
- [ ] 7.6 Integration: a billable file changed on Drive to an over-size replacement stales the quote and clears paid coverage, with `metered_at` not refreshed by the flag-only update.
  - **Verify:** `pnpm vitest run test/billing.test.ts`

## 8. Verification and close-out

- [ ] 8.1 `pnpm run typecheck` and `pnpm run lint` pass.
  - **Verify:** `pnpm run typecheck && pnpm run lint`
- [ ] 8.2 Run `openspec validate enforce-media-limits-in-inspection --strict`.
  - **Verify:** `openspec validate enforce-media-limits-in-inspection --strict`
- [ ] 8.3 Confirm no schema migration was added and no `INSERT_ROWS_PER_STMT`/parameter-budget change was needed.
  - **Verify:** `git diff origin/master...HEAD -- db/`
- [ ] 8.4 **Smoke Gate:** `pnpm test && pnpm run typecheck && pnpm run lint` passes with **zero regressions** after the 6.1 migration.
  - **Deferred:** final pass
