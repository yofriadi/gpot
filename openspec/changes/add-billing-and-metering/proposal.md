## Why

Photo/video backups into the admin's Google Photos account consume the admin's real Google One storage. To run this as a service, upload work must be gated on payment, and pricing must be computed from what the customer actually handed over (their Drive folder), not estimates. Drive's API exposes width/height/duration/size metadata for free without downloading or hosting any bytes, so the service can quote a price before any upload work happens. The user also keeps their Drive folder as their own backup ("keep the backup for themselves for later to compare"), and the admin avoids hosting bytes and stays out of share-link abuse (Drive quota stays on the customer's side until the admin pulls it).

## What Changes

- **Drive inspection**: a `source` link whose URL points at a shared Drive folder can be inspected (metadata-only `files.list`, no downloads) as a resumable, lease-protected chunked state machine (admin-triggered + Cron auto-advance of one source per tick) to build a per-file ledger (mime, bytes, width/height, duration, modifiedTime).
- **Metering ledger**: per-file rows with billable-attribute change detection, enumerated needs_review resolutions, and a strict metered_at refresh rule tied to billing coverage.
- **Rate card**: admin-editable versioned pricing table in IDR — photos priced by megapixel bucket, videos by duration × resolution multiplier; a display-only "Google cost ≈ Rp 90.000/TB/mo (vs one-time price)" margin reference.
- **Quote → payment → gate**: one active quote per source (staling on ledger growth, re-quote guard on paid sources), exact-amount manual payment recording (QRIS deferred), and a `billing_ok` gate on ANY transition into `backing_up` with an explicit invalidation list and a `billing_unsettled` flag; all gate/payment decisions are single conditional UPDATEs.
- **New capability `billing`** plus **modified `link-management`** (gate + flags), **modified `customer-portal`** (billing entries visible without source URLs), and source URL-edit/deletion protections, delivered as spec deltas on top of `add-photo-backup-portal`.

## Impact

- **New code**: Drive inspection state machine (metadata-only `files.list`, checkpointed, ≤5 pages/invocation + 5-min Cron auto-advance), metering ledger + rate card + quotes + payments tables and APIs, pricing engine (pure function), billing-gate logic in status transitions, admin quote/payment UI, customer billing visibility.
- **External services**: Google Drive API v3 (read-only metadata, admin's OAuth refresh token as a Worker secret); still zero customer bytes hosted. Cron trigger (free plan) auto-advances inspections.
- **Data**: new tables `ledger_entries` (incl. width/height, drive_modified_time, flags), `rate_card` (versioned), `quotes` (draft/issued/paid/void/stale), `payments`; `links` gains `billing_ok`, `billing_unsettled`, and inspection-state fields (`inspection_state`, `lease_owner`, `lease_expires_at`, `pass_started_at`, `next_page_token`, `folder_queue`, `last_completed_inspection_at`, `failed_reason`) via migration.
- **Deferred**: QRIS/automated payment rails, storage-duration billing, customer self-service payments.

## Capabilities

### New Capabilities

- `billing`: Drive metadata inspection (resumable, lease-protected, failure-tolerant), metering ledger with billable-attribute change detection, normative pricing arithmetic, admin-editable versioned rate card, single-active-quote lifecycle with staleness and a re-quote guard, exact-amount payment recording, the `billing_ok` gate with `billing_unsettled` flagging, source URL-edit and deletion protections, customer billing visibility.

### Modified Capabilities

- `link-management` (from `add-photo-backup-portal`, not yet applied): the source status pipeline gates ANY transition into `backing_up` on `billing_ok` (single conditional UPDATE), and admin listing/maintenance gains the billing carve-outs (source URL edits pre-quote only; deletion rejected with billing history); both requirements delta'd; status transitions audit-logged.
- `customer-portal` (from `add-photo-backup-portal`, not yet applied): customers additionally see billing entries for their own sources (title, counts, latest issued quote amount, payment state) without source URLs or admin detail.
