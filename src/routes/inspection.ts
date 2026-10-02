/**
 * Admin inspection API: Inspect / Continue / Retry actions, the global pause
 * flag (KV `inspection:paused` — the ONLY pause mechanism), and per-source
 * inspection status with progress summary. Runs are advanced via short HTTP
 * calls; the 5-minute Cron advances at most one source per tick. Also exports
 * the submission/share-triggered first-pass kick — routes call
 * `kickSourceInspectionInBackground`, which wraps `kickSourceInspection`.
 */

import { Hono, type ExecutionContext } from "hono";
import { eq } from "drizzle-orm";
import {
  HttpDriveClient,
  FOLDER_MIME,
  type DriveClient,
  type DriveFileMeta,
  type DriveListPage,
} from "../billing/drive";
import {
  advanceInspection,
  PAUSE_KEY,
  resolveAdminActor,
  pickCronCandidate,
  isFirstPassClaimable,
  type AdvanceMode,
  type AdvanceResult,
  type CronClaimReason,
} from "../billing/inspection";
import { getAccessToken, oauthConfigured } from "../billing/oauth";
import { db } from "../db";
import { links } from "../db/schema";
import { auditStatement } from "../audit";
import { requireAdmin } from "../middleware/auth";
import { HttpError, NotFoundError, ValidationError } from "../middleware/error";
import type { Env, SessionUser } from "../types";

class DevMockDriveClient implements DriveClient {
  async listFiles(): Promise<DriveListPage> {
    return {
      files: [
        {
          id: `mock-photo-${Date.now()}`,
          name: "sample-photo.jpg",
          mimeType: "image/jpeg",
          size: "2500000",
          modifiedTime: new Date().toISOString(),
          imageMediaMetadata: { width: 4000, height: 3000 },
        },
      ],
      nextPageToken: undefined
    };
  }
  async getMimeType(): Promise<string> {
    return FOLDER_MIME;
  }
  async getFileMeta(fileId: string): Promise<DriveFileMeta> {
    return {
      id: fileId,
      name: "sample-photo.jpg",
      mimeType: "image/jpeg",
      size: "2500000",
      modifiedTime: new Date().toISOString(),
      imageMediaMetadata: { width: 4000, height: 3000 },
    };
  }
}

function resolveDriveClient(env: Env): DriveClient {
  if (env.DEV_MOCK_DRIVE === "1") return new DevMockDriveClient();
  return new HttpDriveClient((count) => getAccessToken(env, count));
}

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

  const drive = resolveDriveClient(c.env);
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
  const drive = resolveDriveClient(env);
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

/** Which request queued the kick: selects the prior-subrequest count, tags logs. */
export type KickTrigger = "submission" | "share";

/**
 * Subrequests the triggering request has ALREADY spent when its kick runs. The
 * billing spec's 50-call cap covers the whole invocation (Drive + D1 + KV,
 * session checks included) and a `waitUntil` kick shares the invocation of the
 * request that queued it, so the caller's spend must be declared — exactly as
 * `runAdvance` declares the session's two and `cronAdvanceOne` its own two.
 * `kickSourceInspection` adds its own two (admin lookup + guard read).
 *
 * A D1 `batch()` costs ONE subrequest however many statements it carries, which
 * is why the two hooks pay the same for their write batch despite the gp_share
 * batch holding four statements and the submission's two.
 */
export const KICK_PRIOR_SUBREQUESTS: Record<KickTrigger, number> = {
  /** POST /api/me/sources: session KV get (1) + user read (1) + insert batch (1). */
  submission: 3,
  /** POST /api/links gp_share: those three + `resolveSourceLink` (1). */
  share: 4,
};

/**
 * Submission- and share-triggered first-pass kick (inspection-dispatch spec,
 * design D1).
 *
 * Starts ONE source's first inspection pass in the background so its quote
 * lands without an admin Inspect click or a 5-minute Cron tick. Guarded to
 * exactly the state the Cron `first_pass` tier claims — the shared
 * `isFirstPassClaimable` predicate — so every other state (running, failed,
 * resumable checkpoint, non-Drive URL, OAuth unconfigured, no admin actor) is a
 * silent no-op. Those states stay with the Cron where its tiers reach them and
 * with the admin actions otherwise — a non-Drive URL is reached by NO tier,
 * since all four require the Drive URL prefix. The pass itself goes
 * through `advanceInspection`, so the normal lease claim stays the single
 * concurrency gate against the Cron and a manual Inspect.
 *
 * Routes call `kickSourceInspectionInBackground`, which owns the fire-and-forget
 * contract (design D2); this is the awaited form tests drive directly. `trigger`
 * is required so no caller can silently skip the subrequest accounting.
 *
 * @returns the advancement's outcome, or `null` when the kick declined to run
 *   (OAuth unconfigured, no admin, or the source is not first-pass claimable).
 *   Returning the result rather than `void` is what lets a caller assert the
 *   whole-invocation subrequest cap and tell a declined kick from a run one.
 */
export async function kickSourceInspection(
  env: Env,
  sourceId: number,
  trigger: KickTrigger,
): Promise<AdvanceResult | null> {
  if (!oauthConfigured(env)) return null; // same silent skip as the Cron
  const admin = await resolveAdminActor(env.DB);
  if (!admin) return null; // inspection acts as the admin's Drive identity

  // One guarded read: the `first_pass` claim predicate scoped to THIS source.
  // (`pickCronCandidate` rotates fleet-wide and would starve a fresh submission
  // behind older ones — the exact problem this kick fixes.)
  if (!(await isFirstPassClaimable(env.DB, sourceId))) return null;

  const drive = resolveDriveClient(env);
  const result = await advanceInspection(
    {
      d1: env.DB,
      kv: env.SESSIONS,
      drive,
      actorId: admin.id,
      actorEmail: admin.email,
      // This kick's two reads, plus everything the triggering request spent.
      initialSubrequests: 2 + KICK_PRIOR_SUBREQUESTS[trigger],
    },
    sourceId,
    "inspect",
  );
  // `completed`, `checkpointed` (big tree — the Cron continues it), `busy`
  // (contended lease) and `paused` are all expected background outcomes. Only a
  // recorded failure or a rejection means the kick did real harm. The commonest
  // one — a Drive permission failure on a folder the customer has not shared —
  // arrives as `failed` WITHOUT throwing, so the trigger is in the message.
  if (result.outcome === "failed" || result.outcome === "rejected") {
    console.error(
      `[auto-inspection] ${trigger} kick for source ${sourceId} ${result.outcome}:`,
      result.message,
    );
  }
  return result;
}

/**
 * The slice of a Hono context the background kick needs. `ExecutionContext` is
 * Hono's own type (what `c.executionCtx` is declared to return), not the
 * workers-types global — the two are structurally different.
 */
interface KickContext {
  env: Env;
  /** Hono THROWS on this getter when the request has no ExecutionContext. */
  readonly executionCtx: ExecutionContext;
}

/**
 * Fire-and-forget wrapper (design D2): queues the kick on the request's
 * ExecutionContext and returns at once, so the caller's response is never
 * delayed by Drive work and never fails because of it. Both call sites go
 * through this rather than inlining the try/catch, so the `.catch` — the only
 * thing keeping a rejecting kick from becoming an unhandled rejection — cannot
 * be forgotten by a future call site.
 */
export function kickSourceInspectionInBackground(
  c: KickContext,
  sourceId: number,
  trigger: KickTrigger,
): void {
  try {
    c.executionCtx.waitUntil(
      kickSourceInspection(c.env, sourceId, trigger).catch((err) =>
        console.error(`[auto-inspection] ${trigger} kick for source ${sourceId}:`, err),
      ),
    );
  } catch {
    // No ExecutionContext (direct `app.fetch` in tests) — skip silently; the
    // 5-minute Cron's first_pass tier still covers the source.
  }
}

export default inspectionRoutes;
