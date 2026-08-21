import { Hono } from "hono";
import { asc, eq, sql } from "drizzle-orm";
import { db, isUniqueViolation } from "../db";
import { users } from "../db/schema";
import { requireAdmin } from "../middleware/auth";
import { auditStatement } from "../audit";
import {
  ConflictError,
  ForbiddenError,
  HttpError,
  NotFoundError,
  ValidationError,
} from "../middleware/error";
import type { Env, SessionUser } from "../types";

const userRoutes = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

function parseEmail(value: unknown): string {
  if (typeof value !== "string") throw new ValidationError("Email is required");
  const email = value.trim().toLowerCase();
  if (email.length === 0 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ValidationError("Invalid email");
  }
  return email;
}

function parseName(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0)
    throw new ValidationError("Name is required");
  const name = value.trim();
  if (name.length > 200) throw new ValidationError("Name is too long");
  return name;
}

/** Loads the target user and rejects admin targets (managed by the seed script only). */
async function loadCustomerTarget(env: Env, id: number) {
  const target = await db(env).select().from(users).where(eq(users.id, id)).get();
  if (!target) throw new NotFoundError("User not found");
  if (target.role === "admin")
    throw new ForbiddenError("The admin account cannot be modified here");
  return target;
}

userRoutes.use("*", requireAdmin);

/** List customers (admin sees only customer accounts in user management). */
userRoutes.get("/", async (c) => {
  const rows = await db(c.env)
    .select()
    .from(users)
    .where(eq(users.role, "customer"))
    .orderBy(asc(users.id));
  return c.json({
    users: rows.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      createdAt: u.createdAt,
    })),
  });
});

/** Create a customer. Duplicate emails are rejected; emails are immutable after this. */
userRoutes.post("/", async (c) => {
  const body = await c.req.json().catch(() => null);
  const email = parseEmail(body?.email);
  const name = parseName(body?.name);
  const actor = c.get("user")!;
  const d = db(c.env);

  const insert = d.insert(users).values({ email, name, role: "customer" }).returning();
  const audit = auditStatement(d, actor, {
    action: "user.create",
    entityType: "user",
    entityIdFromLastInsert: true,
    detail: { email, name },
  });

  let created;
  try {
    const results = await d.batch([insert, audit]);
    created = results[0];
  } catch (err) {
    // The unique index is the authoritative concurrency guard.
    if (isUniqueViolation(err)) throw new ConflictError("A user with this email already exists");
    throw err;
  }
  const rows = created as unknown as (typeof users.$inferSelect)[];
  const row = rows[0];
  if (!row) throw new HttpError(500, "Internal server error");
  return c.json(
    { id: row.id, email: row.email, name: row.name, role: row.role, createdAt: row.createdAt },
    201,
  );
});

/** Edit display name only. */
userRoutes.patch("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) throw new ValidationError("Invalid user id");
  const target = await loadCustomerTarget(c.env, id);

  const body = await c.req.json().catch(() => null);
  const name = parseName(body?.name);
  // A no-op rename must not rewrite updated_at or emit a user.edit audit row.
  if (name === target.name) throw new ValidationError("No fields to update");
  const actor = c.get("user")!;
  const d = db(c.env);

  const update = d
    .update(users)
    .set({ name, updatedAt: sql`datetime('now')` })
    .where(eq(users.id, target.id))
    .returning();
  const audit = auditStatement(d, actor, {
    action: "user.edit",
    entityType: "user",
    entityId: target.id,
    detail: { from: target.name, to: name },
    onlyWhenChanged: true,
  });

  const results = await d.batch([update, audit]);
  const updated = results[0];
  const row = updated[0];
  if (!row) throw new NotFoundError("User not found");
  return c.json({
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.createdAt,
  });
});

export default userRoutes;
