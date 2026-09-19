-- Review remediation for add-automatic-quotation.
-- Revisions order billable changes even when metered_at and issued_at share a
-- second. Historical amounts/quantities are never recomputed: NULL quote
-- revisions use the migration baseline (0), plus the legacy timestamp check.
ALTER TABLE links ADD ledger_revision integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ledger_entries ADD revision integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE ledger_entries ADD metadata_polled_at text;
--> statement-breakpoint
ALTER TABLE quotes ADD ledger_revision integer;
--> statement-breakpoint
CREATE INDEX ledger_entries_pending_poll ON ledger_entries
  (source_link_id, pending_metadata, metadata_polled_at, id);
--> statement-breakpoint
-- Poll writers compare row revisions read before Drive. Listing writers first
-- fence files.list with the source revision, then snapshot dedupe row revisions
-- under that fence. Attempt-only updates do not advance the content revision.
CREATE TRIGGER ledger_entry_revision
AFTER UPDATE OF file_name, mime, bytes, width, height, duration_ms,
  drive_modified_time, pending_metadata, needs_review, excluded, metered_at
ON ledger_entries
WHEN NEW.file_name IS NOT OLD.file_name OR NEW.mime IS NOT OLD.mime
  OR NEW.bytes IS NOT OLD.bytes OR NEW.width IS NOT OLD.width
  OR NEW.height IS NOT OLD.height OR NEW.duration_ms IS NOT OLD.duration_ms
  OR NEW.drive_modified_time IS NOT OLD.drive_modified_time
  OR NEW.pending_metadata IS NOT OLD.pending_metadata
  OR NEW.needs_review IS NOT OLD.needs_review OR NEW.excluded IS NOT OLD.excluded
  OR NEW.metered_at IS NOT OLD.metered_at
BEGIN
  UPDATE ledger_entries SET revision = OLD.revision + 1 WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER ledger_billable_insert_revision
AFTER INSERT ON ledger_entries
WHEN NEW.pending_metadata = 0 AND NEW.needs_review = 0 AND NEW.excluded = 0
BEGIN
  UPDATE links SET ledger_revision = ledger_revision + 1 WHERE id = NEW.source_link_id;
END;
--> statement-breakpoint
-- Compare membership as well as values: removing a previously billable row
-- changes a price, but excluding a needs_review row does not. Metadata polling
-- and non-billable/flag-only changes never invalidate an unchanged price.
CREATE TRIGGER ledger_billable_update_revision
AFTER UPDATE OF mime, bytes, width, height, duration_ms,
  pending_metadata, needs_review, excluded ON ledger_entries
WHEN (
  (OLD.pending_metadata = 0 AND OLD.needs_review = 0 AND OLD.excluded = 0)
  <> (NEW.pending_metadata = 0 AND NEW.needs_review = 0 AND NEW.excluded = 0)
) OR (
  NEW.pending_metadata = 0 AND NEW.needs_review = 0 AND NEW.excluded = 0
  AND (NEW.mime IS NOT OLD.mime OR NEW.bytes IS NOT OLD.bytes
    OR NEW.width IS NOT OLD.width OR NEW.height IS NOT OLD.height
    OR NEW.duration_ms IS NOT OLD.duration_ms)
)
BEGIN
  UPDATE links SET ledger_revision = ledger_revision + 1 WHERE id = NEW.source_link_id;
END;
--> statement-breakpoint
CREATE TRIGGER ledger_billable_delete_revision
AFTER DELETE ON ledger_entries
WHEN OLD.pending_metadata = 0 AND OLD.needs_review = 0 AND OLD.excluded = 0
BEGIN
  UPDATE links SET ledger_revision = ledger_revision + 1 WHERE id = OLD.source_link_id;
END;
