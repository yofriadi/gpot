import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

export const users = sqliteTable(
  "users",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    email: text("email").notNull(),
    name: text("name").notNull(),
    role: text("role", { enum: ["admin", "customer"] })
      .notNull()
      .default("customer"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    // Google OIDC subject (`sub`) — stable per sign-in GCP project, so accounts
    // stay bound to a Google identity even if the user's email changes.
    // NULL = not yet linked (seeded admin / admin-pre-created customer); bound
    // on first verified Google login (openspec replace-otp-with-google-auth).
    googleSub: text("google_sub"),
  },
  (t) => [
    uniqueIndex("users_email_unique").on(t.email),
    uniqueIndex("users_google_sub_unique").on(t.googleSub),
    check("users_role_check", sql`${t.role} IN ('admin', 'customer')`),
  ],
);

export const links = sqliteTable(
  "links",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    type: text("type", { enum: ["source", "gp_share"] }).notNull(),
    url: text("url").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    // Only meaningful for source links; gp_share links carry no status.
    status: text("status", { enum: ["backing_up", "backed_up", "cancelled"] }),
    // Required for source links: the customer who shared it. Null for gp_share.
    customerId: integer("customer_id").references(() => users.id),
    // gp_share → source traceability (self reference, set on gp_share rows).
    sourceLinkId: integer("source_link_id").references((): AnySQLiteColumn => links.id),
    // --- Billing (add-billing-and-metering) --------------------------------
    // Gate: set only by an accepted payment; cleared by a coverage violation
    // or by a reopen attempt whose payment predates the cancellation
    // (billing spec: "Payment recording and the billing gate").
    billingOk: integer("billing_ok").notNull().default(0),
    // "Billing unsettled": money is or was owed. Set on any post-payment
    // billing_ok clear; cleared only by an accepted payment.
    billingUnsettled: integer("billing_unsettled").notNull().default(0),
    // Monotonic billable-content revision, advanced by ledger triggers. Unlike
    // timestamps this orders changes made in the same second as an issue/payment.
    ledgerRevision: integer("ledger_revision").notNull().default(0),
    // When the source was last cancelled (the reopen billing discriminator).
    cancelledAt: text("cancelled_at"),
    // --- Drive inspection state machine (leased, resumable) ----------------
    inspectionState: text("inspection_state", { enum: ["idle", "running", "failed"] })
      .notNull()
      .default("idle"),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: text("lease_expires_at"),
    passStartedAt: text("pass_started_at"),
    nextPageToken: text("next_page_token"),
    // BFS folder queue, JSON array of folder ids.
    folderQueue: text("folder_queue"),
    // Progress summary: folders fully listed in the current/last pass.
    foldersWalked: integer("folders_walked").notNull().default(0),
    // Completed-pass cursor: on completion set to pass_started_at (NOT the
    // completion time); incremental passes list modifiedTime > cursor.
    lastCompletedInspectionAt: text("last_completed_inspection_at"),
    failedReason: text("failed_reason"),
    // --- Separate backup archive & broken-link recovery (source links only) -
    // Timestamp when admin confirmed this source is archived in separate storage.
    archivedAt: text("archived_at"),
    // Timestamp & optional note when customer flagged a broken Google Photos link.
    // Automatically cleared when admin replaces/adds a gp_share link or dismisses.
    brokenLinkReportedAt: text("broken_link_reported_at"),
    brokenLinkReportNote: text("broken_link_report_note"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (t) => [
    check("links_type_check", sql`${t.type} IN ('source', 'gp_share')`),
    check("links_url_https_check", sql`${t.url} LIKE 'https://%'`),
    check(
      "links_status_values_check",
      sql`${t.status} IS NULL OR ${t.status} IN ('backing_up', 'backed_up', 'cancelled')`,
    ),
    // status only on source links
    check("links_status_source_only_check", sql`${t.type} = 'source' OR ${t.status} IS NULL`),
    // customer_id required exactly on source links
    check(
      "links_customer_source_check",
      sql`(${t.type} = 'source' AND ${t.customerId} IS NOT NULL) OR (${t.type} = 'gp_share' AND ${t.customerId} IS NULL)`,
    ),
    // source_link_id is required exactly on gp_share links
    check(
      "links_source_ref_share_only_check",
      sql`(${t.type} = 'gp_share' AND ${t.sourceLinkId} IS NOT NULL) OR (${t.type} = 'source' AND ${t.sourceLinkId} IS NULL)`,
    ),
    // Inspection state machine values (kept in the drizzle schema so the
    // constraint survives any future table rebuild; migration 0004 also adds
    // it as a column-level CHECK on the existing table).
    check(
      "links_inspection_state_check",
      sql`${t.inspectionState} IN ('idle', 'running', 'failed')`,
    ),
    check(
      "links_source_ops_only_check",
      sql`${t.type} = 'source' OR (${t.archivedAt} IS NULL AND ${t.brokenLinkReportedAt} IS NULL AND ${t.brokenLinkReportNote} IS NULL)`,
    ),
    check(
      "links_broken_note_requires_report_check",
      sql`${t.brokenLinkReportNote} IS NULL OR ${t.brokenLinkReportedAt} IS NOT NULL`,
    ),
    index("links_broken_reports")
      .on(t.brokenLinkReportedAt, t.id)
      .where(sql`type = 'source' AND broken_link_reported_at IS NOT NULL`),
  ],
);

export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  actorUserId: integer("actor_user_id")
    .notNull()
    .references(() => users.id),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  detail: text("detail"), // JSON text
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
}, (t) => [
  // Latest-row lookups by (entity_type, entity_id, action) — inspection fail
  // markers (cron load, every tick), quote.void/quote.issue detail reads
  // (auto-issue batches, billing panel). The trailing id serves
  // ORDER BY id DESC LIMIT 1 as an index-ordered seek instead of a scan of
  // this append-only table.
  index("audit_log_entity").on(t.entityType, t.entityId, t.action, t.id),
]);

export type UserRow = typeof users.$inferSelect;
export type LinkRow = typeof links.$inferSelect;

/**
 * Metering ledger: one row per inspected file per source (insert-only except
 * named update exceptions — pending_metadata re-polls, needs_review
 * resolutions, and changed files per drive_modified_time). width/height/
 * duration_ms are the pricing source of truth; megapixels are derived, never
 * stored. Flags are separate 0/1 columns so SQL can filter billable rows.
 */
export const ledgerEntries = sqliteTable(
  "ledger_entries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    sourceLinkId: integer("source_link_id")
      .notNull()
      .references(() => links.id),
    driveFileId: text("drive_file_id").notNull(),
    fileName: text("file_name").notNull(),
    mime: text("mime").notNull(),
    bytes: integer("bytes"),
    width: integer("width"),
    height: integer("height"),
    durationMs: integer("duration_ms"),
    driveModifiedTime: text("drive_modified_time").notNull(),
    pendingMetadata: integer("pending_metadata").notNull().default(0),
    needsReview: integer("needs_review").notNull().default(0),
    excluded: integer("excluded").notNull().default(0),
    meteredAt: text("metered_at").notNull(),
    // Optimistic writer fence; polling attempts alone do not change this revision.
    // Migration 0011's revision triggers must be restored after any table rebuild.
    revision: integer("revision").notNull().default(0),
    // Oldest-attempt-first polling prevents unresolved rows monopolizing the page.
    metadataPolledAt: text("metadata_polled_at"),
  },
  (t) => [
    // One entry per file per source (billing spec: metering ledger).
    uniqueIndex("ledger_entries_source_file_unique").on(t.sourceLinkId, t.driveFileId),
    index("ledger_entries_pending_poll").on(t.sourceLinkId, t.pendingMetadata, t.metadataPolledAt, t.id),
  ],
);

/**
 * Versioned rate card (IDR integer unit prices). Edits create a new version;
 * previous versions are retained read-only and quotes pin the version used.
 *
 * Single flat per-GB model:
 *  - per_gb_idr: IDR per decimal GB (10⁹ bytes) of billable photos and videos
 *  - min_order_idr: minimum payment amount when paying online (0 disables the minimum)
 */
export const rateCards = sqliteTable("rate_cards", {
  version: integer("version").primaryKey({ autoIncrement: true }),
  perGbIdr: integer("per_gb_idr").notNull(),
  minOrderIdr: integer("min_order_idr").notNull().default(0),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

export const QUOTE_STATUSES = ["draft", "issued", "paid", "void", "stale"] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

/**
 * Quotes: at most one ACTIVE (draft|issued) quote per source — enforced by
 * the partial unique index. `stale` is NOT active. The latest issued quote
 * is the greatest issued_at among non-void statuses; paid_at equals the
 * accepted payment's recorded_at.
 */
export const quotes = sqliteTable(
  "quotes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    sourceLinkId: integer("source_link_id")
      .notNull()
      .references(() => links.id),
    rateCardVersion: integer("rate_card_version")
      .notNull()
      .references(() => rateCards.version),
    photoCount: integer("photo_count").notNull(),
    videoCount: integer("video_count").notNull(),
    bytes: integer("bytes").notNull(),
    amountIdr: integer("amount_idr").notNull(),
    // Component breakdown (add-byte-based-pricing): amount_idr = fixed +
    // items + bytes, frozen at issue. amount_idr remains authoritative for
    // payment matching (exact-amount); the components are stored so issued
    // quotes are self-contained and auditable, and the panel can show the
    // split. Existing (v1-era) rows default to 0/0/0 — their amount_idr is
    // never recomputed.
    fixedFeeIdr: integer("fixed_fee_idr").notNull().default(0),
    itemsIdr: integer("items_idr").notNull().default(0),
    bytesIdr: integer("bytes_idr").notNull().default(0),
    status: text("status", { enum: QUOTE_STATUSES }).notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    issuedAt: text("issued_at"),
    paidAt: text("paid_at"),
    // Precondition overrides granted at creation (JSON array of override
    // names); persisted so issuing the draft honors them without replaying
    // the audit log.
    overrides: text("overrides"),
    // Frozen per-bucket item quantities (JSON, shape `QuoteItemBreakdown` in
    // src/billing/pricing.ts) written by every freeze path at issue time.
    // Append-only rate cards freeze PRICES, not QUANTITIES, so without this
    // an issued quote's items_idr/bytes_idr cannot be re-explained once the
    // ledger moves on. NULL on rows issued before add-automatic-quotation —
    // those quotes have no item-level detail and can never acquire one.
    itemBreakdownJson: text("item_breakdown_json"),
    // Billable-content revision frozen with the amount. NULL is historical:
    // issue-time coverage cannot be reconstructed from today's ledger.
    ledgerRevision: integer("ledger_revision"),
  },
  (t) => [
    check("quotes_status_check", sql`${t.status} IN ('draft', 'issued', 'paid', 'void', 'stale')`),
    // Single active quote per source (draft or issued). ACTIVE means "draft
    // or issued" everywhere in this codebase: the automatic issue path VOIDS
    // an open recovery draft in the same batch rather than colliding with
    // this index (a collision would roll back the whole completion batch,
    // including the completed-pass cursor advance).
    uniqueIndex("quotes_one_active_per_source")
      .on(t.sourceLinkId)
      .where(sql`status IN ('draft', 'issued')`),
    // Every status-resolved lookup: paid-coverage and stale checks in the
    // invalidation batches, void-prior captures, the admin link list, the
    // billing panel, and the customer entries poll. Without it these can
    // only use the partial unique index (draft/issued) or scan.
    index("quotes_source_status").on(t.sourceLinkId, t.status),
  ],
);

/** Payments: v1 recorded manually by the admin, exact quote amount only. */
export const payments = sqliteTable("payments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  quoteId: integer("quote_id")
    .notNull()
    .references(() => quotes.id),
  amountIdr: integer("amount_idr").notNull(),
  note: text("note"), // e.g. QRIS transfer reference
  recordedBy: integer("recorded_by")
    .notNull()
    .references(() => users.id),
  recordedAt: text("recorded_at")
    .notNull()
    .default(sql`(datetime('now'))`),
}, (t) => [
  // paidCoverageSql's inner MAX(p.id) per quote runs inside EVERY ledger-write
  // invalidation batch (listing flush, poll flush, completion); the panel
  // joins by quote_id too. (quote_id, id) makes both a seek instead of a
  // payments scan that grows with total historical payments.
  index("payments_quote").on(t.quoteId, t.id),
]);

export const PAYMENT_SESSION_STATUSES = [
  "pending",
  "completed",
  "completed_unapplied",
  "failed",
  "expired",
] as const;
export type PaymentSessionStatus = (typeof PAYMENT_SESSION_STATUSES)[number];

/**
 * Online payment checkout sessions (SumoPod Managed Payment).
 * Each row tracks one hosted payment link created for a specific issued quote.
 * Unexpired pending sessions are reused on repeat Pay clicks; webhooks settle
 * the quote atomically and transition the session to `completed` (or
 * `completed_unapplied` if the quote became unpayable before settlement).
 */
export const paymentSessions = sqliteTable(
  "payment_sessions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    quoteId: integer("quote_id")
      .notNull()
      .references(() => quotes.id),
    sourceLinkId: integer("source_link_id")
      .notNull()
      .references(() => links.id),
    customerId: integer("customer_id")
      .notNull()
      .references(() => users.id),
    provider: text("provider").notNull().default("sumopod"),
    providerPaymentId: text("provider_payment_id").notNull(),
    orderId: text("order_id").notNull(),
    amountIdr: integer("amount_idr").notNull(),
    feeIdr: integer("fee_idr"),
    netAmountIdr: integer("net_amount_idr"),
    paymentMethod: text("payment_method"),
    paymentLinkUrl: text("payment_link_url").notNull(),
    status: text("status", { enum: PAYMENT_SESSION_STATUSES }).notNull().default("pending"),
    expiresAt: text("expires_at").notNull(),
    paidAt: text("paid_at"),
    settledAt: text("settled_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (t) => [
    check(
      "payment_sessions_status_check",
      sql`${t.status} IN ('pending', 'completed', 'completed_unapplied', 'failed', 'expired')`,
    ),
    check("payment_sessions_url_https_check", sql`${t.paymentLinkUrl} LIKE 'https://%'`),
    uniqueIndex("payment_sessions_provider_payment_unique").on(t.provider, t.providerPaymentId),
    uniqueIndex("payment_sessions_order_id_unique").on(t.orderId),
    index("payment_sessions_quote_status").on(t.quoteId, t.status, t.expiresAt),
    index("payment_sessions_source").on(t.sourceLinkId, t.id),
  ],
);

export type LedgerEntryRow = typeof ledgerEntries.$inferSelect;
export type RateCardRow = typeof rateCards.$inferSelect;
export type QuoteRow = typeof quotes.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type PaymentSessionRow = typeof paymentSessions.$inferSelect;

export const UPLOAD_PROGRESS_STATUSES = [
  "running",
  "completed",
  "partial",
  "failed",
  "cancelled",
] as const;
export type UploadProgressStatus = (typeof UPLOAD_PROGRESS_STATUSES)[number];

/**
 * Latest live upload progress snapshot per source link, pushed by the local
 * `lumen-cli` wrapper while an operator backs up a paid album. One row per
 * source (upserted in place), cleared when a `gp_share` link is delivered.
 */
export const uploadProgress = sqliteTable(
  "upload_progress",
  {
    sourceLinkId: integer("source_link_id")
      .primaryKey()
      .references(() => links.id),
    runId: text("run_id").notNull(),
    status: text("status", { enum: UPLOAD_PROGRESS_STATUSES }).notNull().default("running"),
    totalItems: integer("total_items").notNull().default(0),
    completedItems: integer("completed_items").notNull().default(0),
    uploadedItems: integer("uploaded_items").notNull().default(0),
    skippedItems: integer("skipped_items").notNull().default(0),
    failedItems: integer("failed_items").notNull().default(0),
    totalBytes: integer("total_bytes").notNull().default(0),
    completedBytes: integer("completed_bytes").notNull().default(0),
    uploadedBytes: integer("uploaded_bytes").notNull().default(0),
    bytesPerSec: integer("bytes_per_sec"),
    etaSeconds: integer("eta_seconds"),
    startedAt: text("started_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    check(
      "upload_progress_status_check",
      sql`${t.status} IN ('running', 'completed', 'partial', 'failed', 'cancelled')`,
    ),
    check(
      "upload_progress_non_negative_check",
      sql`${t.totalItems} >= 0 AND ${t.completedItems} >= 0 AND ${t.uploadedItems} >= 0 AND ${t.skippedItems} >= 0 AND ${t.failedItems} >= 0 AND ${t.totalBytes} >= 0 AND ${t.completedBytes} >= 0 AND ${t.uploadedBytes} >= 0 AND (${t.bytesPerSec} IS NULL OR ${t.bytesPerSec} >= 0) AND (${t.etaSeconds} IS NULL OR ${t.etaSeconds} >= 0)`,
    ),
  ],
);

export type UploadProgressRow = typeof uploadProgress.$inferSelect;
