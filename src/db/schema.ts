import { sql } from "drizzle-orm";
import {
  check,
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
    note: text("note"),
    // Only meaningful for source links; gp_share links carry no status.
    status: text("status", { enum: ["backing_up", "backed_up", "cancelled"] }),
    // Required for source links: the customer who shared it. Null for gp_share.
    customerId: integer("customer_id").references(() => users.id),
    // gp_share → source traceability (self reference, set on gp_share rows).
    sourceLinkId: integer("source_link_id").references((): AnySQLiteColumn => links.id),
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
});

export type UserRow = typeof users.$inferSelect;
export type LinkRow = typeof links.$inferSelect;
