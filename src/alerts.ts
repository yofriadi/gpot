import type { Env } from "./types";

// Audit alert scan: on each 5-min cron tick, read audit_log rows committed
// since the last tick and post the money/ops-critical ones to an ops webhook
// (Slack- or Discord-compatible).
//
// Call-site alerting was rejected deliberately: audit writes live inside D1
// batches (some conditionally via onlyWhenChanged, WHERE changes() > 0), so a
// call site cannot know whether its audit row committed — a rolled-back batch
// would still have paged, and a webhook inside a batched transaction is
// impossible. Scanning committed rows gives at-least-once delivery with zero
// call-site changes; the ≤5-minute delay is acceptable for operator paging.
//
// Delivery is exactly once per row thanks to the KV cursor: the cursor only
// advances past rows whose webhook POST returned 2xx, so a failed delivery is
// retried on the next tick (duplicate risk only if a POST succeeds but the
// KV write is lost — KV is eventually consistent; acceptable for alerts).

const CURSOR_KEY = "alert:audit:last_id";

/** Pace: at most N webhook posts per tick; a backlog drains over ticks. */
const MAX_ROWS_PER_TICK = 20;

/** Long detail JSON is truncated in the message body. */
const DETAIL_SNIPPET_MAX = 400;

/** Per-action icon; anything unmapped keeps the generic warning sign. */
const ACTION_EMOJI: Readonly<Record<string, string>> = {
  "payment.checkout_create": "🛒",
  "payment.record": "💰",
};

/** Default money/ops-critical set. Override with the ALERT_AUDIT_ACTIONS
 *  var (comma-separated) — e.g. to drop the chatty inspection.fail or add
 *  ledger.change / quote.void. */
export const DEFAULT_ALERT_ACTIONS: readonly string[] = [
  // New order: a customer started a checkout (QRIS opened).
  "payment.checkout_create",
  // Money arrived and settled a quote — the "sale" notification.
  "payment.record",
  // Money arrived but could not settle a quote — needs reconciliation.
  "payment.webhook_unapplied",
  "payment.session_failed",
  "payment.session_expired",
  // A source inspection failed outright — customer-visible.
  "inspection.fail",
];

interface AlertRow {
  id: number;
  created_at: string;
  actor_user_id: number;
  action: string;
  entity_type: string;
  entity_id: string;
  detail: string | null;
}

function resolveActions(env: Env): string[] {
  if (env.ALERT_AUDIT_ACTIONS !== undefined) {
    const custom = env.ALERT_AUDIT_ACTIONS.split(",")
      .map((a) => a.trim())
      .filter(Boolean);
    if (custom.length > 0) return custom;
  }
  return [...DEFAULT_ALERT_ACTIONS];
}

function formatAlert(row: AlertRow): string {
  let detail = row.detail ?? "";
  if (detail.length > DETAIL_SNIPPET_MAX) detail = `${detail.slice(0, DETAIL_SNIPPET_MAX)}…`;
  return [
    `${ACTION_EMOJI[row.action] ?? "⚠️"} gpot audit: ${row.action}`,
    `${row.entity_type} #${row.entity_id} · actor user #${row.actor_user_id} · ${row.created_at} UTC`,
    detail,
  ]
    .filter(Boolean)
    .join("\n");
}

async function postAlert(url: string, row: AlertRow): Promise<void> {
  const text = formatAlert(row);
  // Three webhook shapes, dispatched on host:
  //  - Discord rejects unknown fields (`text`) → { content }
  //  - Telegram needs the chat_id; pack it as ?chat_id=<id> on the secret URL
  //    and strip it from the request path. Its API reports errors as HTTP
  //    4xx/5xx, but also returns 200 with {ok:false} in some cases — so the
  //    body is checked too.
  //  - Slack (and generic receivers) → { text }
  let body: unknown;
  let target = url;
  if (url.includes("discord.com/api/webhooks")) {
    body = { content: text };
  } else if (url.includes("api.telegram.org")) {
    const parsed = new URL(url);
    const chatId = parsed.searchParams.get("chat_id");
    if (!chatId) throw new Error("Telegram ALERT_WEBHOOK_URL must carry ?chat_id=<id>");
    parsed.searchParams.delete("chat_id");
    target = parsed.toString();
    body = { chat_id: chatId, text, disable_web_page_preview: true };
  } else {
    body = { text };
  }
  const res = await fetch(target, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const resText = await res.text().catch(() => "");
  if (!res.ok || (url.includes("api.telegram.org") && !resText.includes('"ok":true'))) {
    throw new Error(`alert webhook ${res.status}: ${resText.slice(0, 200)}`);
  }
}

/** Returns the number of alerts delivered this tick. No-op without
 *  ALERT_WEBHOOK_URL. Runs inside the scheduled handler's waitUntil, so
 *  awaiting D1/KV/fetch here is free with respect to request latency. */
export async function alertOnNewAuditEvents(env: Env): Promise<number> {
  const url = env.ALERT_WEBHOOK_URL;
  if (!url) return 0;
  const actions = resolveActions(env);

  const cursorRaw = await env.SESSIONS.get(CURSOR_KEY);

  // First run (or a corrupted cursor): baseline at the current head WITHOUT
  // alerting — deploying this must not replay the append-only audit history
  // as an alert storm. (Note: Number(null) is 0, so the null check must come
  // before any numeric parsing.)
  if (cursorRaw === null || !Number.isFinite(Number(cursorRaw))) {
    const head = await env.DB.prepare("SELECT MAX(id) AS max_id FROM audit_log").first<{
      max_id: number | null;
    }>();
    if (head?.max_id != null) await env.SESSIONS.put(CURSOR_KEY, String(head.max_id));
    return 0;
  }
  const cursorId = Number(cursorRaw);

  const placeholders = actions.map(() => "?").join(",");
  const { results } = await env.DB.prepare(
    `SELECT id, created_at, actor_user_id, action, entity_type, entity_id, detail
     FROM audit_log
     WHERE id > ? AND action IN (${placeholders})
     ORDER BY id
     LIMIT ${MAX_ROWS_PER_TICK}`,
  )
    .bind(cursorId, ...actions)
    .all<AlertRow>();

  let alerted = 0;
  let lastDeliveredId = cursorId;
  for (const row of results) {
    try {
      await postAlert(url, row);
      alerted += 1;
      lastDeliveredId = row.id;
    } catch (err) {
      console.error("[alerts] webhook delivery failed:", err);
      break; // leave the cursor here; this row retries on the next tick
    }
  }
  if (lastDeliveredId > cursorId) {
    await env.SESSIONS.put(CURSOR_KEY, String(lastDeliveredId));
  }
  return alerted;
}
