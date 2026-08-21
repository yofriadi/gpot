import { Hono } from "hono";
import { desc, eq, lt } from "drizzle-orm";
import { db } from "../db";
import { auditLog, users } from "../db/schema";
import { requireAdmin } from "../middleware/auth";
import type { Env, SessionUser } from "../types";

const auditRoutes = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

auditRoutes.use("*", requireAdmin);

const PAGE_SIZE = 100;

/**
 * Chronological audit listing for the admin dashboard, newest first, with
 * cursor pagination (`?before=<id>`) so every entry stays reachable.
 */
auditRoutes.get("/", async (c) => {
  const beforeRaw = c.req.query("before");
  let before: number | undefined;
  if (beforeRaw !== undefined && beforeRaw !== "") {
    const parsed = Number(beforeRaw);
    if (!Number.isInteger(parsed) || parsed <= 0)
      return c.json({ error: "Invalid before cursor" }, 400);
    before = parsed;
  }

  const base = db(c.env)
    .select({
      id: auditLog.id,
      action: auditLog.action,
      entityType: auditLog.entityType,
      entityId: auditLog.entityId,
      detail: auditLog.detail,
      createdAt: auditLog.createdAt,
      actorEmail: users.email,
      actorName: users.name,
    })
    .from(auditLog)
    .innerJoin(users, eq(auditLog.actorUserId, users.id));

  const rows = await (before ? base.where(lt(auditLog.id, before)) : base)
    .orderBy(desc(auditLog.id))
    .limit(PAGE_SIZE + 1);

  const hasMore = rows.length > PAGE_SIZE;
  const entries = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  return c.json({
    entries,
    nextCursor: hasMore ? entries[entries.length - 1].id : null,
  });
});

export default auditRoutes;
