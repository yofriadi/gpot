import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { alertOnNewAuditEvents, DEFAULT_ALERT_ACTIONS } from "../src/alerts";
import { createCustomer } from "./billing-helpers";
import type { Env } from "../src/types";

// Exercises the real production alert scan against the real D1/KV engine;
// only the outbound webhook HTTP responses are synthetic.

const CURSOR_KEY = "alert:audit:last_id";

let posts: { url: URL; body: Record<string, string>; status: number }[];
let nextStatus: number;

const alertEnv = (over: Partial<Env> = {}): Env => ({
  DB: env.DB,
  SESSIONS: env.SESSIONS,
  ALERT_WEBHOOK_URL: "https://hooks.slack.com/services/T/B/X",
  ...over,
});

beforeEach(async () => {
  posts = [];
  nextStatus = 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      posts.push({
        url,
        body: JSON.parse(String(init?.body)) as Record<string, string>,
        status: nextStatus,
      });
      if (nextStatus >= 400) {
        nextStatus = 200; // only the immediate request fails
        return new Response("server_error", { status: 500 });
      }
      // Slack replies plain-text "ok"; Telegram replies {"ok":true} — the
      // JSON body satisfies both code paths.
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await env.SESSIONS.delete(CURSOR_KEY);
});

async function insertAudit(
  actorId: number,
  action: string,
  entityId = "1",
  entityType = "payment",
  detail: Record<string, unknown> = {},
): Promise<number> {
  const res = await env.DB.prepare(
    "INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(actorId, action, entityType, entityId, JSON.stringify(detail))
    .run();
  return Number(res.meta.last_row_id);
}

const cursor = async () => env.SESSIONS.get(CURSOR_KEY);
const headId = async () => {
  const row = await env.DB.prepare("SELECT MAX(id) AS max_id FROM audit_log").first<{
    max_id: number;
  }>();
  return String(row!.max_id);
};

it("first run baselines at the audit head without alerting existing rows", async () => {
  const actor = await createCustomer();
  await insertAudit(actor, "payment.webhook_unapplied");
  await expect(alertOnNewAuditEvents(alertEnv())).resolves.toBe(0);
  expect(posts).toEqual([]);
  expect(await cursor()).toBe(await headId());
});

it("alerts new critical rows with action, entity, actor and detail, then advances the cursor", async () => {
  const actor = await createCustomer();
  await insertAudit(actor, "payment.record"); // baseline head below the alert
  await alertOnNewAuditEvents(alertEnv());
  expect(posts).toEqual([]);

  const id = await insertAudit(actor, "payment.webhook_unapplied", "42", "payment", {
    orderId: "ord-1",
    amountIdr: 150000,
  });
  await expect(alertOnNewAuditEvents(alertEnv())).resolves.toBe(1);
  expect(posts).toHaveLength(1);
  expect(posts[0].url.href).toBe("https://hooks.slack.com/services/T/B/X");
  expect(posts[0].body.text).toContain("payment.webhook_unapplied");
  expect(posts[0].body.text).toContain("payment #42");
  expect(posts[0].body.text).toContain(`user #${actor}`);
  expect(posts[0].body.text).toContain("ord-1");
  expect(await cursor()).toBe(String(id));

  // The same tick again is silent — the cursor prevents duplicates.
  await expect(alertOnNewAuditEvents(alertEnv())).resolves.toBe(0);
  expect(posts).toHaveLength(1);
});

it("ignores non-critical actions", async () => {
  const actor = await createCustomer();
  await insertAudit(actor, "quote.issue", "7", "quote");
  await insertAudit(actor, "user.edit", "3", "user");
  await expect(alertOnNewAuditEvents(alertEnv())).resolves.toBe(0);
  expect(posts).toEqual([]);
});

it("alerts new orders: checkout create and settled payment with their icons", async () => {
  const actor = await createCustomer();
  await alertOnNewAuditEvents(alertEnv()); // baseline
  await insertAudit(actor, "payment.checkout_create", "11", "payment", {
    orderId: "ord-2",
    amountIdr: 250000,
  });
  await insertAudit(actor, "payment.record", "12", "payment", {
    orderId: "ord-3",
    amountIdr: 250000,
  });
  await expect(alertOnNewAuditEvents(alertEnv())).resolves.toBe(2);
  expect(posts).toHaveLength(2);
  expect(posts[0].body.text).toContain("🛒 gpot audit: payment.checkout_create");
  expect(posts[0].body.text).toContain("ord-2");
  expect(posts[1].body.text).toContain("💰 gpot audit: payment.record");
  expect(posts[1].body.text).toContain("ord-3");
});

it("respects the ALERT_AUDIT_ACTIONS override", async () => {
  const actor = await createCustomer();
  await insertAudit(actor, "inspection.fail", "9", "inspection");
  const envOverride = alertEnv({ ALERT_AUDIT_ACTIONS: "ledger.change" });
  await expect(alertOnNewAuditEvents(envOverride)).resolves.toBe(0);
  expect(posts).toEqual([]);
  await insertAudit(actor, "ledger.change", "3", "ledger_entry");
  await expect(alertOnNewAuditEvents(envOverride)).resolves.toBe(1);
  expect(posts[0].body.text).toContain("ledger.change");
});

it("Discord webhooks receive content, not text", async () => {
  const actor = await createCustomer();
  await alertOnNewAuditEvents(alertEnv()); // baseline
  await insertAudit(actor, "payment.session_failed", "5");
  await expect(
    alertOnNewAuditEvents(
      alertEnv({ ALERT_WEBHOOK_URL: "https://discord.com/api/webhooks/123/abc" }),
    ),
  ).resolves.toBe(1);
  expect(posts[0].body.content).toContain("payment.session_failed");
  expect(posts[0].body.text).toBeUndefined();
});

it("Telegram webhooks send chat_id + text and require an ok body", async () => {
  const actor = await createCustomer();
  await alertOnNewAuditEvents(alertEnv()); // baseline
  await insertAudit(actor, "payment.session_expired", "5");
  const tgUrl = "https://api.telegram.org/bot123:ABC/sendMessage?chat_id=-100999";
  await expect(alertOnNewAuditEvents(alertEnv({ ALERT_WEBHOOK_URL: tgUrl }))).resolves.toBe(1);
  expect(posts).toHaveLength(1);
  expect(posts[0].url.href).toBe("https://api.telegram.org/bot123:ABC/sendMessage");
  expect(posts[0].body.chat_id).toBe("-100999");
  expect(posts[0].body.text).toContain("payment.session_expired");

  // Telegram can return 200 with {ok:false} — treat that as a failed delivery
  // so the row retries next tick.
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: false, description: "chat not found" }), { status: 200 }),
    ),
  );
  await insertAudit(actor, "payment.session_failed", "6");
  await expect(alertOnNewAuditEvents(alertEnv({ ALERT_WEBHOOK_URL: tgUrl }))).resolves.toBe(0);
});

it("Telegram URL without chat_id fails delivery and retries next tick", async () => {
  const actor = await createCustomer();
  await alertOnNewAuditEvents(alertEnv()); // baseline
  const id = await insertAudit(actor, "payment.webhook_unapplied", "7");
  const badUrl = "https://api.telegram.org/bot123:ABC/sendMessage";
  await expect(alertOnNewAuditEvents(alertEnv({ ALERT_WEBHOOK_URL: badUrl }))).resolves.toBe(0);
  expect(posts).toHaveLength(0); // rejected before any HTTP call
  expect(await cursor()).not.toBe(String(id));
});

it("failed delivery leaves the cursor so the row retries next tick", async () => {
  const actor = await createCustomer();
  await alertOnNewAuditEvents(alertEnv()); // baseline
  const id = await insertAudit(actor, "payment.webhook_unapplied", "11");

  nextStatus = 500;
  await expect(alertOnNewAuditEvents(alertEnv())).resolves.toBe(0);
  expect(posts).toHaveLength(1);
  expect(await cursor()).not.toBe(String(id));

  await expect(alertOnNewAuditEvents(alertEnv())).resolves.toBe(1);
  expect(posts).toHaveLength(2);
  expect(await cursor()).toBe(String(id));
});

it("no webhook configured is a no-op (zero HTTP calls)", async () => {
  const actor = await createCustomer();
  await insertAudit(actor, "payment.webhook_unapplied");
  await expect(alertOnNewAuditEvents({ DB: env.DB, SESSIONS: env.SESSIONS })).resolves.toBe(0);
  expect(posts).toEqual([]);
  expect(DEFAULT_ALERT_ACTIONS.length).toBeGreaterThan(0);
});
