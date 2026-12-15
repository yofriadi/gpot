import { and, asc, eq, ne, sql } from "drizzle-orm";
import { auditStatement } from "./audit";
import { stamp } from "./billing/time";
import { db } from "./db";
import { links, users } from "./db/schema";
import { ConflictError, NotFoundError, ValidationError } from "./middleware/error";
import type { Env, SessionUser } from "./types";

export interface SeparateBackupInput {
  sourceLinkId: number;
  archived: boolean;
}

/**
 * Validates the JSON payload for `POST /api/webhooks/separate-backup`.
 * `archived` defaults to `true` when omitted so callers can simply send
 * `{ "sourceLinkId": 42 }` upon completing a separate backup.
 */
export function parseSeparateBackupPayload(raw: unknown): SeparateBackupInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("Request body must be a JSON object");
  }
  const body = raw as Record<string, unknown>;

  if (
    typeof body.sourceLinkId !== "number" ||
    !Number.isSafeInteger(body.sourceLinkId) ||
    body.sourceLinkId <= 0
  ) {
    throw new ValidationError("sourceLinkId must be a positive integer");
  }

  let archived = true;
  if (body.archived !== undefined) {
    if (typeof body.archived !== "boolean") {
      throw new ValidationError("archived must be a boolean");
    }
    archived = body.archived;
  }

  return { sourceLinkId: body.sourceLinkId, archived };
}

/**
 * Resolves an audit actor for server-to-server separate-backup webhooks.
 * Prefers the earliest admin user, falling back to the source owner when no
 * admin account exists (e.g., minimal test fixtures).
 */
export async function resolveWebhookAuditActor(
  env: Env,
  fallbackUserId: number | null,
): Promise<SessionUser> {
  const d = db(env);
  const admin = await d
    .select({ id: users.id, email: users.email, name: users.name, role: users.role })
    .from(users)
    .where(eq(users.role, "admin"))
    .orderBy(asc(users.id))
    .limit(1)
    .get();
  if (admin) return admin;

  if (fallbackUserId !== null) {
    const owner = await d
      .select({ id: users.id, email: users.email, name: users.name, role: users.role })
      .from(users)
      .where(eq(users.id, fallbackUserId))
      .limit(1)
      .get();
    if (owner) return owner;
  }

  throw new ConflictError("No audit actor account available");
}

/**
 * Idempotently marks or unmarks a non-cancelled source link as archived in
 * separate backup storage, batching the conditional UPDATE with its audit row.
 */
export async function setSourceArchivedState(
  env: Env,
  opts: {
    sourceId: number;
    archived: boolean;
    actor?: SessionUser;
    via?: "admin" | "webhook";
    nowMs?: number;
  },
): Promise<{ id: number; archivedAt: string | null }> {
  const d = db(env);
  const source = await d.select().from(links).where(eq(links.id, opts.sourceId)).get();
  if (!source) throw new NotFoundError("Source link not found");
  if (source.type !== "source") {
    throw new ValidationError("Referenced link is not a source link");
  }
  if (source.status === "cancelled") {
    throw new ConflictError("Cancelled sources cannot change archive status");
  }

  if ((source.archivedAt !== null) === opts.archived) {
    return { id: source.id, archivedAt: source.archivedAt };
  }

  const actor = opts.actor ?? (await resolveWebhookAuditActor(env, source.customerId));
  const nextArchivedAt = opts.archived ? stamp(opts.nowMs ?? Date.now()) : null;

  const update = d
    .update(links)
    .set({ archivedAt: nextArchivedAt, updatedAt: sql`datetime('now')` })
    .where(
      and(
        eq(links.id, opts.sourceId),
        eq(links.type, "source"),
        ne(links.status, "cancelled"),
        opts.archived ? sql`${links.archivedAt} IS NULL` : sql`${links.archivedAt} IS NOT NULL`,
      ),
    )
    .returning({ id: links.id, archivedAt: links.archivedAt });

  const detail: Record<string, unknown> = { id: opts.sourceId, archived: opts.archived };
  if (opts.via === "webhook") detail.via = "webhook";

  const audit = auditStatement(d, actor, {
    action: opts.archived ? "link.archive_mark" : "link.archive_unmark",
    entityType: "link",
    entityId: opts.sourceId,
    detail,
    onlyWhenChanged: true,
  });

  const results = await d.batch([update, audit]);
  const updated = (results[0] as unknown as { id: number; archivedAt: string | null }[])[0];
  if (!updated) {
    const fresh = await d.select().from(links).where(eq(links.id, opts.sourceId)).get();
    if (!fresh) throw new NotFoundError("Source link not found");
    return { id: fresh.id, archivedAt: fresh.archivedAt };
  }
  return updated;
}
