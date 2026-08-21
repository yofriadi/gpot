import { drizzle } from "drizzle-orm/d1";
import type { Env } from "../types";
import * as schema from "./schema";

export function db(env: Env) {
  return drizzle(env.DB, { schema });
}

export type DB = ReturnType<typeof db>;

/** True when the error (or its cause chain) is a SQLite UNIQUE violation. */
export function isUniqueViolation(err: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur && typeof cur === "object" && !seen.has(cur)) {
    seen.add(cur);
    if (cur instanceof Error && /UNIQUE constraint/i.test(cur.message)) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}
