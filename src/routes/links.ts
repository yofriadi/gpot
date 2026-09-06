import { Hono } from "hono";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { ledgerEntries, links, users, type LinkRow } from "../db/schema";
import { auditStatement } from "../audit";
import { stamp } from "../billing/inspection";
import { requireAdmin } from "../middleware/auth";
import { ConflictError, HttpError, NotFoundError, ValidationError } from "../middleware/error";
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
    // Billing & inspection flags surfaced in the admin link list
    // (add-billing-and-metering): gate-blocked / unsettled indicators and
    // inspection state drive the per-row badges and actions.
    billingOk: row.billingOk === 1,
    billingUnsettled: row.billingUnsettled === 1,
    inspectionState: row.inspectionState,
    failedReason: row.failedReason,
    lastCompletedInspectionAt: row.lastCompletedInspectionAt,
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

/**
 * Source URL edit protection (billing spec: "Source URL edit policy"):
 * permitted only while no quote exists for the source (any status) — a
 * swapped folder must never silently inherit a ledger, checkpoint, or
 * payment — and only while no live inspection lease is held: a mid-flight
 * run's ledger writes are not lease-scoped, so an in-progress inspection of
 * the OLD folder could otherwise land rows after the reset. The lease TTL is
 * 5 minutes, so waiting it out is bounded.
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
  const link = await env.DB
    .prepare("SELECT inspection_state, lease_expires_at FROM links WHERE id = ?")
    .bind(sourceId)
    .first<{ inspection_state: string; lease_expires_at: string | null }>();
  if (
    link?.inspection_state === "running" &&
    link.lease_expires_at !== null &&
    link.lease_expires_at > stamp(Date.now())
  ) {
    throw new ConflictError(
      "An inspection is currently running for this source — wait for it to finish (or its lease to expire) before editing the URL",
    );
  }
}

function resultChanges(r: unknown): number {
  return ((r as { meta?: { changes?: number } })?.meta?.changes) ?? 0;
}

/**
 * Gated reopen cancelled → backing_up (billing spec: "Payment recording and
 * the billing gate"; link-management: "Source link status pipeline").
 *
 * Clock-independent discriminator: `cancelled_at` is stamped when a source
 * is cancelled and CLEARED by the next recorded payment (recordPayment sets
 * cancelled_at=NULL). So a reopen attempt while cancelled_at is still set
 * has no covering payment: billing_ok — if still set from a pre-cancellation
 * payment — is cleared, billing_unsettled is set, and the transition is
 * rejected until a fresh payment clears cancelled_at.
 */
async function applyReopen(
  c: { env: Env; get: (k: "user") => SessionUser | undefined },
  id: number,
  existing: LinkRow,
): Promise<void> {
  const actor = c.get("user")!;
  const d = db(c.env);

  if (existing.cancelledAt !== null) {
    // No payment has been recorded since this cancellation.
    if (existing.billingOk === 1) {
      // billing_ok derives from a payment made BEFORE this cancellation —
      // clear it (single conditional UPDATE) and flag billing_unsettled.
      await d.batch([
        d.update(links)
          .set({ billingOk: 0, billingUnsettled: 1, updatedAt: sql`datetime('now')` })
          .where(and(eq(links.id, id), eq(links.status, "cancelled"), eq(links.billingOk, 1))),
        auditStatement(d, actor, {
          action: "gate.clear",
          entityType: "link",
          entityId: id,
          detail: { reason: "cancel-then-reopen" },
          onlyWhenChanged: true,
        }),
      ] as unknown as Parameters<typeof d.batch>[0]);
    }
    throw new ConflictError(
      "Billing gate: this source was cancelled after payment — issue a new quote and record its payment before reopening",
    );
  }

  // cancelled_at was cleared by a post-cancellation payment: the gate
  // UPDATE (single conditional UPDATE, billing_ok required) may proceed.
  const results = await d.batch([
    d.update(links)
      .set({ status: "backing_up", updatedAt: sql`datetime('now')` })
      .where(and(eq(links.id, id), eq(links.status, "cancelled"), eq(links.billingOk, 1))),
    auditStatement(d, actor, {
      action: "link.status_change",
      entityType: "link",
      entityId: id,
      detail: { id, status: { from: "cancelled", to: "backing_up" }, gated: true },
      onlyWhenChanged: true,
    }),
  ] as unknown as Parameters<typeof d.batch>[0]);
  if (resultChanges(results[0]) !== 1) {
    throw new ConflictError(
      "Billing gate: the source is not billing_ok — record a payment for its active quote before reopening",
    );
  }
}

/** Edit title, note, and URL on source links; status changes are audited. */
linkRoutes.patch("/:id", async (c) => {
  const id = parseId(c.req.param("id"), "link id");
  const existing = await db(c.env).select().from(links).where(eq(links.id, id)).get();
  if (!existing) throw new NotFoundError("Link not found");

  const body = await c.req.json().catch(() => null);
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
  let isReopen = false;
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
      isReopen = status === "backing_up" && existing.status === "cancelled";
      // ANY transition into `backing_up` requires billing_ok (billing spec:
      // "the gate is enforced at transition time only"). Reopen from
      // `cancelled` goes through applyReopen (it may also have to clear a
      // stale gate first); `backed_up → backing_up` is gated here — the
      // conditional UPDATE below succeeds only when billing_ok is set.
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

  // The reopen gate: cancelled → backing_up (single conditional UPDATE
  // inside applyReopen; zero rows changed = billing rejection).
  if (isReopen) {
    await applyReopen(c, id, existing);
    delete updates.status; // handled by the gated UPDATE above
    delete detail.status;
  }

  if (isEnterBackingUp && !isReopen) {
    // `backed_up → backing_up`: per the billing spec, ANY transition into
    // `backing_up` requires billing_ok — enforced as a single conditional
    // UPDATE on the source row (zero rows changed = billing rejection).
    const gate = await d
      .update(links)
      .set({ status: "backing_up", updatedAt: sql`datetime('now')` })
      .where(and(eq(links.id, id), eq(links.billingOk, 1)))
      .returning({ id: links.id });
    if (gate.length === 0) {
      throw new ConflictError(
        "Billing gate: this source is not billing_ok — record a payment for its active quote before resuming backups",
      );
    }
    // Gated UPDATE applied the transition (and its own updated_at); keep
    // the remaining staged fields, but the status column is already set.
    delete updates.status;
    if (Object.keys(detail.status ?? {}).length === 0) delete detail.status;
  }

  if (Object.keys(updates).length === 0) {
    const row = await d.select().from(links).where(eq(links.id, id)).get();
    return c.json(row);
  }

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
  if (urlReset) {
    // Reset already staged on the row above; delete the ledger and audit the
    // reset so a swapped folder can never inherit a metered history.
    statements.push(
      d.delete(ledgerEntries).where(eq(ledgerEntries.sourceLinkId, id)),
      auditStatement(d, actor, {
        action: "source.url_edit_reset",
        entityType: "link",
        entityId: id,
        detail: { id, url: detail.url },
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
