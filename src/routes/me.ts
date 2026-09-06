import { Hono } from "hono";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "../db";
import { links } from "../db/schema";
import { auditStatement } from "../audit";
import { customerBillingEntries } from "../billing/quotes";
import { ValidationError } from "../middleware/error";
import type { Env, SessionUser } from "../types";

const meRoutes = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

/** Requires a customer session — the admin account owns no portal feed. */
meRoutes.use("*", async (c, next) => {
  const user = c.get("user");
  if (!user) return c.json({ error: "Authentication required" }, 401);
  if (user.role !== "customer") return c.json({ error: "Forbidden" }, 403);
  await next();
});

/**
 * The customer portal feed: the customer's own source links (the folders they
 * shared for backup), each carrying the gp_share links traced to it. Hard-
 * scoped to the session user id — no client-supplied user id is ever trusted
 * (design D4) and no unbounded IN-lists are built. Traced shares are visible
 * immediately (no assignment step). Cancelled sources are hidden from every
 * customer feed (customer-portal spec), so none appear here and their traced
 * shares are never listed.
 */
meRoutes.get("/sources", async (c) => {
  const user = c.get("user")!;

  const sources = await db(c.env)
    .select({
      id: links.id,
      url: links.url,
      title: links.title,
      note: links.note,
      status: links.status,
      createdAt: links.createdAt,
    })
    .from(links)
    .where(and(eq(links.type, "source"), eq(links.customerId, user.id), ne(links.status, "cancelled")))
    .orderBy(desc(links.createdAt), desc(links.id));

  if (sources.length === 0) return c.json({ sources: [] });

  // Shares traced to this customer's sources, any status. The IN-list
  // is chunked like the admin list: D1 caps bound parameters per statement.
  const shares: { id: number; title: string; url: string; sourceLinkId: number | null }[] = [];
  const CHUNK = 50;
  const sourceIds = sources.map((s) => s.id);
  for (let i = 0; i < sourceIds.length; i += CHUNK) {
    shares.push(
      ...(await db(c.env)
        .select({
          id: links.id,
          title: links.title,
          url: links.url,
          sourceLinkId: links.sourceLinkId,
        })
        .from(links)
        .where(
          and(
            eq(links.type, "gp_share"),
            inArray(links.sourceLinkId, sourceIds.slice(i, i + CHUNK)),
          ),
        )),
    );
  }

  const sharesBySource = new Map<number, { id: number; title: string; url: string }[]>();
  for (const s of shares) {
    const key = s.sourceLinkId!;
    const list = sharesBySource.get(key) ?? [];
    list.push({ id: s.id, title: s.title, url: s.url });
    sharesBySource.set(key, list);
  }

  return c.json({
    sources: sources.map((s) => ({
      ...s,
      shareLinks: sharesBySource.get(s.id) ?? [],
    })),
  });
});

/**
 * A customer submits their own Drive folder for backup: stored as a source
 * link owned by the session user, starting at `backing_up`.
 */
meRoutes.post("/sources", async (c) => {
  const user = c.get("user")!;
  const body = await c.req.json().catch(() => null);

  const url = typeof body?.url === "string" ? body.url : "";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ValidationError("Invalid url");
  }
  if (parsed.protocol !== "https:") throw new ValidationError("url must use https");

  const title = body?.title;
  if (typeof title !== "string" || title.length === 0 || title.length > 200) {
    throw new ValidationError("title is required (1..200 chars)");
  }
  let note: string | null = null;
  if (body?.note !== undefined && body?.note !== null && body.note !== "") {
    if (typeof body.note !== "string" || body.note.length > 1000) {
      throw new ValidationError("note must be at most 1000 chars");
    }
    note = body.note;
  }

  const d = db(c.env);
  const insert = d
    .insert(links)
    .values({ type: "source", url, title, note, status: "backing_up", customerId: user.id })
    .returning();
  const audit = auditStatement(d, user, {
    action: "link.create",
    entityType: "link",
    entityIdFromLastInsert: true,
    detail: { type: "source", title, url, customerId: user.id, status: "backing_up" },
  });

  const results = await d.batch([insert, audit]);
  const rows = results[0] as unknown as (typeof links.$inferSelect)[];
  const row = rows[0];
  if (!row) throw new ValidationError("Could not create source link");

  return c.json(
    {
      id: row.id,
      url: row.url,
      title: row.title,
      note: row.note,
      status: row.status,
      createdAt: row.createdAt,
      shareLinks: [],
    },
    201,
  );
});

/**
 * Customer-scoped billing entries (billing spec: "Customer billing
 * visibility"): item counts, latest issued quote amount, and the derived
 * four-state payment state — no source URLs, no admin-facing detail. Read-
 * only: customers have no billing mutation capability.
 */
meRoutes.get("/billing", async (c) => {
  const user = c.get("user")!;
  const entries = await customerBillingEntries(c.env.DB, user.id);
  return c.json({ entries });
});

export default meRoutes;
