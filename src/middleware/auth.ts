import { Context, Next } from "hono";
import { Env, SessionUser } from "../types";

/** 401 for anything that is not an authenticated session user. */
export async function requireAuthed(
  c: Context<{ Bindings: Env; Variables: { user?: SessionUser } }>,
  next: Next,
) {
  if (!c.get("user")) return c.json({ error: "Authentication required" }, 401);
  await next();
}

/** 403 for anyone who is authenticated but not an admin. */
export async function requireAdmin(
  c: Context<{ Bindings: Env; Variables: { user?: SessionUser } }>,
  next: Next,
) {
  const user = c.get("user");
  if (!user) return c.json({ error: "Authentication required" }, 401);
  if (user.role !== "admin") return c.json({ error: "Forbidden" }, 403);
  await next();
}
