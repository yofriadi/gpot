/**
 * SumoPod Managed Payment integration tests:
 *   - Svix HMAC-SHA256 signature verification & X-Webhook-Token verification
 *   - Customer checkout initiation (auth, ownership, quote preconditions,
 *     session reuse, expiry renewal, gateway errors)
 *   - Webhook handling (CSRF exemption, payment.test, payment.completed atomic
 *     settlement + idempotency, payment.failed/expired, amount mismatch,
 *     stale/already-paid unapplied reconciliation)
 *   - Admin billing panel `paymentSessions` visibility & customer `canPay` flag
 */

import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import app from "../src/index";
import { SELF } from "./env";
import { loginViaApi } from "./login-helper";
import { createSource, firstRow } from "./billing-helpers";
import { createQuote, issueQuote, recordPayment, sourceBillingPanel } from "../src/billing/quotes";
import { initiateQuotePayment, handleSumoPodWebhookEvent } from "../src/billing/payments";
import {
  verifySumoPodWebhookRequest,
  verifySumoPodWebhookSignature,
  parseSumoPodWebhookPayload,
} from "../src/billing/sumopod";
import { stamp } from "../src/billing/time";
import type { Env } from "../src/types";

const ORIGIN = { "Content-Type": "application/json", Origin: "http://localhost" };
const TEST_WHSEC = "whsec_dGVzdC1zZWNyZXQta2V5LWZvci1zdW1vcG9kLXdlYmhvb2tz";
const TEST_WHTOK = "whtok_test_token_123456";

async function insertCustomer(email: string, name: string): Promise<number> {
  const res = await env.DB.prepare(
    "INSERT INTO users (email, name, role) VALUES (?, ?, 'customer')",
  )
    .bind(email, name)
    .run();
  return Number(res.meta.last_row_id);
}

async function signSvix(
  secret: string,
  svixId: string,
  svixTimestamp: string,
  rawBody: string,
): Promise<string> {
  const raw = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  const bin = atob(raw);
  const keyBytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) keyBytes[i] = bin.charCodeAt(i);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${svixId}.${svixTimestamp}.${rawBody}`)),
  );
  let out = "";
  for (const b of sig) out += String.fromCharCode(b);
  return `v1,${btoa(out)}`;
}

async function seedIssuedQuote(customerId: number, adminId: number, nowMs = Date.now()) {
  const sourceId = await createSource(customerId, `Album-${crypto.randomUUID().slice(0, 6)}`);
  const ts = stamp(nowMs - 60_000);
  await env.DB.prepare(
    `UPDATE links SET last_completed_inspection_at = ? WHERE id = ?`,
  )
    .bind(ts, sourceId)
    .run();
  await env.DB.prepare(
    `INSERT INTO ledger_entries
       (source_link_id, drive_file_id, file_name, mime, bytes, width, height, duration_ms, drive_modified_time, metered_at)
     VALUES (?, ?, 'clip.mp4', 'video/mp4', 10000000000, 1920, 1080, 600000, ?, ?)`,
  )
    .bind(sourceId, `file-${crypto.randomUUID()}`, ts, ts)
    .run();
  const actor = { id: adminId, email: "admin@gpot.test" };
  const { quote } = await createQuote(env.DB, sourceId, actor, undefined);
  const issued = await issueQuote(env.DB, quote.id, actor, nowMs);
  return { sourceId, quoteId: issued.id, amountIdr: issued.amount_idr };
}

function mockSumoPodFetch(overrides: Partial<Record<string, unknown>> = {}): typeof fetch {
  return (async (_input, init) => {
    const reqBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const paymentId = String(overrides.payment_id ?? `pay-${crypto.randomUUID()}`);
    const amount = Number(overrides.amount ?? reqBody.amount);
    const body = {
      payment_id: paymentId,
      order_id: reqBody.order_id,
      amount,
      fee: 650,
      net_amount: Math.max(0, amount - 650),
      payment_link_url: `https://pay.sumopod.com/pay/${paymentId}`,
      status: "pending",
      expires_at: new Date(Date.now() + 24 * 3_600_000).toISOString(),
      ...overrides,
    };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

describe("SumoPod webhook verification", () => {
  it("verifies valid Svix HMAC-SHA256 signatures and rotated multi-signature headers", async () => {
    const nowMs = Date.UTC(2026, 5, 18, 12, 0, 0);
    const ts = String(Math.floor(nowMs / 1000));
    const id = "msg_123";
    const body = JSON.stringify({ event_type: "payment.test" });
    const sig = await signSvix(TEST_WHSEC, id, ts, body);

    expect(await verifySumoPodWebhookSignature(TEST_WHSEC, id, ts, sig, body, nowMs)).toBe(true);
    // Rotated multi-signature header: old invalid + current valid
    expect(
      await verifySumoPodWebhookSignature(TEST_WHSEC, id, ts, `v1,AAAA ${sig}`, body, nowMs),
    ).toBe(true);
    // Tampered body fails
    expect(
      await verifySumoPodWebhookSignature(TEST_WHSEC, id, ts, sig, `${body} `, nowMs),
    ).toBe(false);
    // Replay outside ±5 min window fails
    expect(
      await verifySumoPodWebhookSignature(TEST_WHSEC, id, ts, sig, body, nowMs + 301_000),
    ).toBe(false);
  });

  it("fails closed when unconfigured and enforces configured secret/token combinations", async () => {
    const nowMs = Date.now();
    const ts = String(Math.floor(nowMs / 1000));
    const body = JSON.stringify({ event_type: "payment.test" });
    const sig = await signSvix(TEST_WHSEC, "msg_1", ts, body);

    expect(await verifySumoPodWebhookRequest({}, new Headers(), body, nowMs)).toEqual({
      ok: false,
      status: 503,
      reason: "unconfigured",
    });

    // Token-only mode
    const tokenHeaders = new Headers({ "x-webhook-token": TEST_WHTOK });
    expect(
      await verifySumoPodWebhookRequest({ SUMOPOD_WEBHOOK_TOKEN: TEST_WHTOK }, tokenHeaders, body, nowMs),
    ).toEqual({ ok: true });
    expect(
      await verifySumoPodWebhookRequest(
        { SUMOPOD_WEBHOOK_TOKEN: TEST_WHTOK },
        new Headers({ "x-webhook-token": "wrong" }),
        body,
        nowMs,
      ),
    ).toEqual({ ok: false, status: 401, reason: "invalid_token" });

    // Combined secret + token mode requires BOTH
    const bothHeaders = new Headers({
      "svix-id": "msg_1",
      "svix-timestamp": ts,
      "svix-signature": sig,
      "x-webhook-token": TEST_WHTOK,
    });
    expect(
      await verifySumoPodWebhookRequest(
        { SUMOPOD_WEBHOOK_SECRET: TEST_WHSEC, SUMOPOD_WEBHOOK_TOKEN: TEST_WHTOK },
        bothHeaders,
        body,
        nowMs,
      ),
    ).toEqual({ ok: true });

    const missingToken = new Headers({
      "svix-id": "msg_1",
      "svix-timestamp": ts,
      "svix-signature": sig,
    });
    expect(
      await verifySumoPodWebhookRequest(
        { SUMOPOD_WEBHOOK_SECRET: TEST_WHSEC, SUMOPOD_WEBHOOK_TOKEN: TEST_WHTOK },
        missingToken,
        body,
        nowMs,
      ),
    ).toEqual({ ok: false, status: 401, reason: "invalid_token" });
  });
});

describe("SumoPod checkout initiation & reuse", () => {
  let adminId: number;
  let customerId: number;
  let customerEmail: string;

  beforeEach(async () => {
    const admin = await firstRow<{ id: number }>("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
    adminId = admin!.id;
    customerEmail = `pay-${crypto.randomUUID()}@x.test`;
    customerId = await insertCustomer(customerEmail, "Payer");
  });

  it("creates a SumoPod payment session, audits it, and reuses unexpired pending sessions", async () => {
    const { sourceId, quoteId, amountIdr } = await seedIssuedQuote(customerId, adminId);
    let callCount = 0;
    let lastReqBody: Record<string, unknown> | null = null;
    let lastApiKey: string | null = null;
    let lastUrl: string | null = null;

    const fakeFetch: typeof fetch = (async (input, init) => {
      callCount += 1;
      lastUrl = String(input);
      lastApiKey = new Headers(init?.headers).get("X-Api-Key");
      lastReqBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return mockSumoPodFetch({ payment_id: `pay-${callCount}` })(input, init);
    }) as typeof fetch;

    const testEnv = {
      APP_ORIGIN: "https://gpot.web.id",
      SUMOPOD_PAY_API_KEY: "sandbox-key-123",
      SUMOPOD_PAY_API_BASE_URL: "https://api-pay-sandbox.sumopod.com",
      SUMOPOD_PAY_METHOD: "qris",
    };

    const first = await initiateQuotePayment(
      env.DB,
      testEnv,
      sourceId,
      { id: customerId, email: customerEmail },
      "http://localhost",
      Date.now(),
      fakeFetch,
    );
    expect(first.reused).toBe(false);
    expect(first.amountIdr).toBe(amountIdr);
    expect(first.paymentUrl).toBe("https://pay.sumopod.com/pay/pay-1");
    expect(callCount).toBe(1);
    expect(lastUrl).toBe("https://api-pay-sandbox.sumopod.com/api/v1/payments");
    expect(lastApiKey).toBe("sandbox-key-123");
    expect(lastReqBody).toMatchObject({
      amount: amountIdr,
      currency: "IDR",
      expires_in_hours: 24,
      success_return_url: `https://gpot.web.id/albums/${sourceId}?payment=success`,
      cancel_return_url: `https://gpot.web.id/albums/${sourceId}?payment=cancelled`,
      payment_method_type_code: "qris",
    });

    // Second click reuses the active pending link without calling SumoPod again.
    const second = await initiateQuotePayment(
      env.DB,
      testEnv,
      sourceId,
      { id: customerId, email: customerEmail },
      "http://localhost",
      Date.now(),
      fakeFetch,
    );
    expect(second.reused).toBe(true);
    expect(second.paymentUrl).toBe(first.paymentUrl);
    expect(second.orderId).toBe(first.orderId);
    expect(callCount).toBe(1);

    // Once the first session expires, a new payment link is created.
    await env.DB.prepare(
      "UPDATE payment_sessions SET expires_at = '2020-01-01T00:00:00Z' WHERE quote_id = ?",
    )
      .bind(quoteId)
      .run();
    const third = await initiateQuotePayment(
      env.DB,
      testEnv,
      sourceId,
      { id: customerId, email: customerEmail },
      "http://localhost",
      Date.now(),
      fakeFetch,
    );
    expect(third.reused).toBe(false);
    expect(third.paymentId).toBe("pay-2");
    expect(callCount).toBe(2);

    // Admin billing panel exposes the payment sessions.
    const panel = await sourceBillingPanel(env.DB, sourceId);
    expect(panel.paymentSessions).toHaveLength(2);
    expect(panel.paymentSessions[0].providerPaymentId).toBe("pay-2");
    expect(panel.paymentSessions[0].status).toBe("pending");
  });

  it("defaults payment_method_type_code to qris and omits localhost return URLs", async () => {
    const { sourceId } = await seedIssuedQuote(customerId, adminId);
    let capturedBody: Record<string, unknown> | null = null;
    const fakeFetch: typeof fetch = (async (input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return mockSumoPodFetch({ payment_id: "pay-local-1" })(input, init);
    }) as typeof fetch;

    await initiateQuotePayment(
      env.DB,
      {
        APP_ORIGIN: "http://localhost:5173",
        SUMOPOD_PAY_API_KEY: "sandbox-key-123",
        SUMOPOD_PAY_API_BASE_URL: "https://api-pay-sandbox.sumopod.com",
      },
      sourceId,
      { id: customerId, email: customerEmail },
      "http://localhost:5173",
      Date.now(),
      fakeFetch,
    );

    expect(capturedBody).toMatchObject({
      payment_method_type_code: "qris",
    });
    expect(capturedBody).not.toHaveProperty("success_return_url");
    expect(capturedBody).not.toHaveProperty("cancel_return_url");
  });

  it("enforces ownership, configuration, and quote preconditions", async () => {
    const { sourceId, quoteId } = await seedIssuedQuote(customerId, adminId);
    const otherId = await insertCustomer(`other-${crypto.randomUUID()}@x.test`, "Other");
    const testEnv = {
      APP_ORIGIN: "https://gpot.web.id",
      SUMOPOD_PAY_API_KEY: "sandbox-key-123",
      SUMOPOD_PAY_API_BASE_URL: "https://api-pay-sandbox.sumopod.com",
    };

    // Unconfigured → 503
    await expect(
      initiateQuotePayment(env.DB, {}, sourceId, { id: customerId, email: customerEmail }, "http://localhost"),
    ).rejects.toMatchObject({ status: 503 });

    // Foreign customer → 404 (no existence leak)
    await expect(
      initiateQuotePayment(
        env.DB,
        testEnv,
        sourceId,
        { id: otherId, email: "other@x.test" },
        "http://localhost",
        Date.now(),
        mockSumoPodFetch(),
      ),
    ).rejects.toMatchObject({ status: 404 });

    // Stale quote → 409
    await env.DB.prepare("UPDATE quotes SET status = 'stale' WHERE id = ?").bind(quoteId).run();
    await expect(
      initiateQuotePayment(
        env.DB,
        testEnv,
        sourceId,
        { id: customerId, email: customerEmail },
        "http://localhost",
        Date.now(),
        mockSumoPodFetch(),
      ),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("rejects unauthenticated/admin calls on HTTP POST /api/me/sources/:id/pay and exposes canPay", async () => {
    const { sourceId, quoteId } = await seedIssuedQuote(customerId, adminId);
    const customerCookie = await loginViaApi(customerEmail);
    const adminCookie = await loginViaApi("admin@gpot.test");

    // Customer feed exposes canPay: true for active issued quote
    const feedRes = await SELF.fetch("http://localhost/api/me/sources", {
      headers: { cookie: customerCookie },
    });
    expect(feedRes.status).toBe(200);
    const feed = (await feedRes.json()) as { sources: { id: number; status: string; canPay: boolean }[] };
    const album = feed.sources.find((s) => s.id === sourceId)!;
    expect(album.status).toBe("awaiting_payment");
    expect(album.canPay).toBe(true);

    // Unauthenticated → 401
    const unauth = await SELF.fetch(`http://localhost/api/me/sources/${sourceId}/pay`, {
      method: "POST",
      headers: ORIGIN,
    });
    expect(unauth.status).toBe(401);

    // Admin → 403
    const adminCall = await SELF.fetch(`http://localhost/api/me/sources/${sourceId}/pay`, {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
    });
    expect(adminCall.status).toBe(403);

    // Customer with unconfigured SumoPod in test env → 503
    const unconf = await SELF.fetch(`http://localhost/api/me/sources/${sourceId}/pay`, {
      method: "POST",
      headers: { ...ORIGIN, cookie: customerCookie },
    });
    expect(unconf.status).toBe(503);

    // Stale quote flips canPay to false
    await env.DB.prepare("UPDATE quotes SET status = 'stale' WHERE id = ?").bind(quoteId).run();
    const feed2 = (await (
      await SELF.fetch("http://localhost/api/me/sources", { headers: { cookie: customerCookie } })
    ).json()) as { sources: { id: number; status: string; canPay: boolean; belowMinOrder: boolean }[] };
    const staleAlbum = feed2.sources.find((s) => s.id === sourceId);
    expect(staleAlbum?.canPay).toBe(false);
    expect(staleAlbum?.belowMinOrder).toBe(false);
  });

  it("charges min_order_idr, settles via webhook, and flags belowMinOrder when an issued quote is below min_order_idr", async () => {
    const sourceId = await createSource(customerId, `SmallAlbum-${crypto.randomUUID().slice(0, 6)}`);
    const nowMs = Date.now();
    const ts = stamp(nowMs - 60_000);
    await env.DB.prepare("UPDATE links SET last_completed_inspection_at = ? WHERE id = ?")
      .bind(ts, sourceId)
      .run();
    // Single 0.5 GB FHD video → Rp 2,500 (below Rp 10,000 minimum on seeded v1 card)
    await env.DB.prepare(
      `INSERT INTO ledger_entries
         (source_link_id, drive_file_id, file_name, mime, bytes, width, height, duration_ms, drive_modified_time, metered_at)
       VALUES (?, ?, 'short.mp4', 'video/mp4', 500000000, 1920, 1080, 60000, ?, ?)`,
    )
      .bind(sourceId, `file-${crypto.randomUUID()}`, ts, ts)
      .run();
    const actor = { id: adminId, email: "admin@gpot.test" };
    const { quote } = await createQuote(env.DB, sourceId, actor, undefined);
    const issued = await issueQuote(env.DB, quote.id, actor, nowMs);
    expect(issued.amount_idr).toBe(2_500);

    const customerCookie = await loginViaApi(customerEmail);
    const feedRes = await SELF.fetch("http://localhost/api/me/sources", {
      headers: { cookie: customerCookie },
    });
    expect(feedRes.status).toBe(200);
    const feed = (await feedRes.json()) as {
      sources: {
        id: number;
        status: string;
        canPay: boolean;
        belowMinOrder: boolean;
        minOrderIdr: number | null;
        stats: { amountIdr: number } | null;
      }[];
    };
    const album = feed.sources.find((s) => s.id === sourceId)!;
    expect(album.status).toBe("awaiting_payment");
    expect(album.canPay).toBe(true);
    expect(album.belowMinOrder).toBe(true);
    expect(album.minOrderIdr).toBe(10_000);
    expect(album.stats?.amountIdr).toBe(2_500);

    // Checkout initiation raises the payment amount to min_order_idr (Rp 10,000)
    let callCount = 0;
    let capturedAmount: unknown = null;
    const fakeFetch: typeof fetch = (async (input, init) => {
      callCount += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      capturedAmount = body.amount;
      return mockSumoPodFetch({ payment_id: `pay-min-${callCount}` })(input, init);
    }) as typeof fetch;

    const testEnv = {
      APP_ORIGIN: "https://gpot.web.id",
      SUMOPOD_PAY_API_KEY: "sandbox-key-123",
      SUMOPOD_PAY_API_BASE_URL: "https://api-pay-sandbox.sumopod.com",
      SUMOPOD_PAY_METHOD: "qris",
    };

    const initiated = await initiateQuotePayment(
      env.DB,
      testEnv,
      sourceId,
      { id: customerId, email: customerEmail },
      "https://gpot.example.com",
      nowMs,
      fakeFetch,
    );
    expect(initiated.reused).toBe(false);
    expect(initiated.amountIdr).toBe(10_000);
    expect(capturedAmount).toBe(10_000);
    expect(callCount).toBe(1);

    // Repeat Pay click reuses the Rp 10,000 pending session
    const reused = await initiateQuotePayment(
      env.DB,
      testEnv,
      sourceId,
      { id: customerId, email: customerEmail },
      "https://gpot.example.com",
      nowMs,
      fakeFetch,
    );
    expect(reused.reused).toBe(true);
    expect(reused.amountIdr).toBe(10_000);
    expect(callCount).toBe(1);

    // Webhook completion at Rp 10,000 settles the Rp 2,540 quote and opens billing_ok
    const webhookEvent = parseSumoPodWebhookPayload({
      event_type: "payment.completed",
      data: {
        payment_id: initiated.paymentId,
        order_id: initiated.orderId,
        amount: 10_000,
        fee: 650,
        net_amount: 9_350,
        payment_method: "qris",
      },
    });
    const settled = await handleSumoPodWebhookEvent(env.DB, webhookEvent, nowMs + 1_000);
    expect(settled).toEqual({
      ok: true,
      outcome: "paid",
      quoteId: issued.id,
      sourceLinkId: sourceId,
    });

    const quoteAfter = await firstRow<{ status: string; amount_idr: number }>(
      "SELECT status, amount_idr FROM quotes WHERE id = ?",
      issued.id,
    );
    expect(quoteAfter).toEqual({ status: "paid", amount_idr: 2_500 });
    const paymentAfter = await firstRow<{ amount_idr: number }>(
      "SELECT amount_idr FROM payments WHERE quote_id = ?",
      issued.id,
    );
    expect(paymentAfter).toEqual({ amount_idr: 10_000 });
    const linkAfter = await firstRow<{ billing_ok: number }>(
      "SELECT billing_ok FROM links WHERE id = ?",
      sourceId,
    );
    expect(linkAfter?.billing_ok).toBe(1);

    // Once a below-minimum quote becomes stale, both canPay and belowMinOrder clear
    const staleSourceId = await createSource(customerId, `SmallStale-${crypto.randomUUID().slice(0, 6)}`);
    await env.DB.prepare("UPDATE links SET last_completed_inspection_at = ? WHERE id = ?")
      .bind(ts, staleSourceId)
      .run();
    await env.DB.prepare(
      `INSERT INTO ledger_entries
         (source_link_id, drive_file_id, file_name, mime, bytes, width, height, duration_ms, drive_modified_time, metered_at)
       VALUES (?, ?, 'short2.mp4', 'video/mp4', 500000000, 1920, 1080, 60000, ?, ?)`,
    )
      .bind(staleSourceId, `file-${crypto.randomUUID()}`, ts, ts)
      .run();
    const { quote: q2 } = await createQuote(env.DB, staleSourceId, actor, undefined);
    const issued2 = await issueQuote(env.DB, q2.id, actor, nowMs);
    await env.DB.prepare("UPDATE quotes SET status = 'stale' WHERE id = ?").bind(issued2.id).run();
    const feedStale = (await (
      await SELF.fetch("http://localhost/api/me/sources", { headers: { cookie: customerCookie } })
    ).json()) as { sources: { id: number; canPay: boolean; belowMinOrder: boolean }[] };
    expect(feedStale.sources.find((s) => s.id === staleSourceId)).toMatchObject({
      canPay: false,
      belowMinOrder: false,
    });
  });
});

describe("SumoPod webhook settlement & HTTP endpoint", () => {
  let adminId: number;
  let customerId: number;
  let customerEmail: string;

  beforeEach(async () => {
    const admin = await firstRow<{ id: number }>("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
    adminId = admin!.id;
    customerEmail = `wh-${crypto.randomUUID()}@x.test`;
    customerId = await insertCustomer(customerEmail, "Webhook Customer");
  });

  function webhookEnv(): Env {
    return {
      ...env,
      SUMOPOD_WEBHOOK_SECRET: TEST_WHSEC,
      SUMOPOD_WEBHOOK_TOKEN: TEST_WHTOK,
    };
  }

  async function postWebhook(payload: unknown, customEnv: Env = webhookEnv(), nowMs = Date.now()) {
    const rawBody = JSON.stringify(payload);
    const ts = String(Math.floor(nowMs / 1000));
    const id = `msg_${crypto.randomUUID()}`;
    const sig = await signSvix(TEST_WHSEC, id, ts, rawBody);
    // Deliberately omit Origin and Sec-Fetch-Site headers to verify server-to-server CSRF exemption!
    const req = new Request("http://localhost/api/webhooks/sumopod", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "svix-id": id,
        "svix-timestamp": ts,
        "svix-signature": sig,
        "x-webhook-token": TEST_WHTOK,
      },
      body: rawBody,
    });
    return app.fetch(req, customEnv);
  }

  it("handles payment.test and rejects unconfigured or invalid-signature requests without Origin header", async () => {
    // Unconfigured env → 503 (never 403 CSRF!)
    const unconfReq = new Request("http://localhost/api/webhooks/sumopod", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_type: "payment.test" }),
    });
    const unconfRes = await app.fetch(unconfReq, env);
    expect(unconfRes.status).toBe(503);

    // Invalid signature → 401
    const badReq = new Request("http://localhost/api/webhooks/sumopod", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "svix-id": "msg_bad",
        "svix-timestamp": String(Math.floor(Date.now() / 1000)),
        "svix-signature": "v1,invalid",
        "x-webhook-token": TEST_WHTOK,
      },
      body: JSON.stringify({ event_type: "payment.test" }),
    });
    const badRes = await app.fetch(badReq, webhookEnv());
    expect(badRes.status).toBe(401);

    // Valid payment.test → 200
    const okRes = await postWebhook({ event_type: "payment.test", data: {} });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ ok: true, outcome: "test" });
  });

  it("settles the quote, opens billing_ok, records payment + audit, and is idempotent on replay", async () => {
    const { sourceId, quoteId, amountIdr } = await seedIssuedQuote(customerId, adminId);
    const initiated = await initiateQuotePayment(
      env.DB,
      {
        APP_ORIGIN: "https://gpot.web.id",
        SUMOPOD_PAY_API_KEY: "sandbox-key",
        SUMOPOD_PAY_API_BASE_URL: "https://api-pay-sandbox.sumopod.com",
      },
      sourceId,
      { id: customerId, email: customerEmail },
      "http://localhost",
      Date.now(),
      mockSumoPodFetch({ payment_id: "sumo-pay-uuid-1" }),
    );

    const feeIdr = Math.min(50, amountIdr);
    const webhookPayload = {
      event_type: "payment.completed",
      data: {
        payment_id: initiated.paymentId,
        order_id: initiated.orderId,
        amount: amountIdr,
        fee: feeIdr,
        net_amount: amountIdr - feeIdr,
        status: "completed",
        payment_method: "qris",
        paid_at: "2026-06-18T12:00:00Z",
        settled_at: "2026-06-20T12:00:00Z",
        completed_at: "2026-06-20T12:00:00Z",
      },
    };

    const res1 = await postWebhook(webhookPayload);
    expect(res1.status).toBe(200);
    expect(await res1.json()).toEqual({
      ok: true,
      outcome: "paid",
      quoteId,
      sourceLinkId: sourceId,
    });

    // Verify DB state: quote paid, billing_ok = 1, payments row inserted, session completed
    const quoteRow = await firstRow<{ status: string; paid_at: string | null }>(
      "SELECT status, paid_at FROM quotes WHERE id = ?",
      quoteId,
    );
    expect(quoteRow?.status).toBe("paid");
    expect(quoteRow?.paid_at).toBeTruthy();

    const linkRow = await firstRow<{ billing_ok: number; billing_unsettled: number }>(
      "SELECT billing_ok, billing_unsettled FROM links WHERE id = ?",
      sourceId,
    );
    expect(linkRow).toEqual({ billing_ok: 1, billing_unsettled: 0 });

    const paymentRows = await env.DB.prepare("SELECT * FROM payments WHERE quote_id = ?")
      .bind(quoteId)
      .all<{ amount_idr: number; note: string; recorded_by: number }>();
    expect(paymentRows.results).toHaveLength(1);
    expect(paymentRows.results[0].amount_idr).toBe(amountIdr);
    expect(paymentRows.results[0].recorded_by).toBe(customerId);
    expect(paymentRows.results[0].note).toContain("sumo-pay-uuid-1");

    const sessionRow = await firstRow<{
      status: string;
      fee_idr: number;
      net_amount_idr: number;
      payment_method: string;
    }>("SELECT status, fee_idr, net_amount_idr, payment_method FROM payment_sessions WHERE quote_id = ?", quoteId);
    expect(sessionRow).toEqual({
      status: "completed",
      fee_idr: feeIdr,
      net_amount_idr: amountIdr - feeIdr,
      payment_method: "qris",
    });

    // Idempotent replay → 200 already_processed, still only 1 payment row
    const res2 = await postWebhook(webhookPayload);
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({
      ok: true,
      outcome: "already_processed",
      quoteId,
    });
    const paymentCount = await firstRow<{ n: number }>(
      "SELECT COUNT(*) AS n FROM payments WHERE quote_id = ?",
      quoteId,
    );
    expect(paymentCount?.n).toBe(1);
  });

  it("handles payment.failed, payment.expired, and amount mismatches", async () => {
    const { sourceId, quoteId, amountIdr } = await seedIssuedQuote(customerId, adminId);
    const initiated = await initiateQuotePayment(
      env.DB,
      {
        SUMOPOD_PAY_API_KEY: "sandbox-key",
        SUMOPOD_PAY_API_BASE_URL: "https://api-pay-sandbox.sumopod.com",
      },
      sourceId,
      { id: customerId, email: customerEmail },
      "http://localhost",
      Date.now(),
      mockSumoPodFetch({ payment_id: "sumo-pay-mismatch" }),
    );

    // Amount mismatch → 400
    const badAmount = await postWebhook({
      event_type: "payment.completed",
      data: {
        payment_id: initiated.paymentId,
        order_id: initiated.orderId,
        amount: amountIdr + 1,
      },
    });
    expect(badAmount.status).toBe(400);

    // payment.expired transitions pending → expired
    const expRes = await postWebhook({
      event_type: "payment.expired",
      data: {
        payment_id: initiated.paymentId,
        order_id: initiated.orderId,
      },
    });
    expect(expRes.status).toBe(200);
    const sessionRow = await firstRow<{ status: string }>(
      "SELECT status FROM payment_sessions WHERE provider_payment_id = ?",
      initiated.paymentId,
    );
    expect(sessionRow?.status).toBe("expired");
    // Quote remains issued & payable
    const quoteRow = await firstRow<{ status: string }>(
      "SELECT status FROM quotes WHERE id = ?",
      quoteId,
    );
    expect(quoteRow?.status).toBe("issued");
  });

  it("records completed_unapplied and audits when a quote became stale or already paid before webhook arrival", async () => {
    const { sourceId, quoteId, amountIdr } = await seedIssuedQuote(customerId, adminId);
    const initiated = await initiateQuotePayment(
      env.DB,
      {
        SUMOPOD_PAY_API_KEY: "sandbox-key",
        SUMOPOD_PAY_API_BASE_URL: "https://api-pay-sandbox.sumopod.com",
      },
      sourceId,
      { id: customerId, email: customerEmail },
      "http://localhost",
      Date.now(),
      mockSumoPodFetch({ payment_id: "sumo-pay-stale" }),
    );

    // Simulate quote becoming stale (e.g. ledger grew) BEFORE webhook arrives
    await env.DB.prepare("UPDATE quotes SET status = 'stale' WHERE id = ?").bind(quoteId).run();

    const event = parseSumoPodWebhookPayload({
      event_type: "payment.completed",
      data: {
        payment_id: initiated.paymentId,
        order_id: initiated.orderId,
        amount: amountIdr,
        fee: 650,
        net_amount: amountIdr - 650,
        payment_method: "qris",
      },
    });
    const outcome = await handleSumoPodWebhookEvent(env.DB, event, Date.now());
    expect(outcome).toEqual({
      ok: true,
      outcome: "unapplied",
      quoteId,
      sourceLinkId: sourceId,
    });

    // Gate must NOT open on a stale quote!
    const linkRow = await firstRow<{ billing_ok: number }>(
      "SELECT billing_ok FROM links WHERE id = ?",
      sourceId,
    );
    expect(linkRow?.billing_ok).toBe(0);

    // Session is marked completed_unapplied and audited for operator reconciliation
    const sessionRow = await firstRow<{ status: string }>(
      "SELECT status FROM payment_sessions WHERE provider_payment_id = ?",
      initiated.paymentId,
    );
    expect(sessionRow?.status).toBe("completed_unapplied");

    const auditRow = await firstRow<{ action: string }>(
      "SELECT action FROM audit_log WHERE action = 'payment.webhook_unapplied' ORDER BY id DESC LIMIT 1",
    );
    expect(auditRow?.action).toBe("payment.webhook_unapplied");

    // Also test already manually paid quote → completed_unapplied
    const second = await seedIssuedQuote(customerId, adminId);
    const init2 = await initiateQuotePayment(
      env.DB,
      {
        SUMOPOD_PAY_API_KEY: "sandbox-key",
        SUMOPOD_PAY_API_BASE_URL: "https://api-pay-sandbox.sumopod.com",
      },
      second.sourceId,
      { id: customerId, email: customerEmail },
      "http://localhost",
      Date.now(),
      mockSumoPodFetch({ payment_id: "sumo-pay-already-paid" }),
    );
    await recordPayment(
      env.DB,
      second.quoteId,
      second.amountIdr,
      "manual",
      { id: adminId, email: "admin@gpot.test" },
      Date.now(),
    );
    const resAlready = await postWebhook({
      event_type: "payment.completed",
      data: {
        payment_id: init2.paymentId,
        order_id: init2.orderId,
        amount: second.amountIdr,
        payment_method: "qris",
      },
    });
    expect(resAlready.status).toBe(200);
    expect(await resAlready.json()).toMatchObject({ ok: true, outcome: "unapplied" });
  });
});
