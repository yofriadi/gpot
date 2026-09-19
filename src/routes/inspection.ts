/**
 * Admin inspection API: Inspect / Continue / Retry actions, the global pause
 * flag (KV `inspection:paused` — the ONLY pause mechanism), and per-source
 * inspection status with progress summary. Runs are advanced via short HTTP
 * calls; the 5-minute Cron advances at most one source per tick.
 */

import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { HttpDriveClient } from "../billing/drive";
import {
  advanceInspection,
  PAUSE_KEY,
  resolveAdminActor,
  pickCronCandidate,
  type AdvanceMode,
  type CronClaimReason,
} from "../billing/inspection";
import { getAccessToken, oauthConfigured } from "../billing/oauth";
import { db } from "../db";
import { links } from "../db/schema";
import { auditStatement } from "../audit";
import { requireAdmin } from "../middleware/auth";
import { HttpError, NotFoundError, ValidationError } from "../middleware/error";
import type { Env, SessionUser } from "../types";

const inspectionRoutes = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

inspectionRoutes.use("*", requireAdmin);

function parseIdParam(value: string | undefined, label: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0)
    throw new ValidationError(`${label} must be a positive integer`);
  return id;
}

/** True when the global KV pause flag is set. */
export async function inspectionPaused(
  env: Env,
): Promise<{ paused: boolean; reason: string | null }> {
  const reason = await env.SESSIONS.get(PAUSE_KEY);
  return { paused: reason !== null, reason };
}

// ---------------------------------------------------------------- pause flag

inspectionRoutes.get("/pause", async (c) => c.json(await inspectionPaused(c.env)));

/** Clears the pause flag (after rotating the refresh token — runbook). */
inspectionRoutes.post("/pause/clear", async (c) => {
  await c.env.SESSIONS.delete(PAUSE_KEY);
  const actor = c.get("user")!;
  const d = db(c.env);
  await d.batch([
    auditStatement(d, actor, {
      action: "inspection.pause_cleared",
      entityType: "inspection",
      entityId: "global",
      detail: {},
    }),
  ] as unknown as Parameters<typeof d.batch>[0]);
  return c.json({ paused: false });
});

// ------------------------------------------------------------- status summary

/**
 * Inspection state + progress summary: folders walked, files metered,
 * pending, needs-review (task 1.9).
 */
inspectionRoutes.get("/sources/:id", async (c) => {
  const id = parseIdParam(c.req.param("id"), "source id");
  const row = await db(c.env).select().from(links).where(eq(links.id, id)).get();
  if (!row || row.type !== "source") throw new NotFoundError("Source link not found");

  const counts = await c.env.DB.prepare(
    `SELECT COUNT(*) AS metered,
      COALESCE(SUM(pending_metadata), 0) AS pending,
      COALESCE(SUM(needs_review), 0) AS needs_review,
      COALESCE(SUM(excluded), 0) AS excluded
    FROM ledger_entries WHERE source_link_id = ?`,
  )
    .bind(id)
    .first<{ metered: number; pending: number; needs_review: number; excluded: number }>();

  let queueLength = 0;
  if (row.folderQueue) {
    try {
      queueLength = (JSON.parse(row.folderQueue) as unknown[]).length;
    } catch {
      queueLength = 0;
    }
  }

  return c.json({
    sourceId: id,
    inspectionState: row.inspectionState,
    failedReason: row.failedReason,
    lastCompletedInspectionAt: row.lastCompletedInspectionAt,
    passStartedAt: row.passStartedAt,
    foldersWalked: row.foldersWalked,
    foldersQueued: queueLength,
    leaseExpiresAt: row.leaseExpiresAt,
    ...(counts ?? { metered: 0, pending: 0, needs_review: 0, excluded: 0 }),
  });
});

// ------------------------------------------------------------- advance calls

async function runAdvance(
  c: {
    env: Env;
    req: { param: (k: string) => string | undefined };
    get: (k: "user") => SessionUser | undefined;
  },
  mode: AdvanceMode,
) {
  const id = parseIdParam(c.req.param("id"), "source id");
  const actor = c.get("user")!;

  if (!oauthConfigured(c.env)) {
    throw new HttpError(
      503,
      "Drive inspection is not configured — set GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN (see docs/billing-runbook.md)",
    );
  }

  const drive = new HttpDriveClient((count) => getAccessToken(c.env, count));
  const result = await advanceInspection(
    // Session middleware spent one KV lookup and one D1 user lookup.
    { d1: c.env.DB, kv: c.env.SESSIONS, drive, actorId: actor.id, actorEmail: actor.email, initialSubrequests: 2 },
    id,
    mode,
  );
  // Clear HTTP errors for states the admin must act on; successful progress
  // (including a recorded failure state) returns 200 with the outcome.
  const status =
    result.outcome === "rejected"
      ? 400
      : result.outcome === "busy" || result.outcome === "paused"
        ? 409
        : 200;
  return new Response(JSON.stringify(result), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Start a NEW pass (idle sources). */
inspectionRoutes.post("/sources/:id/inspect", (c) => runAdvance(c, "inspect"));
/** Resume a running pass whose lease expired. */
inspectionRoutes.post("/sources/:id/continue", (c) => runAdvance(c, "continue"));
/** Re-claim a failed pass (checkpoint retained). */
inspectionRoutes.post("/sources/:id/retry", (c) => runAdvance(c, "retry"));

/**
 * Cron advancement (production scheduled handler): at most ONE source per
 * tick, claimed by (priority, updated_at ASC) — released/expired leases,
 * then first-pass walks, then metadata polls, then database-only pricing
 * (including a completed billable source awaiting its first quote).
 * Returns what the tick did (source, claim reason, outcome) for
 * observability, or null when there was nothing to advance.
 */
export interface CronTickResult {
  id: number;
  reason: CronClaimReason;
  outcome: string;
  message: string;
}

export async function cronAdvanceOne(env: Env): Promise<CronTickResult | null> {
  if (!oauthConfigured(env)) return null; // nothing to do without credentials
  const admin = await resolveAdminActor(env.DB);
  if (!admin) return null;
  const nowMs = Date.now();
  const candidate = await pickCronCandidate(env.DB, nowMs);
  if (candidate === null) return null;
  const drive = new HttpDriveClient((count) => getAccessToken(env, count));
  // Dispatch on the claim reason (design D5): an expired lease resumes the
  // stalled pass; a never-completed first pass walks the tree; the held
  // tier polls metadata; a source needing a new price re-issues without
  // touching Drive.
  const modes: Record<CronClaimReason, AdvanceMode> = {
    expired_lease: "continue",
    first_pass: "cron",
    held: "poll",
    needs_new_price: "reissue",
  };
  const result = await advanceInspection(
    // Admin lookup + candidate selection are part of this cron's 50-call cap.
    { d1: env.DB, kv: env.SESSIONS, drive, actorId: admin.id, actorEmail: admin.email, nowMs, initialSubrequests: 2 },
    candidate.id,
    modes[candidate.reason],
  );
  if (result.outcome === "rejected") {
    // Rotation guard: the candidate order is (priority, updated_at ASC),
    // Keep the rejection bump even though permanently invalid URLs are now
    // failed. Rejections before a claim still must yield within their tier.
    await env.DB.prepare(
      "UPDATE links SET updated_at = datetime('now') WHERE id = ? AND type = 'source'",
    )
      .bind(candidate.id)
      .run();
  }
  return { id: candidate.id, reason: candidate.reason, outcome: result.outcome, message: result.message };
}

export default inspectionRoutes;
