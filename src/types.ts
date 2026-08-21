export type Role = "admin" | "customer";
export type LinkType = "source" | "gp_share";
export type SourceStatus = "backing_up" | "backed_up" | "cancelled";

/** User as resolved from the session — the only identity source of truth. */
export interface SessionUser {
  id: number;
  email: string;
  name: string;
  role: Role;
}

export interface Env {
  DB: D1Database;
  SESSIONS: KVNamespace;
  /** Deployed origin (e.g. https://photos.example.com); used for origin validation. */
  APP_ORIGIN?: string;
}
