import { sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { auditLog } from "./db/schema";
import type { DB } from "./db";
import type { SessionUser } from "./types";

// No link.delete: links are append-only (migration 0002/0003 no-delete
// triggers); retirement is a status change to cancelled.
export type AuditAction =
  | "user.create"
  | "user.edit"
  | "link.create"
  | "link.edit"
  | "link.status_change"
  // add-billing-and-metering:
  | "inspection.start"
  | "inspection.complete"
  | "inspection.fail"
  | "inspection.paused"
  | "inspection.pause_cleared"
  | "ledger.change"
  | "review.resolve"
  | "rate_card.create"
  | "quote.create"
  | "quote.issue"
  | "quote.void"
  | "quote.stale"
  | "payment.record"
  | "payment.checkout_create"
  | "payment.webhook_unapplied"
  | "payment.session_failed"
  | "payment.session_expired"
  | "gate.set"
  | "gate.clear"
  | "source.url_edit_reset"
  // separate backup add-on:
  | "separate_backup_rate_card.create"
  | "separate_backup.checkout_create"
  | "separate_backup.payment_record"
  | "separate_backup.webhook_unapplied"
  | "separate_backup.session_failed"
  | "separate_backup.session_expired"
  | "separate_backup.complete"
  | "separate_backup.download_request"
  | "separate_backup.download_fulfill"
  | "separate_backup.download_open"
  | "separate_backup.download_expire"
  | "separate_backup.download_cancel"
  | "separate_backup.download_credit_grant";

export type AuditEntityType =
  | "user"
  | "link"
  | "inspection"
  | "ledger_entry"
  | "rate_card"
  | "quote"
  | "payment"
  | "separate_backup_rate_card"
  | "separate_backup";

export interface AuditSpec {
  action: AuditAction;
  entityType: AuditEntityType;
  /** Known target id (edits, status changes). */
  entityId?: number | string;
  /**
   * Use the rowid produced by the immediately preceding INSERT in the same
   * D1 batch (create paths, where the id does not exist yet).
   */
  entityIdFromLastInsert?: boolean;
  /**
   * Only write the audit entry when the immediately preceding statement in
   * the same D1 batch actually changed a row (`changes() > 0`). Prevents
   * false audit events for no-op retries and lost races (e.g. an idempotent
   * auto-advance whose source was concurrently cancelled).
   */
  onlyWhenChanged?: boolean;
  detail: Record<string, unknown>;
}

/** SQL string literal with single quotes doubled (values are server-built). */
function lit(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Builds one append-only audit INSERT for inclusion in a D1 batch. Batches
 * run as a single transaction, so the mutation and its audit entry commit
 * together — or not at all.
 *
 * The conditional variant is emitted as parameter-free SQL (all values are
 * inlined literals generated server-side): drizzle's raw-SQL runner carries
 * no bound statement handle, which D1 batches only accept without params.
 */
export function auditStatement(d: DB, actor: SessionUser, spec: AuditSpec): BatchItem<"sqlite"> {
  if (spec.onlyWhenChanged) {
    const entityId = spec.entityIdFromLastInsert
      ? "CAST(last_insert_rowid() AS TEXT)"
      : lit(String(spec.entityId));
    return d.run(
      sql.raw(`
      INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail)
      SELECT ${actor.id}, ${lit(spec.action)}, ${lit(spec.entityType)}, ${entityId}, ${lit(JSON.stringify(spec.detail))}
      WHERE changes() > 0
    `),
    ) as unknown as BatchItem<"sqlite">;
  }

  return d.insert(auditLog).values({
    actorUserId: actor.id,
    action: spec.action,
    entityType: spec.entityType,
    entityId: spec.entityIdFromLastInsert
      ? sql`CAST(last_insert_rowid() AS TEXT)`
      : String(spec.entityId),
    detail: JSON.stringify(spec.detail),
  }) as unknown as BatchItem<"sqlite">;
}
