import type { Env } from "./types";

// Product usage analytics via Workers Analytics Engine (binding ANALYTICS in
// cloudflare.config.ts). Server-side only: no cookies, no client-side script, no
// third-party calls — nothing here touches the browser, consistent with the
// privacy notice (src/app/legal).
//
// Data point layout (Analytics Engine caps: 1 index, 20 blobs, 20 doubles):
//   indexes[0]  actor user id, or "anon" — the sampling/grouping dimension
//   blobs[0]    event name: "api.request", or an audit action
//               ("payment.record", "inspection.complete", ...)
//   blobs[1+]   dimensions — api.request: [method, route, status];
//               audit events: [entity_type, entity_id]
//   doubles[0]  primary measure — api.request: duration in ms; audit: 1
//
// Query with the Analytics Engine SQL API, e.g. p95 API latency by route:
//   SELECT blob1 AS route, APPROX_PERCENTILE(float64, 0.95) AS p95_ms
//   FROM dataset WHERE blob0 = 'api.request' GROUP BY blob1

export interface TrackSpec {
  /** Event name (blob0): "api.request" or an audit action. */
  event: string;
  /** Actor user id; null/undefined for unauthenticated traffic. */
  userId?: number | string | null;
  /** Additional string dimensions (blob1+). */
  dims?: string[];
  /** Primary measure (double0). Defaults to 1 (an event count). */
  value?: number;
}

/** Fire-and-forget analytics write: synchronous, never throws, and a no-op
 *  when the binding is absent (e.g. unit tests with hand-built envs). */
export function track(env: Env, spec: TrackSpec): void {
  const dataset = env.ANALYTICS;
  if (!dataset) return;
  try {
    dataset.writeDataPoint({
      indexes: [spec.userId != null ? String(spec.userId) : "anon"],
      blobs: [spec.event, ...(spec.dims ?? [])].slice(0, 20),
      doubles: [spec.value ?? 1],
    });
  } catch {
    // Analytics must never break a request or the cron tick.
  }
}

// ---------------------------------------------------------------------------
// Audit-event telemetry — same design as src/alerts.ts: call-site emission
// was rejected because audit writes live inside D1 batches (some conditional
// via onlyWhenChanged), so a call site cannot know whether its row committed.
// Instead, each 5-min cron tick scans audit_log for committed rows past a KV
// cursor and emits one data point per row. Delivery is at-least-once: the
// writes above are synchronous and cannot fail, so only a lost cursor write
// after a successful scan can re-emit rows (acceptable double-count for
// metrics; documented here like in alerts.ts).

export const AUDIT_CURSOR_KEY = "analytics:audit:last_id";

/** Pace: at most N rows per tick; a backlog drains over ticks. */
const MAX_ROWS_PER_TICK = 500;

interface AuditRow {
  id: number;
  actor_user_id: number;
  action: string;
  entity_type: string;
  entity_id: string;
}

/**
 * Emits one analytics data point per audit_log row committed since the last
 * tick. First run (or a corrupted cursor) baselines at the current head
 * WITHOUT emitting — deploying this must not replay the append-only audit
 * history as a metric spike. Returns the number of data points written.
 * No-op without the ANALYTICS binding. Runs inside the scheduled handler's
 * waitUntil, so awaiting D1/KV here is free with respect to request latency.
 */
export async function trackNewAuditEvents(env: Env): Promise<number> {
  if (!env.ANALYTICS) return 0;

  const cursorRaw = await env.SESSIONS.get(AUDIT_CURSOR_KEY);

  // First run (or a corrupted cursor): baseline at the current head WITHOUT
  // emitting. (Note: Number(null) is 0, so the null check must come before
  // any numeric parsing — same care as alerts.ts.)
  if (cursorRaw === null || !Number.isFinite(Number(cursorRaw))) {
    const head = await env.DB.prepare("SELECT MAX(id) AS max_id FROM audit_log").first<{
      max_id: number | null;
    }>();
    if (head?.max_id != null) await env.SESSIONS.put(AUDIT_CURSOR_KEY, String(head.max_id));
    return 0;
  }
  const cursorId = Number(cursorRaw);

  const { results } = await env.DB.prepare(
    `SELECT id, actor_user_id, action, entity_type, entity_id
     FROM audit_log
     WHERE id > ?
     ORDER BY id
     LIMIT ${MAX_ROWS_PER_TICK}`,
  )
    .bind(cursorId)
    .all<AuditRow>();

  for (const row of results) {
    track(env, {
      event: row.action,
      userId: row.actor_user_id,
      dims: [row.entity_type, row.entity_id],
    });
  }
  if (results.length > 0) {
    await env.SESSIONS.put(AUDIT_CURSOR_KEY, String(results[results.length - 1].id));
  }
  return results.length;
}
