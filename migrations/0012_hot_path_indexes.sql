-- Hot-path index remediation for add-automatic-quotation (code review F1).
-- The automatic flow added correlated lookups on audit_log, quotes, and
-- payments but no supporting index; those tables only had their PKs (plus the
-- partial quotes_one_active_per_source on draft/issued). Every cron tick paid
-- a full audit_log scan for the fail-marker subquery, auto-issue batches and
-- every ledger-write invalidation batch scanned quotes/payments
-- (paidCoverageSql's inner MAX(p.id) per quote), and the admin list / panel /
-- customer 30s poll scanned quotes — all metered by D1 as rows-read and
-- unbounded on append-only tables. Generated via drizzle-kit after declaring
-- the indexes in schema.ts.
CREATE INDEX `audit_log_entity` ON `audit_log` (`entity_type`,`entity_id`,`action`,`id`);--> statement-breakpoint
CREATE INDEX `payments_quote` ON `payments` (`quote_id`,`id`);--> statement-breakpoint
CREATE INDEX `quotes_source_status` ON `quotes` (`source_link_id`,`status`);