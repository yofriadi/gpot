## Context

`gpot` connects to Google Drive folders, crawls media files, and meters photos (by megapixels) and videos (by duration and resolution). The resulting billable ledger rows form quotes and customer invoices. The operator subsequently transfers delivered shoots into Google Photos.

Google Photos enforces hard ingestion limits on individual media items (Google Photos Help, "Back up photos & videos"): "Photos up to 200 MB or 200 MP. Videos up to 10 GB. Items must be larger than 256 x 256."

| Limit                    | Value                     | Unit convention                        |
| ------------------------ | ------------------------- | -------------------------------------- |
| Video file size ceiling  | 10,000,000,000 bytes      | decimal, `10 × BYTES_PER_GB`           |
| Photo file size ceiling  | 200,000,000 bytes         | decimal, `200 × BYTES_PER_MB`          |
| Photo resolution ceiling | 200,000,000 pixels        | `width × height`, exclusive comparison |
| Minimum dimension floor  | **larger than** 256 × 256 | exclusive: 256×256 is rejected         |

Verified against the codebase (not assumed):

- `src/billing/units.ts` declares `BYTES_PER_GB = 1e9` and mandates that "every billing conversion … MUST go through these constants so exactly one convention exists in the codebase". `src/billing/pricing.ts` already derives its video byte ceiling from `BigInt(BYTES_PER_GB)`.
- `src/billing/drive.ts:classifyFile` is the single categorization point for both the tree-walking listing loop (`src/billing/inspection.ts`, listing writes) and metadata re-polling (`repollPendingRows`). Its `billable` branch checks only that width/height (plus duration for video) are positive integers.
- The `needs_review` variant of `Classified` carries no dimensions, and `src/billing/inspection.ts` nulls `width`/`height` on flagged inserts and updates — so today the evidence behind a review row is destroyed at write time.
- `ledger_entries` already has the three flags; inserts carry 13 columns and are batched `INSERT_ROWS_PER_STMT = 7` per statement under D1's 100-bound-parameter cap, and every write batch spends subrequests against the 50-subrequest ceiling the budget tests enforce.
- Review resolution (`resolveLedgerEntry`, `src/billing/quotes.ts`) validates only "positive safe integer" for backfilled attributes; it never re-checks size or resolution.
- `advanceInspection` listings are incremental against `last_completed_inspection_at`, and the ledger write path skips rows whose `drive_modified_time` is unchanged — so an already-metered 25 GB video is never revisited by a normal pass.

## Goals / Non-Goals

**Goals:**

- Enforce the four Google Photos limits during classification using decimal byte units and an exclusive 256 px floor.
- Evaluate ceilings before metadata-completeness so an over-limit file is never parked in `pending_metadata` (which holds the source's quotation).
- Keep the evidence for a flag on the row and derive the review reason from it, without a schema change.
- Make review resolution limit-aware: `backfill` cannot re-admit an over-limit file; `exclude` remains available, singly or in bulk by reason.
- Give operators a way to bring **already-metered** rows under the new rule (`reclassify` pass).
- Keep the existing `pending_metadata` / `needs_review` / `excluded` state machine and `metered_at` rules intact.

**Non-Goals:**

- **No automatic retroactive sweep.** Rows metered before this change keep their classification until an operator runs `reclassify` on that source. A deploy-time sweep would have to re-walk every source in one release window with the cron's one-source-per-tick scheduler, and a SQL-only sweep cannot produce the audit log, revision bump, or quote invalidation that the ledger contract requires.
- **No change to issuance behavior.** `needs_review` and `excluded` entries already never block issuing (`openspec/specs/billing/spec.md`, "Quote generation and single active quote"). A flagged file is removed from the price and shown in the panel warning count and the review queue; it does not stop the quote. Closing that gap is a separate product decision, not a side effect of this change.
- **No transcoding, splitting, or re-encoding.** Files are transferred as-is. A customer who splits a video produces new Drive ids: the new clips are inserted as billable rows, and the original over-limit row stays in the ledger until an admin excludes it.
- **No new table, column, or migration.** The reason is derived and the flag is unchanged.
- **No pricing-requirement change.** The 200 MP ceiling does bound the reachable domain of the photo tier documented as "(36,∞) MP": no billable photo can exceed 200 MP. The tier label/comment is annotated, but no pricing rule changes.

## Decisions

### 1. One limits module, used by classifier, resolution, and review API

**Choice.** New `src/billing/media-limits.ts`:

```ts
export type MediaLimitReason =
  | "oversized_video"
  | "oversized_photo"
  | "oversized_resolution"
  | "subminimum_dimension"
  | "missing_size"
  | "non_media";

export const MAX_VIDEO_BYTES = 10 * BYTES_PER_GB; // 10,000,000,000
export const MAX_PHOTO_BYTES = 200 * BYTES_PER_MB; // 200,000,000
export const MAX_PHOTO_PIXELS = 200_000_000;
export const MIN_MEDIA_DIMENSION = 256; // exclusive floor

export function mediaLimitViolation(input: {
  mime: string;
  bytes: number | null;
  width: number | null;
  height: number | null;
  name?: string | null;
  modifiedTime?: string | null;
}): MediaLimitReason | null;
```

`mediaLimitViolation` returns the first failing rule in the precedence order of Decision 2 and is the single implementation used by `classifyFile` (flagging), `resolveLedgerEntry` (rejecting a backfill), and the review route (labelling a row).

**Rationale.** Three call sites, one definition. A second copy of "200 MB" inside `quotes.ts` is exactly the drift that produced this change's own decimal/binary contradiction.

**Alternatives considered.** Constants in `drive.ts` only — rejected: `drive.ts` is the Drive client; `quotes.ts` importing the Drive client for a constant inverts the dependency.

### 2. Classification precedence: ceilings before completeness

**Choice.** `classifyFile` evaluates, in order:

1. `application/vnd.google-apps.folder` → subfolder (enqueued, never ledgered).
2. Missing `name`, `mime`, or `modifiedTime` → `needs_review` (`non_media`).
3. `image/*` or `video/*` with missing/unparseable `size` → `needs_review` (`missing_size`) — this is the existing rule and it is retained explicitly rather than implied.
4. `bytes` known and above the type ceiling → `needs_review` (`oversized_video` / `oversized_photo`). **Evaluated before any metadata-completeness test**, because a file above the ceiling can never be delivered regardless of its dimensions.
5. `image/*` with known dimensions whose exact pixel product exceeds 200,000,000 → `needs_review` (`oversized_resolution`).
6. Known `width` or `height` ≤ 256 → `needs_review` (`subminimum_dimension`).
7. Complete metadata → `billable` (photo: width+height; video: width+height+durationMillis).
8. Media with metadata still missing/incomplete and no violation → `pending_metadata`.
9. Google-native types, shortcuts, unknown mimes → `needs_review` (`non_media`).

**Rationale.** Order 3 → 4 → 5 → 6 → 8 means a doomed file is never parked in `pending_metadata`, which would otherwise hold the source's quotation for 24 h and keep polling for up to 7 days before surfacing. Note the ordering consequence: a 25 GB video with lagging metadata is `needs_review`, and a 100×100 video with lagging duration is `needs_review` too — both are already undeliverable on the evidence available.

**Consequence to accept.** `pending_metadata` now means "not yet known to be deliverable", and a file can skip `pending_metadata` entirely. The `Review classification becomes pending` scenario still holds: it concerns a file with no violation whose metadata went from complete to incomplete.

### 3. Minimum dimension is exclusive

**Choice.** `MIN_MEDIA_DIMENSION = 256` with billable requiring `width > 256 && height > 256`; a 256×256 file is `needs_review`.

**Rationale.** Google's wording is "must be **larger than** 256 x 256". The inclusive comparison (`>= 256`) would bill a file Google Photos rejects. 256×256 is not hypothetical: it is Drive's thumbnail and cropped-square export size.

**Test consequence.** Boundary cases are 256×256 → `needs_review` and 257×257 → `billable`.

### 4. Flagged rows keep known media attributes; the reason is derived

**Choice.** The `needs_review` variant of `Classified` gains nullable `width`, `height`, `durationMs`, and inspection writes them (instead of `NULL`) for `image/*` and `video/*` rows. Non-media rows keep `NULL`. The reason is computed by `mediaLimitViolation()` from the stored row and returned as `review_reason` by `GET /api/billing/sources/:id/review` alongside `width`/`height`; the review list renders file name, mime, size, and reason.

**Rationale.** This is what makes `proposal.md`'s diagnostic promise true without paying for it in the places that are actually constrained:

- A `review_reason` column would need a migration, and re-creating the `ledger_billable_update_revision` triggers that migration 0011 defines.
- Adding a 14th column would force `INSERT_ROWS_PER_STMT` down (13 × 7 = 91 of D1's 100 bound parameters today, and the batch path deliberately uses escaped literals — the constant's comment documents the cap it was derived under).
- Per-row audit writes on the insert path would spend subrequests on the high-cardinality path: sub-256 thumbnails arrive in bulk, which is exactly where the 50-subrequest budget tests bite.

Retaining `width`/`height` costs nothing structural: the columns exist, the insert already writes them, and `BILLABLE` (`needs_review = 0`) keeps them out of pricing.

**Rejected.** A derived reason is only possible if the row keeps its evidence; nulling width/height (today's behavior) makes `subminimum_dimension` unreconstructable.

### 5. Review resolution is limit-aware, and bulk exclude covers volume

**Choice.**

- `backfill` rejects attributes where `mediaLimitViolation({ mime, bytes: entry.bytes, width, height, name: entry.name, modifiedTime: entry.drive_modified_time })` is non-null, returning a 400 whose message names the rule and says to exclude the entry instead. Since `bytes` is not an editable attribute, an over-size entry can only be excluded.
- Bulk exclude: `POST /api/billing/sources/:id/review/exclude` with an optional `reason`, one batched transaction, one `review.resolve` audit row per entry, no `metered_at` refresh and no quote invalidation (excluding a non-billable row does not move the billable subset — the same rule the single-entry exclude already follows).
- The review UI shows reason and size per row, and offers "exclude all `<reason>`".

**Rationale.** Without the backfill guard, the only per-row resolve button turns a flagged 15 GB video back into a billable, payable line — the failure this change exists to prevent. Without a bulk action, one folder of exported thumbnails produces hundreds of rows resolvable only one `window.confirm` at a time.

**Risk accepted.** `backfill` is the documented recovery path for _legitimately_ under-specified media; adding a ceiling check means an admin can no longer hand-enter dimensions for a file that is genuinely over 200 MP or over the byte ceiling. That is intended: such a file cannot be delivered.

### 6. Reclassification: kind-change write + admin full pass

**Choice.**

- **Write condition.** The ledger write path additionally writes when the classified kind differs from the stored flags (`billable` ↔ `needs_review` ↔ `pending_metadata`), even when `drive_modified_time` is unchanged. After the write the kinds agree, so a second pass writes nothing — the `Idempotent re-inspection` scenario is preserved.
- **Trigger.** New admin-only advance mode `reclassify` (route `POST /api/inspection/sources/:id/reclassify`, UI button "Reclassify all files" with a confirm). It behaves like `inspect` for state/lease pre-checks but forces a **full** listing (cursor `null`) for that pass and is audit-logged as `inspection.reclassify`. The completed cursor is advanced to the pass start only when the pass completes, exactly as today; no source column is written and no cursor is cleared.
- **No deploy-time sweep.** Operators run it per source, or from the runbook for a batch.

**Rationale.** A normal pass is incremental, and the write path skips unchanged rows, so neither a normal pass nor a plain "force full listing" would revisit already-metered rows. A persistent "reclassify requested" column would add schema and a state; a transient mode reuses the existing lease/checkpoint machinery.

**Cost/failure modes.** A reclassify pass re-walks the whole tree and costs the same Drive listing quota as a first pass (one subrequest per page plus per-file metadata is unchanged). It is not scheduled automatically, so an operator who forgets leaves that source's quote priced with the old rule — stated in Risks and in the runbook task.

### 7. Billable → needs_review consequences are the existing invalidation, not new behavior

**Choice.** Reclassifying an unchanged billable row to `needs_review` is a flag-only update: `metered_at` is NOT refreshed (the row did not become billable), and the write SHALL invalidate the source's active quote and paid coverage in the same transaction — the same `ledgerInvalidationBatch` the update path already calls for every update chunk, and the same membership-flip revision trigger that already stales quotes.

**Rationale.** Dropping a row out of the priced subset changes what a paid source covers. Reusing the existing invalidation keeps one mechanism, and the resulting states (`quote` → `stale`, `billing_ok` cleared, `billing_unsettled` set on a paid source) are already specified by the base requirement.

**Consequence.** A reclassify pass on a paid source can unsettle it. This is correct but disruptive; the UI warns before the action and the change's tests pin the behavior.

### 8. Issuance and warnings stay as specified; the claim about them is corrected

**Choice.** Flagged files continue not to block automatic or recovery issuing. The panel warning stays a count, and the review queue (not the quote) is where the operator sees name, size, and reason. The design previously claimed the flag "prevents quotation" and that the UI "highlights entries with clear action paths"; both were false — the flag only removes the row from totals, and the panel showed an undifferentiated count.

**Rationale.** Correct the documentation to the implemented contract rather than invent a new gate inside a classification change. Residual risk is stated and mitigated by the review-queue detail plus a runbook step: review the flagged queue before sending a quote.

## Risks / Trade-offs

- **A legitimate panorama or long wedding video is flagged and pauses nothing but the file's own billing.** Intended: the operator must know before taking payment. Mitigation: reason + size in the review queue, exclude or ask the client to re-export.
- **Decimal ceilings are deliberately conservative.** `10 GB` as 10,000,000,000 bytes is ~0.93 GiB smaller than 10 GiB, so files between 10.0 GB and 10.7 GB are flagged although Google might accept them. This over-flags rather than under-flags, consistent with `units.ts`; the cost is a review row, not a failed delivery. The earlier "prevents edge files right around 10.2 GB from failing" framing overstated knowledge of Google's internal unit and is dropped.
- **No automatic retroactive effect.** Sources metered before the change keep billing un-deliverable files until `reclassify` runs. Mitigation: runbook step to reclassify active/paid sources at deploy; the change does not claim otherwise.
- **Volume.** Sub-256 thumbnails and previews are common; one export folder can add hundreds of review rows. Mitigation: bulk exclude by reason, reason/size display, and the reclassify action's confirm prompt. Residual: no automated suppression — that needs a product decision (e.g. ignoring `image/*` below a byte floor) and is out of scope.
- **A quote can still be issued (and paid) while a flagged file is excluded from its price.** Behavior is unchanged and documented; the operator's signal is the panel warning plus the review queue. A source whose key video is flagged still needs manual attention before delivery.
- **Splitting a file does not resolve the original row.** New clips are new ids; the original stays `needs_review` because deleted-from-Drive files remain in the ledger. Operators must exclude it. (Earlier text claimed automatic recovery; that is only true for in-place replacement, where the changed `drive_modified_time` reclassifies the same row.)
- **Pricing overflow is no longer reachable from Drive data.** Photo bytes are capped at 200 MB and video bytes at 10 GB, so the "Pricing cannot be represented safely" path is reachable only via seeded or backfilled rows. Tests for it are re-pointed to seeded ledger rows and the fact is recorded.
- **Reclassify is operator-driven and costly.** A forgotten run leaves a source priced under the old rule; a run on a paid source can stale its quote. Both are visible in audit and the panel, and both are tested.
