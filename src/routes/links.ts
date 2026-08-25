import { Hono } from "hono";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { links, users } from "../db/schema";
import { auditStatement } from "../audit";
import { requireAdmin } from "../middleware/auth";
import { HttpError, NotFoundError, ValidationError } from "../middleware/error";
import type { Env, LinkType, SessionUser, SourceStatus } from "../types";

const linkRoutes = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

const LINK_TYPES: LinkType[] = ["source", "gp_share"];
const SOURCE_STATUSES: SourceStatus[] = ["backing_up", "backed_up", "cancelled"];

function parseType(value: unknown): LinkType {
  if (typeof value !== "string" || !LINK_TYPES.includes(value as LinkType)) {
    throw new ValidationError("type must be one of source, gp_share");
  }
  return value as LinkType;
}

function parseStatus(value: unknown, type: LinkType): SourceStatus {
  if (type !== "source") throw new ValidationError("status applies only to source links");
  if (typeof value !== "string" || !SOURCE_STATUSES.includes(value as SourceStatus)) {
    throw new ValidationError("status must be one of backing_up, backed_up, cancelled");
  }
  return value as SourceStatus;
}

function parseUrl(value: unknown): string {
  if (typeof value !== "string") throw new ValidationError("url is required");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ValidationError("Invalid url");
  }
  if (parsed.protocol !== "https:") throw new ValidationError("url must use https");
  return value;
}

function parseTitle(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) {
    throw new ValidationError("title is required (1..200 chars)");
  }
  return value;
}

function parseNote(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 1000) {
    throw new ValidationError("note must be at most 1000 chars");
  }
  return value;
}

function parseId(value: unknown, label: string): number {
  const id = typeof value === "string" ? Number(value) : value;
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
    throw new ValidationError(`${label} must be a positive integer`);
  }
  return id;
}

async function resolveSourceLink(env: Env, id: number) {
  const row = await db(env).select().from(links).where(eq(links.id, id)).get();
  if (!row) throw new NotFoundError("Source link not found");
  if (row.type !== "source") throw new ValidationError("Referenced link is not a source link");
  return row;
}

async function resolveCustomer(env: Env, id: number) {
  const row = await db(env).select().from(users).where(eq(users.id, id)).get();
  if (!row) throw new NotFoundError("Customer not found");
  if (row.role !== "customer") throw new ValidationError("Link owner must be a customer");
  return row;
}

linkRoutes.use("*", requireAdmin);

/**
 * List source links (the backup pipeline) with status/customer filters.
 * Cancelled sources are hidden by default unless the status filter explicitly
 * selects them (spec: "explicitly filtered for") or include_cancelled is set.
 */
linkRoutes.get("/", async (c) => {
  const statusParam = c.req.query("status");
  const customerParam = c.req.query("customer");
  const includeCancelled = c.req.query("include_cancelled") === "true";
  const limitParam = c.req.query("limit");
  const beforeParam = c.req.query("before");

  // Source-centric list: the primary rows are always source links — the
  // source is the source of truth (spec: "no type filter"). gp_share links
  // only appear nested as a source row's shareLinks.
  const conditions = [eq(links.type, "source")];

  if (statusParam !== undefined && statusParam !== "") {
    if (!SOURCE_STATUSES.includes(statusParam as SourceStatus))
      throw new ValidationError("Invalid status filter");
    conditions.push(eq(links.status, statusParam as SourceStatus));
  } else if (!includeCancelled) {
    // Default list excludes cancelled sources.
    conditions.push(sql`${links.status} <> 'cancelled'`);
  }

  // Customer filter is ownership of source links, pushed into SQL.
  if (customerParam !== undefined && customerParam !== "") {
    const customerId = parseId(customerParam, "customer filter");
    conditions.push(eq(links.customerId, customerId));
  }

  // Cursor pagination (newest first: (created_at, id) descending).
  const PAGE_SIZE = 100;
  let limit = PAGE_SIZE;
  if (limitParam !== undefined && limitParam !== "") {
    const parsed = Number(limitParam);
    if (!Number.isInteger(parsed) || parsed <= 0 || parsed > PAGE_SIZE) {
      throw new ValidationError(`limit must be 1..${PAGE_SIZE}`);
    }
    limit = parsed;
  }
  if (beforeParam !== undefined && beforeParam !== "") {
    // before = "<createdAt>|<id>" of the last row of the current page.
    const [createdAt, idStr] = beforeParam.split("|");
    const id = Number(idStr);
    if (!createdAt || !Number.isInteger(id)) throw new ValidationError("Invalid before cursor");
    conditions.push(
      sql`(${links.createdAt} < ${createdAt} OR (${links.createdAt} = ${createdAt} AND ${links.id} < ${id}))`,
    );
  }

  const rows = await db(c.env)
    .select()
    .from(links)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(links.createdAt), desc(links.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  // Resolve referenced users / links for the page in bounded, chunked
  // IN-lists (D1 caps bound parameters per statement).
  const CHUNK = 50;
  const chunk = <T>(xs: T[]): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK));
    return out;
  };

  const customerIds = [
    ...new Set(page.map((r) => r.customerId).filter((v): v is number => v !== null)),
  ];
  const pageIds = page.map((r) => r.id);

  const customerRows: (typeof users.$inferSelect)[] = [];
  for (const part of chunk(customerIds)) {
    customerRows.push(...(await db(c.env).select().from(users).where(inArray(users.id, part))));
  }
  // gp_share links that reference any page link as their source (reverse direction).
  const shareRows: { id: number; title: string; url: string; sourceLinkId: number | null }[] = [];
  for (const part of chunk(pageIds)) {
    shareRows.push(
      ...(await db(c.env)
        .select({
          id: links.id,
          title: links.title,
          url: links.url,
          sourceLinkId: links.sourceLinkId,
        })
        .from(links)
        .where(and(eq(links.type, "gp_share"), inArray(links.sourceLinkId, part)))),
    );
  }

  const customersById = new Map(customerRows.map((u) => [u.id, u]));
  const sharesBySource = new Map<number, { id: number; title: string; url: string }[]>();
  for (const s of shareRows) {
    const key = s.sourceLinkId!;
    const list = sharesBySource.get(key) ?? [];
    list.push({ id: s.id, title: s.title, url: s.url });
    sharesBySource.set(key, list);
  }

  const result = page.map((row) => ({
    id: row.id,
    type: row.type,
    url: row.url,
    title: row.title,
    note: row.note,
    status: row.status,
    customerId: row.customerId,
    customer: row.customerId
      ? {
          id: row.customerId,
          name: customersById.get(row.customerId)?.name ?? null,
          email: customersById.get(row.customerId)?.email ?? null,
        }
      : null,
    // Source rows list the gp_share links that back them up (spec: traceability).
    shareLinks: sharesBySource.get(row.id) ?? [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));

  const last = page[page.length - 1];
  return c.json({
    links: result,
    nextCursor: hasMore && last ? `${last.createdAt}|${last.id}` : null,
  });
});

/**
 * Create a link. Source links require a customer and start at `backing_up`;
 * creating a `gp_share` traced to a source auto-advances that source
 * `backing_up → backed_up` in the same batch with a `link.status_change`
 * audit row (idempotent — a cancelled source is never resurrected).
 */
linkRoutes.post("/", async (c) => {
  const body = await c.req.json().catch(() => null);
  const type = parseType(body?.type);
  const url = parseUrl(body?.url);

  let customerId: number | null = null;
  let status: SourceStatus | null = null;
  let sourceLinkId: number | null = null;
  let title: string;
  let note: string | null = null;

  if (type === "source") {
    if (body?.customer_id === undefined || body?.customer_id === null) {
      throw new ValidationError("customer_id is required for source links");
    }
    customerId = parseId(body.customer_id, "customer_id");
    await resolveCustomer(c.env, customerId);
    title = parseTitle(body?.title);
    note = parseNote(body?.note);
    status = "backing_up";
  } else {
    if (body?.status !== undefined && body?.status !== null) {
      throw new ValidationError("gp_share links carry no status");
    }
    if (body?.customer_id !== undefined && body?.customer_id !== null) {
      throw new ValidationError("gp_share links do not have an owning customer");
    }
    if (body?.note !== undefined && body?.note !== null && body.note !== "") {
      throw new ValidationError("gp_share links carry no note");
    }
    if (body?.source_link_id === undefined || body?.source_link_id === null) {
      throw new ValidationError("source_link_id is required for gp_share links");
    }
    sourceLinkId = parseId(body.source_link_id, "source_link_id");
    await resolveSourceLink(c.env, sourceLinkId);
    // A share link is just its link: title defaults to the URL.
    title =
      body?.title === undefined || body?.title === null || body?.title === ""
        ? url
        : parseTitle(body?.title);
  }

  const actor = c.get("user")!;
  const d = db(c.env);
  const insert = d
    .insert(links)
    .values({ type, url, title, note, status, customerId, sourceLinkId })
    .returning();

  const statements = [
    insert,
    auditStatement(d, actor, {
      action: "link.create",
      entityType: "link",
      entityIdFromLastInsert: true,
      detail: { type, title, url, customerId, sourceLinkId, status },
    }),
  ];

  // Share completes the backup: advance its source backing_up → backed_up
  // atomically. The status predicate is part of the batched statement itself,
  // so a concurrently-cancelled source can never be resurrected, and the
  // audit row is suppressed when the update matched no row (onlyWhenChanged).
  if (type === "gp_share") {
    statements.push(
      d
        .update(links)
        .set({ status: "backed_up", updatedAt: sql`datetime('now')` })
        .where(and(eq(links.id, sourceLinkId!), eq(links.status, "backing_up"))),
    );
    statements.push(
      auditStatement(d, actor, {
        action: "link.status_change",
        entityType: "link",
        entityId: sourceLinkId!,
        detail: { id: sourceLinkId, status: { from: "backing_up", to: "backed_up" } },
        onlyWhenChanged: true,
      }),
    );
  }

  // No unique constraints on links: any batch failure here is a real error
  // (invariant trigger or engine fault) and must surface as a 500.
  const results = await d.batch(statements as unknown as Parameters<typeof d.batch>[0]);
  const created = results[0];
  const rows = created as unknown as (typeof links.$inferSelect)[];
  const row = rows[0];
  if (!row) throw new HttpError(500, "Internal server error");
  return c.json(row, 201);
});

/** Edit title, note, and URL on source links; status changes are audited. */
linkRoutes.patch("/:id", async (c) => {
  const id = parseId(c.req.param("id"), "link id");
  const existing = await db(c.env).select().from(links).where(eq(links.id, id)).get();
  if (!existing) throw new NotFoundError("Link not found");

  const body = await c.req.json().catch(() => null);
  const updates: Record<string, unknown> = {};
  const detail: Record<string, unknown> = { id };

  if (body?.title !== undefined) {
    const title = parseTitle(body.title);
    // Value-diff first: a no-op PATCH must not rewrite updated_at or audit.
    if (title !== existing.title) {
      updates.title = title;
      detail.title = { from: existing.title, to: title };
    }
  }
  if (body?.note !== undefined) {
    if (existing.type !== "source") throw new ValidationError("note applies only to source links");
    const note = parseNote(body.note);
    if (note !== existing.note) {
      updates.note = note;
      detail.note = { from: existing.note, to: note };
    }
  }
  if (body?.url !== undefined) {
    const url = parseUrl(body.url);
    if (url !== existing.url) {
      updates.url = url;
      detail.url = { from: existing.url, to: url };
    }
  }
  if (body?.customer_id !== undefined) {
    // Source ownership is immutable (spec: a wrong owner requires
    // cancel-and-recreate, not reassignment).
    throw new ValidationError(
      "customer_id cannot be changed; cancel the source and create a new one",
    );
  }
  if (body?.source_link_id !== undefined) {
    // The reference is set at creation and must not change afterward
    // (spec: source-to-share traceability).
    throw new ValidationError("source_link_id cannot be changed; supersede with a new share link");
  }
  if (body?.status !== undefined) {
    if (existing.type !== "source")
      throw new ValidationError("status applies only to source links");
    const status = parseStatus(body.status, existing.type);
    if (status !== existing.status) {
      // A source with backup share links is a completed backup — it cannot
      // be cancelled (its shares are live deliverables). Check before staging
      // the update so the error surfaces regardless of field order.
      if (status === "cancelled") {
        const shares = await db(c.env)
          .select({ id: links.id })
          .from(links)
          .where(and(eq(links.type, "gp_share"), eq(links.sourceLinkId, id)));
        if (shares.length > 0)
          throw new ValidationError(
            "cannot cancel a source that has Google Photos share links; supersede the shares or contact support",
          );
      }
      updates.status = status;
      detail.status = { from: existing.status, to: status };
    }
  }

  if (Object.keys(updates).length === 0) {
    // Either an empty body or every field matched its current value.
    throw new ValidationError("No fields to update");
  }

  const actor = c.get("user")!;
  const d = db(c.env);
  const update = d
    .update(links)
    .set({ ...updates, updatedAt: sql`datetime('now')` })
    .where(eq(links.id, id))
    .returning();
  const statements = [
    auditStatement(d, actor, {
      action: "link.edit",
      entityType: "link",
      entityId: id,
      detail,
      onlyWhenChanged: true,
    }),
  ];
  if (updates.status !== undefined && updates.status !== existing.status) {
    statements.push(
      auditStatement(d, actor, {
        action: "link.status_change",
        entityType: "link",
        entityId: id,
        detail: { id, status: { from: existing.status, to: updates.status } },
        onlyWhenChanged: true,
      }),
    );
  }

  const results = await d.batch([update, ...statements]);
  const updated = results[0];
  const row = updated[0];
  if (!row) throw new NotFoundError("Link not found");
  return c.json(row);
});

export default linkRoutes;
