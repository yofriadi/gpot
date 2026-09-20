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
  },
  (t) => [
    uniqueIndex("users_email_unique").on(t.email),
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
 * Resolution multipliers are fixed by the pricing spec (×1 / ×1.5 / ×2) and are
 * not a column; every price knob, including the bytes-bracket upper bounds, is a
 * rate-card column so a price-card tune never requires an engine change.
 *
 * Pricing v2 knobs (add-byte-based-pricing) — monetary knobs default 0:
 *  - fixed_job_fee_idr: 0 = no fixed fee (per-job handling charge).
 *  - video_ceiling_per_gb_idr: 0 = uncapped duration charge (per-video
 *    byte ceiling rate, Rp per GB).
 *  - bytes_free_gb: free band before the bytes brackets start (GB).
 *  - bytes_bracket_1..3_gb: upper bounds (GB) of the first three bytes
 *    brackets; the fourth is unbounded. Default 30 / 100 / 400.
 *  - bytes_rate_1..4_idr: per-GB rates for (free,b1] / (b1,b2] /
 *    (b2,b3] / (b3,∞) GB; a 0 rate makes the bracket free.
 */
export const rateCards = sqliteTable("rate_cards", {
  version: integer("version").primaryKey({ autoIncrement: true }),
  photoBucket1Idr: integer("photo_bucket_1_idr").notNull(), // photos (0,12] MP
  photoBucket2Idr: integer("photo_bucket_2_idr").notNull(), // photos (12,50] MP
  photoBucket3Idr: integer("photo_bucket_3_idr").notNull(), // photos (50,∞) MP
  videoPerMinuteIdr: integer("video_per_minute_idr").notNull(),
  fixedJobFeeIdr: integer("fixed_job_fee_idr").notNull().default(0),
  videoCeilingPerGbIdr: integer("video_ceiling_per_gb_idr").notNull().default(0),
  bytesFreeGb: integer("bytes_free_gb").notNull().default(0),
  bytesBracket1Gb: integer("bytes_bracket_1_gb").notNull().default(30),
  bytesBracket2Gb: integer("bytes_bracket_2_gb").notNull().default(100),
  bytesBracket3Gb: integer("bytes_bracket_3_gb").notNull().default(400),
  bytesRate1Idr: integer("bytes_rate_1_idr").notNull().default(0),
  bytesRate2Idr: integer("bytes_rate_2_idr").notNull().default(0),
  bytesRate3Idr: integer("bytes_rate_3_idr").notNull().default(0),
  bytesRate4Idr: integer("bytes_rate_4_idr").notNull().default(0),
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

export type LedgerEntryRow = typeof ledgerEntries.$inferSelect;
export type RateCardRow = typeof rateCards.$inferSelect;
export type QuoteRow = typeof quotes.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;

/**
 * Login codes (add-email-code-login): one active code per email — `email` is
 * the PK, so a new request atomically replaces the row (the prior code stops
 * verifying). Timestamps are epoch-ms integers, not the text datetimes used
 * elsewhere: every comparison here (throttle windows, expiry, attempt guard)
 * is integer arithmetic inside a single atomic statement, and SQLite's
 * second-granularity datetime('now') would blur the 60s resend boundary.
 * code_hash = SHA-256(salt || code) — the plaintext is never stored
 * (spec: code storage and secrecy).
 */
export const loginCodes = sqliteTable("login_codes", {
  email: text("email").primaryKey(),
  codeHash: text("code_hash").notNull(),
  salt: text("salt").notNull(),
  attempts: integer("attempts").notNull().default(0),
  expiresAt: integer("expires_at").notNull(),
  sentAt: integer("sent_at").notNull(),
  windowStartedAt: integer("window_started_at").notNull(),
  windowCount: integer("window_count").notNull().default(0),
  dailyStartedAt: integer("daily_started_at").notNull(),
  dailyCount: integer("daily_count").notNull().default(0),
});

/**
 * TEST-transport send record (add-email-code-login): written only by the
 * test email transport (EMAIL_TRANSPORT=test) so the suite can read what the
 * user would have received from the shared D1. Empty forever in production.
 */
export const loginCodeSends = sqliteTable(
  "login_code_sends",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    email: text("email").notNull(),
    code: text("code").notNull(),
    sentAt: integer("sent_at").notNull(),
  },
  (t) => [index("login_code_sends_email_idx").on(t.email)],
);
