import { Hono } from "hono";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "../db";
import {
  ledgerEntries,
  links,
  quotes,
  uploadProgress,
  users,
  type LinkRow,
} from "../db/schema";
import { auditStatement } from "../audit";
import { setSourceArchivedState } from "../archive";
import { stamp } from "../billing/inspection";
import { deriveQuotationState, type QuotationState } from "../billing/quotation-state";
import { holdBoundIso } from "../billing/quotes";
import { requireAdmin } from "../middleware/auth";
import { ConflictError, HttpError, NotFoundError, readJsonBody, ValidationError } from "../middleware/error";
import type { Env, LinkType, SessionUser, SourceStatus } from "../types";
import { kickSourceInspectionInBackground } from "./inspection";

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

function parseDescription(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 1000) {
    throw new ValidationError("description must be at most 1000 chars");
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
 * List source links (the backup pipeline) with status/customer filters. The
 * default list excludes cancelled sources; the admin UI always passes
 * `include_cancelled=true` so cancelled sources retire in-place (the
 * link-management delta), and `?status=cancelled` selects them explicitly.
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
        .where(and(eq(links.type, "gp_share"), inArray(links.sourceLinkId, part)))
        .orderBy(desc(links.id))),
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

  // Derived quotation state per source row, mirroring sourceBillingPanel.
  // Count both pending and billable entries: a missing quote does not mean
  // there is nothing to bill. Reads are chunked like the lookups above.
  const sourceRows = page.filter((r) => r.type === "source");
  const sourceIds = sourceRows.map((r) => r.id);
  const quoteRows: { sourceLinkId: number; id: number; status: string }[] = [];
  for (const part of chunk(sourceIds)) {
    quoteRows.push(
      ...(await db(c.env)
        .select({ sourceLinkId: quotes.sourceLinkId, id: quotes.id, status: quotes.status })
        .from(quotes)
        .where(and(
          inArray(quotes.sourceLinkId, part),
          ne(quotes.status, "void"),
          ne(quotes.status, "draft"),
          sql`${quotes.issuedAt} IS NOT NULL`,
        ))),
    );
  }
  const ledgerRows: { sourceLinkId: number; pending: number; needsReview: number; billable: number }[] = [];
  for (const part of chunk(sourceIds)) {
    ledgerRows.push(
      ...(await db(c.env)
        .select({
          sourceLinkId: ledgerEntries.sourceLinkId,
          pending: sql<number>`sum(case when ${ledgerEntries.pendingMetadata} = 1 then 1 else 0 end)`,
          needsReview: sql<number>`sum(case when ${ledgerEntries.needsReview} = 1 then 1 else 0 end)`,
          billable: sql<number>`sum(case when ${ledgerEntries.pendingMetadata} = 0 and ${ledgerEntries.needsReview} = 0 and ${ledgerEntries.excluded} = 0 then 1 else 0 end)`,
        })
        .from(ledgerEntries)
        .where(inArray(ledgerEntries.sourceLinkId, part))
        .groupBy(ledgerEntries.sourceLinkId)),
    );
  }
  const ledgerBySource = new Map(ledgerRows.map((r) => [r.sourceLinkId, r]));
  const activeIssuedBySource = new Set<number>();
  const latestNonVoidBySource = new Map<number, { id: number; status: string }>();
  for (const q of quoteRows) {
    if (q.status === "issued") activeIssuedBySource.add(q.sourceLinkId);
    const cur = latestNonVoidBySource.get(q.sourceLinkId);
    if (!cur || q.id > cur.id)
      latestNonVoidBySource.set(q.sourceLinkId, { id: q.id, status: q.status });
  }
  // Shared display precedence; recovery drafts are internal state.
  const quotationBySource = new Map<number, QuotationState | null>();
  for (const source of sourceRows) {
    const id = source.id;
    const summary = ledgerBySource.get(id);
    const pending = Number(summary?.pending ?? 0);
    const needsReview = Number(summary?.needsReview ?? 0);
    const billable = Number(summary?.billable ?? 0);
    const latest = latestNonVoidBySource.get(id) ?? null;
    quotationBySource.set(
      id,
      deriveQuotationState({
        sourceStatus: source.status ?? "backing_up",
        billingOk: source.billingOk === 1,
        billingUnsettled: source.billingUnsettled === 1,
        hasCompletedInspection: source.lastCompletedInspectionAt !== null,
        activeIssued: activeIssuedBySource.has(id),
        latestStatus: latest?.status ?? null,
        pending,
        needsReview,
        billable,
      }),
    );
  }

  const result = page.map((row) => ({
    id: row.id,
    type: row.type,
    url: row.url,
    title: row.title,
    description: row.description,
    status: row.status,
    customerId: row.customerId,
    customer: row.customerId
      ? {
          id: row.customerId,
          name: customersById.get(row.customerId)?.name ?? null,
          email: customersById.get(row.customerId)?.email ?? null,
        }
      : null,
    // Billing & inspection flags surfaced in the admin link list
    // (add-billing-and-metering): gate-blocked / unsettled indicators and
    // inspection state drive the per-row badges and actions.
    billingOk: row.billingOk === 1,
    billingUnsettled: row.billingUnsettled === 1,
    inspectionState: row.inspectionState,
    failedReason: row.failedReason,
    lastCompletedInspectionAt: row.lastCompletedInspectionAt,
    // Derived automatic-quotation state (add-automatic-quotation, task 6.6);
    // null for gp_share rows and never-inspected sources.
    quotationState: row.type === "source" ? (quotationBySource.get(row.id) ?? null) : null,
    pendingCount: row.type === "source" ? Number(ledgerBySource.get(row.id)?.pending ?? 0) : 0,
    needsReviewCount: row.type === "source" ? Number(ledgerBySource.get(row.id)?.needsReview ?? 0) : 0,
    holdBound:
      row.type === "source" && quotationBySource.get(row.id) === "holding"
        ? holdBoundIso(row.lastCompletedInspectionAt)
        : null,
    archivedAt: row.type === "source" ? row.archivedAt : null,
    brokenLinkReportedAt: row.type === "source" ? row.brokenLinkReportedAt : null,
    brokenLinkReportNote: row.type === "source" ? row.brokenLinkReportNote : null,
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
 * Lists all active customer broken-link reports globally (oldest first, FIFO)
 * so operators can prioritize re-uploads from separate backup regardless of
 * pagination or filters on the main links table.
 */
linkRoutes.get("/broken-reports", async (c) => {
  const d = db(c.env);
  const rows = await d
    .select({
      id: links.id,
      title: links.title,
      customerId: links.customerId,
      brokenLinkReportedAt: links.brokenLinkReportedAt,
      brokenLinkReportNote: links.brokenLinkReportNote,
    })
    .from(links)
    .where(
      and(
        eq(links.type, "source"),
        ne(links.status, "cancelled"),
        sql`${links.brokenLinkReportedAt} IS NOT NULL`,
      ),
    )
    .orderBy(asc(links.brokenLinkReportedAt), asc(links.id));

  if (rows.length === 0) return c.json({ reports: [] });

  const CHUNK = 50;
  const customerIds = [
    ...new Set(rows.map((r) => r.customerId).filter((v): v is number => v !== null)),
  ];
  const sourceIds = rows.map((r) => r.id);

  const customerRows: { id: number; name: string; email: string }[] = [];
  for (let i = 0; i < customerIds.length; i += CHUNK) {
    customerRows.push(
      ...(await d
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(inArray(users.id, customerIds.slice(i, i + CHUNK)))),
    );
  }
  const shareRows: { id: number; url: string; sourceLinkId: number | null }[] = [];
  for (let i = 0; i < sourceIds.length; i += CHUNK) {
    shareRows.push(
      ...(await d
        .select({ id: links.id, url: links.url, sourceLinkId: links.sourceLinkId })
        .from(links)
        .where(
          and(eq(links.type, "gp_share"), inArray(links.sourceLinkId, sourceIds.slice(i, i + CHUNK))),
        )
        .orderBy(desc(links.id))),
    );
  }

  const customersById = new Map(customerRows.map((u) => [u.id, u]));
  const primaryShareBySource = new Map<number, { id: number; url: string }>();
  for (const s of shareRows) {
    if (s.sourceLinkId !== null && !primaryShareBySource.has(s.sourceLinkId)) {
      primaryShareBySource.set(s.sourceLinkId, { id: s.id, url: s.url });
    }
  }

  return c.json({
    reports: rows.map((r) => {
      const cust = r.customerId !== null ? customersById.get(r.customerId) : undefined;
      return {
        sourceLinkId: r.id,
        sourceTitle: r.title,
        customerId: r.customerId,
        customerName: cust?.name ?? null,
        customerEmail: cust?.email ?? null,
        reportedAt: r.brokenLinkReportedAt!,
        note: r.brokenLinkReportNote,
        primaryShareLink: primaryShareBySource.get(r.id) ?? null,
      };
    }),
  });
});

/** Marks or unmarks a source as archived in separate backup storage. */
linkRoutes.post("/:id/archive", async (c) => {
  const id = parseId(c.req.param("id"), "link id");
  const body = await readJsonBody(c);
  let archived = true;
  if (body?.archived !== undefined) {
    if (typeof body.archived !== "boolean") {
      throw new ValidationError("archived must be a boolean");
    }
    archived = body.archived;
  }

  const updated = await setSourceArchivedState(c.env, {
    sourceId: id,
    archived,
    actor: c.get("user")!,
    via: "admin",
  });
  return c.json(updated);
});

/** Dismisses/resolves an active broken-link report without replacing the share URL. */
linkRoutes.post("/:id/resolve-broken-report", async (c) => {
  const id = parseId(c.req.param("id"), "link id");
  const source = await resolveSourceLink(c.env, id);
  if (source.brokenLinkReportedAt === null) {
    throw new ConflictError("No active broken link report for this source");
  }
  const body = await readJsonBody(c);
  let note: string | null = null;
  if (body?.note !== undefined && body?.note !== null && body.note !== "") {
    if (typeof body.note !== "string") {
      throw new ValidationError("note must be a string");
    }
    const trimmed = body.note.trim();
    if (trimmed.length > 500) {
      throw new ValidationError("note must be at most 500 chars");
    }
    note = trimmed.length > 0 ? trimmed : null;
  }

  const actor = c.get("user")!;
  const d = db(c.env);
  const update = d
    .update(links)
    .set({
      brokenLinkReportedAt: null,
      brokenLinkReportNote: null,
      updatedAt: sql`datetime('now')`,
    })
    .where(
      and(
        eq(links.id, id),
        eq(links.type, "source"),
        sql`${links.brokenLinkReportedAt} IS NOT NULL`,
      ),
    )
    .returning({ id: links.id });
  const audit = auditStatement(d, actor, {
    action: "link.broken_report_resolve",
    entityType: "link",
    entityId: id,
    detail: { id, reason: "admin_dismissed", note },
    onlyWhenChanged: true,
  });

  const results = await d.batch([update, audit]);
  const updated = (results[0] as unknown as { id: number }[])[0];
  if (!updated) {
    throw new ConflictError("No active broken link report for this source");
  }
  return c.json({ id, resolved: true });
});

/**
 * Create a link. Source links require a customer and start at `backing_up`;
 * creating a `gp_share` traced to a source auto-advances that source
 * `backing_up → backed_up` in the same batch with a `link.status_change`
 * audit row (idempotent — a cancelled source is never resurrected).
 */
linkRoutes.post("/", async (c) => {
  const body = await readJsonBody(c);
  const type = parseType(body?.type);
  const url = parseUrl(body?.url);

  let customerId: number | null = null;
  let status: SourceStatus | null = null;
  let sourceLinkId: number | null = null;
  let title: string;
  let description: string | null = null;

  if (type === "source") {
    if (body?.customer_id === undefined || body?.customer_id === null) {
      throw new ValidationError("customer_id is required for source links");
    }
    customerId = parseId(body.customer_id, "customer_id");
    await resolveCustomer(c.env, customerId);
    title = parseTitle(body?.title);
    description = parseDescription(body?.description);
    status = "backing_up";
  } else {
    if (body?.status !== undefined && body?.status !== null) {
      throw new ValidationError("gp_share links carry no status");
    }
    if (body?.customer_id !== undefined && body?.customer_id !== null) {
      throw new ValidationError("gp_share links do not have an owning customer");
    }
    if (body?.description !== undefined && body?.description !== null && body.description !== "") {
      throw new ValidationError("gp_share links carry no description");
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
    .values({ type, url, title, description, status, customerId, sourceLinkId })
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
    // Delivering a new Google Photos share link also resolves any pending broken-link report.
    statements.push(
      d
        .update(links)
        .set({
          brokenLinkReportedAt: null,
          brokenLinkReportNote: null,
          updatedAt: sql`datetime('now')`,
        })
        .where(
          and(
            eq(links.id, sourceLinkId!),
            sql`${links.brokenLinkReportedAt} IS NOT NULL`,
          ),
        ),
      auditStatement(d, actor, {
        action: "link.broken_report_resolve",
        entityType: "link",
        entityId: sourceLinkId!,
        detail: { id: sourceLinkId, reason: "new_share_link" },
        onlyWhenChanged: true,
      }),
    );
    // Delivering a share link completes the upload; clear any transient progress row.
    statements.push(d.delete(uploadProgress).where(eq(uploadProgress.sourceLinkId, sourceLinkId!)));
  }

  // No unique constraints on links: any batch failure here is a real error
  // (invariant trigger or engine fault) and must surface as a 500.
  const results = await d.batch(statements as unknown as Parameters<typeof d.batch>[0]);
  const created = results[0];
  const rows = created as unknown as (typeof links.$inferSelect)[];
  const row = rows[0];
  if (!row) throw new HttpError(500, "Internal server error");

  // Share-triggered first-pass kick (design D2/D3): recording the backup share is
  // when an admin-created source becomes inspectable, so start its first pass
  // in the background. The guard inside makes this a no-op for a source that is
  // already running, failed, inspected, or cancelled, and the response returned
  // below is never delayed by — or made to fail because of — Drive work.
  if (type === "gp_share" && sourceLinkId !== null) {
    kickSourceInspectionInBackground(c, sourceLinkId, "share");
  }

  return c.json(row, 201);
});

/**
 * Source URL edit protection (billing spec: "Source URL edit policy"):
 * permitted only while no quote exists for the source (any status) — a
 * swapped folder must never silently inherit a ledger, checkpoint, or
 * payment — and only while no live inspection lease is held. These reads
 * provide useful errors; the reset UPDATE below rechecks every condition
 * atomically. Clearing lease ownership also fences out the old worker.
 */
async function assertUrlEditable(env: Env, sourceId: number): Promise<void> {
  const quote = await env.DB.prepare("SELECT id FROM quotes WHERE source_link_id = ? LIMIT 1")
    .bind(sourceId)
    .first();
  if (quote) {
    throw new ConflictError(
      "URL cannot be edited once any quote exists for this source — cancel the source and create a new one",
    );
  }
  const link = await env.DB.prepare(
    "SELECT inspection_state, lease_expires_at FROM links WHERE id = ?",
  )
    .bind(sourceId)
    .first<{ inspection_state: string; lease_expires_at: string | null }>();
  if (
    link?.lease_expires_at != null &&
    link.lease_expires_at > stamp(Date.now())
  ) {
    throw new ConflictError(
      "An inspection is currently running for this source — wait for it to finish (or its lease to expire) before editing the URL",
    );
  }
}

/** Edit title, description, and URL on source links; status changes are audited. */
linkRoutes.patch("/:id", async (c) => {
  const id = parseId(c.req.param("id"), "link id");
  const existing = await db(c.env).select().from(links).where(eq(links.id, id)).get();
  if (!existing) throw new NotFoundError("Link not found");

  const body = await readJsonBody(c);
  const updates: Record<string, unknown> = {};
  const detail: Record<string, unknown> = { id };
  let urlReset = false;

  if (body?.title !== undefined) {
    const title = parseTitle(body.title);
    // Value-diff first: a no-op PATCH must not rewrite updated_at or audit.
    if (title !== existing.title) {
      updates.title = title;
      detail.title = { from: existing.title, to: title };
    }
  }
  if (body?.description !== undefined) {
    if (existing.type !== "source") throw new ValidationError("description applies only to source links");
    const description = parseDescription(body.description);
    if (description !== existing.description) {
      updates.description = description;
      detail.description = { from: existing.description, to: description };
    }
  }
  if (body?.url !== undefined) {
    const url = parseUrl(body.url);
    if (url !== existing.url) {
      if (existing.type === "source") {
        // Billing protections: rejected once any quote exists; when allowed,
        // the edit resets inspection state and deletes the ledger.
        await assertUrlEditable(c.env, id);
        urlReset = true;
        updates.inspectionState = "idle";
        updates.leaseOwner = null;
        updates.leaseExpiresAt = null;
        updates.passStartedAt = null;
        updates.nextPageToken = null;
        updates.folderQueue = null;
        updates.foldersWalked = 0;
        updates.lastCompletedInspectionAt = null;
        updates.failedReason = null;
      }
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
  let isEnterBackingUp = false;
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
        // Record the cancellation time — the reopen billing discriminator.
        updates.cancelledAt = sql`datetime('now')`;
      }
      // Creation is ungated; every later entry into backing_up uses the same
      // payment and cancellation-marker predicates in the transaction below.
      isEnterBackingUp = status === "backing_up";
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

  // Protect the observed source identity and prior status. URL authorization
  // belongs on the reset itself, not just on the friendly preflight reads.
  const editGuard = and(
    eq(links.id, id),
    eq(links.url, existing.url),
    sql`${links.status} IS ${existing.status}`,
    urlReset ? sql`NOT EXISTS (SELECT 1 FROM quotes WHERE source_link_id = ${id})` : undefined,
    urlReset ? sql`(${links.leaseExpiresAt} IS NULL OR ${links.leaseExpiresAt} <= ${stamp(Date.now())})` : undefined,
    updates.status === "cancelled"
      ? sql`NOT EXISTS (SELECT 1 FROM links share WHERE share.type = 'gp_share' AND share.source_link_id = ${id})`
      : undefined,
  );
  // A payment accepted since the pre-read clears cancelled_at. Recheck that
  // marker in SQL so we never clear its new gate from an obsolete snapshot.
  const gateStatements = isEnterBackingUp ? [
    d.update(links)
      .set({ billingOk: 0, billingUnsettled: 1, updatedAt: sql`datetime('now')` })
      .where(and(editGuard, eq(links.billingOk, 1), sql`${links.cancelledAt} IS NOT NULL`)),
    auditStatement(d, actor, {
      action: "gate.clear",
      entityType: "link",
      entityId: id,
      detail: { reason: "cancel-then-reopen" },
      onlyWhenChanged: true,
    }),
  ] : [];

  const update = d
    .update(links)
    .set({ ...updates, updatedAt: sql`datetime('now')` })
    .where(and(
      editGuard,
      isEnterBackingUp ? eq(links.billingOk, 1) : undefined,
      isEnterBackingUp ? sql`${links.cancelledAt} IS NULL` : undefined,
    ))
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
        detail: { id, status: { from: existing.status, to: updates.status }, gated: isEnterBackingUp },
        onlyWhenChanged: true,
      }),
    );
  }
  if (urlReset) {
    // Keep this audit before DELETE: an empty ledger must still record a
    // successful reset. Every statement is chained to the guarded UPDATE.
    statements.push(
      auditStatement(d, actor, {
        action: "source.url_edit_reset",
        entityType: "link",
        entityId: id,
        detail: { id, url: detail.url },
        onlyWhenChanged: true,
      }),
      d.delete(ledgerEntries).where(and(eq(ledgerEntries.sourceLinkId, id), sql`changes() > 0`)),
    );
  }
  // Replacing a gp_share link's URL automatically resolves any active broken-link
  // report on its parent source (only if the share URL actually updated above).
  if (existing.type === "gp_share" && typeof updates.url === "string" && existing.sourceLinkId !== null) {
    const newShareUrl = updates.url;
    statements.push(
      d
        .update(links)
        .set({
          brokenLinkReportedAt: null,
          brokenLinkReportNote: null,
          updatedAt: sql`datetime('now')`,
        })
        .where(
          and(
            eq(links.id, existing.sourceLinkId),
            sql`${links.brokenLinkReportedAt} IS NOT NULL`,
            sql`EXISTS (SELECT 1 FROM links s WHERE s.id = ${id} AND s.url = ${newShareUrl})`,
          ),
        ),
      auditStatement(d, actor, {
        action: "link.broken_report_resolve",
        entityType: "link",
        entityId: existing.sourceLinkId,
        detail: { id: existing.sourceLinkId, shareLinkId: id, reason: "share_url_updated" },
        onlyWhenChanged: true,
      }),
    );
  }

  const results = await d.batch(
    [...gateStatements, update, ...statements] as unknown as Parameters<typeof d.batch>[0],
  );
  const row = (results[gateStatements.length] as unknown as LinkRow[])[0];
  if (!row) {
    if (urlReset) {
      throw new ConflictError(
        "URL reset rejected — the source changed, a quote exists, an inspection is running, or the requested status is blocked by billing",
      );
    }
    if (isEnterBackingUp) {
      throw new ConflictError(
        "Billing gate: the source changed or is not paid after its last cancellation — record payment for its current quote before resuming backups",
      );
    }
    throw new ConflictError("Link changed while editing — reload and try again");
  }
  return c.json(row);
});

export default linkRoutes;
