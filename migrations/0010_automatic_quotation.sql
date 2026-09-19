-- add-automatic-quotation: pass completion prices the source itself, so the
-- manual draft→issue handoff stops being part of the normal flow. Hand-written
-- (precedent: 0009_v4_rate_card.sql) because the transition and its audit require
-- reasoning drizzle-kit cannot express.
--
-- (a) Void every open `draft`.
--     `draft` shares the `quotes_one_active_per_source` partial unique index
--     with `issued`, so any draft left behind by the old manual flow would
--     make the automatic `INSERT … 'issued'` violate that index. That INSERT
--     runs inside the pass-completion D1 batch, so the violation would roll
--     back the entire batch — the completed-pass cursor advance included —
--     and the failure would then repeat on every cron tick. Voiding pre-
--     existing drafts frees the index once; the automatic path voids any
--     later recovery draft in its own batch (quotes.ts autoIssueQuote).
--     Drafts were never payable (recordPayment accepts `issued` only) and
--     hold no payment rows, so nothing is lost. Amounts are NOT touched:
--     `amount_idr` and the frozen fixed/items/bytes components of every row
--     — draft or not — stay exactly as issued.
--
-- (b) Add `item_breakdown_json` (nullable text, NOT backfilled).
--     Frozen per-bucket item quantities (photo counts per MP bucket, video
--     counts + billable minutes per resolution tier, videos bound by the byte
--     ceiling, bytes per bracket) written at issue time by every freeze path.
--     Deliberately not backfilled: the quantities must describe the ledger AS
--     PRICED, and for a quote issued before this change that ledger state is
--     gone — a recomputation from today's ledger would be a plausible-looking
--     lie. NULL therefore means "no item-level detail exists", and the panel
--     renders no breakdown for those rows (the existing hasBreakdown() guard
--     precedent for v1-era 0/0/0 component rows).
--
-- `QUOTE_STATUSES` and `quotes_status_check` are untouched: `draft` remains a
-- legal status because the admin recovery endpoint still creates drafts.

-- The temporary transition trigger records the exact affected quote in the
-- same statement as the void. Use the creating admin when available, otherwise
-- the configured admin. With drafts but no accountable actor the NOT NULL/FK
-- constraint fails safely rather than silently losing the required audit.
CREATE TRIGGER automatic_quotation_migration_void_audit
AFTER UPDATE OF status ON quotes
WHEN OLD.status = 'draft' AND NEW.status = 'void'
BEGIN
  INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail)
  VALUES (COALESCE((
      SELECT actor_user_id FROM audit_log
      WHERE action = 'quote.create' AND entity_type = 'quote'
        AND entity_id = CAST(OLD.id AS TEXT) ORDER BY id LIMIT 1
    ), (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1)),
    'quote.void', 'quote', CAST(OLD.id AS TEXT),
    json_object('reason', 'automatic quotation migration retires legacy drafts',
      'migration', '0010_automatic_quotation', 'sourceId', OLD.source_link_id));
END;
--> statement-breakpoint
UPDATE quotes SET status='void' WHERE status='draft';
--> statement-breakpoint
DROP TRIGGER automatic_quotation_migration_void_audit;
--> statement-breakpoint
ALTER TABLE quotes ADD item_breakdown_json text;
