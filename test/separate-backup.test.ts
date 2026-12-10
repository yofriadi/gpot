/**
 * Separate backup add-on tests:
 *   - Pure pricing calculation (default half-price vs custom separate backup rate card)
 *   - Admin separate backup rate card versioning & auth
 *   - Customer album feed eligibility + live breakdown preview endpoint
 *   - SumoPod checkout initiation, reuse, price-change guard, and webhook settlement
 *   - Admin manual payment, completion, billing panel, and links list visibility
 */

import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import app from "../src/index";
import { SELF } from "./env";
import { loginViaApi } from "./login-helper";
import { createSource, firstRow } from "./billing-helpers";
import { createQuote, issueQuote, recordPayment, sourceBillingPanel } from "../src/billing/quotes";
import {
  cancelSeparateBackupDownloadRequest,
  completeSeparateBackupOrder,
  computeDownloadQuota,
  computeHalfDefaultSeparateBackup,
  computeRateCardSeparateBackup,
  createSeparateBackupDownloadRequest,
  expireSeparateBackupDownloadRequest,
  fulfillSeparateBackupDownloadRequest,
  grantSeparateBackupDownloadCredit,
  halveIdr,
  initiateSeparateBackupPayment,
  openSeparateBackupDownload,
  recordSeparateBackupManualPayment,
  SEPARATE_BACKUP_DOWNLOAD_WINDOW_DAYS,
} from "../src/billing/separate-backup";
import { stamp, stampDaysOffset } from "../src/billing/time";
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
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`${svixId}.${svixTimestamp}.${rawBody}`),
    ),
  );
  let out = "";
  for (const b of sig) out += String.fromCharCode(b);
  return `v1,${btoa(out)}`;
}

async function seedPaidSource(customerId: number, adminId: number, nowMs = Date.now()) {
  const sourceId = await createSource(customerId, `SB-Album-${crypto.randomUUID().slice(0, 6)}`);
  const ts = stamp(nowMs - 60_000);
  await env.DB.prepare("UPDATE links SET last_completed_inspection_at = ? WHERE id = ?")
    .bind(ts, sourceId)
    .run();
  // Insert 10 phone photos (4000x3000 = 12MP, 4-14MP bucket) + 1 1080p video (2 min)
  for (let i = 0; i < 10; i++) {
    await env.DB.prepare(
      `INSERT INTO ledger_entries
         (source_link_id, drive_file_id, file_name, mime, bytes, width, height, duration_ms, drive_modified_time, metered_at)
       VALUES (?, ?, ?, 'image/jpeg', 4000000, 4000, 3000, NULL, ?, ?)`,
    )
      .bind(sourceId, `photo-${i}-${crypto.randomUUID()}`, `p${i}.jpg`, ts, ts)
      .run();
  }
  await env.DB.prepare(
    `INSERT INTO ledger_entries
       (source_link_id, drive_file_id, file_name, mime, bytes, width, height, duration_ms, drive_modified_time, metered_at)
     VALUES (?, ?, 'vid.mp4', 'video/mp4', 200000000, 1920, 1080, 120000, ?, ?)`,
  )
    .bind(sourceId, `vid-${crypto.randomUUID()}`, ts, ts)
    .run();

  const actor = { id: adminId, email: "admin@gpot.test" };
  const { quote } = await createQuote(env.DB, sourceId, actor, undefined);
  const issued = await issueQuote(env.DB, quote.id, actor, nowMs - 10_000);
  await recordPayment(env.DB, issued.id, issued.amount_idr, "seed", actor, nowMs);
  return { sourceId, quoteId: issued.id, amountIdr: issued.amount_idr };
}

function mockSumoPodFetch(overrides: Partial<Record<string, unknown>> = {}): typeof fetch {
  return (async (_input, init) => {
    const reqBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const paymentId = String(overrides.payment_id ?? `sb-pay-${crypto.randomUUID()}`);
    const amount = Number(overrides.amount ?? reqBody.amount);
    const body = {
      payment_id: paymentId,
      order_id: reqBody.order_id,
      amount,
      fee: 300,
      net_amount: Math.max(0, amount - 300),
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

describe("Separate backup pricing unit tests", () => {
  it("halves positive IDR amounts safely with minimum Rp 1", () => {
    expect(halveIdr(0)).toBe(0);
    expect(halveIdr(1)).toBe(1);
    expect(halveIdr(25)).toBe(12);
    expect(halveIdr(2_500)).toBe(1_250);
    expect(halveIdr(50_000)).toBe(25_000);
  });

  it("computes per-tier half-price breakdown from a 4-tier v2 base quote", () => {
    const result = computeHalfDefaultSeparateBackup({
      photoCount: 120,
      videoCount: 2,
      amountIdr: 5_100,
      fixedFeeIdr: 0,
      itemsIdr: 5_100,
      bytesIdr: 0,
      itemBreakdown: {
        v: 2,
        rateCard: {
          photoBucket1Idr: 12,
          photoBucket2Idr: 25,
          photoBucket3Idr: 50,
          photoBucket4Idr: 100,
          videoPerMinuteIdr: 20,
          videoCeilingPerGbIdr: 1_500,
        },
        photos: [0, 100, 20, 0], // 2500 + 1000 = 3500
        videos: [0, 2, 0],
        videoMinutes: [0, 50, 0],
        videoDurationIdr: [0, 1_600, 0],
        videoChargedIdr: [0, 1_600, 0],
        videoCeilingBound: 0,
        bytesBrackets: [0, 0, 0, 0],
      },
    });
    expect(result.pricingMode).toBe("half_default");
    expect(result.rateCardVersion).toBeNull();
    expect(result.hasItemDetail).toBe(true);
    expect(result.photoChargesIdr).toEqual([0, 1_250, 500, 0]);
    expect(result.videoChargesIdr).toEqual([0, 800, 0]);
    expect(result.amountIdr).toBe(2_550);
    expect(result.originalAmountIdr).toBe(5_100);
  });

  it("computes custom separate backup rate card breakdown directly from ledger rows", () => {
    const result = computeRateCardSeparateBackup(
      [
        { mime: "image/jpeg", width: 4000, height: 3000, durationMs: null, bytes: 4_000_000 },
        { mime: "image/jpeg", width: 6000, height: 4000, durationMs: null, bytes: 8_000_000 },
        { mime: "video/mp4", width: 1920, height: 1080, durationMs: 120_000, bytes: 200_000_000 },
      ],
      {
        photoBucket1Idr: 10,
        photoBucket2Idr: 20,
        photoBucket3Idr: 40,
        photoBucket4Idr: 80,
        videoPerMinuteIdr: 16,
        videoCeilingPerGbIdr: 1_000,
      },
      3,
      5_000,
    );
    expect(result.pricingMode).toBe("rate_card");
    expect(result.rateCardVersion).toBe(3);
    expect(result.photos).toEqual([0, 1, 1, 0]);
    expect(result.photoChargesIdr).toEqual([0, 20, 40, 0]);
    // 2 min * 16 * 1.5 = 48
    expect(result.videoChargesIdr).toEqual([0, 48, 0]);
    expect(result.amountIdr).toBe(108);
    expect(result.originalAmountIdr).toBe(5_000);
  });
});

describe("Separate backup rate card, customer preview, checkout & webhook flow", () => {
  let adminId: number;
  let customerId: number;
  let customerEmail: string;

  beforeEach(async () => {
    // Ensure clean separate backup tables for each test so default-half behavior is deterministic
    await env.DB.prepare("DELETE FROM separate_backup_download_requests").run();
    await env.DB.prepare("DELETE FROM separate_backup_payment_sessions").run();
    await env.DB.prepare("DELETE FROM separate_backup_orders").run();
    await env.DB.prepare("DELETE FROM separate_backup_rate_cards").run();

    const admin = await firstRow<{ id: number }>("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
    adminId = admin!.id;
    customerEmail = `sb-${crypto.randomUUID()}@x.test`;
    customerId = await insertCustomer(customerEmail, "Backup Customer");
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

  it("defaults to half price when no separate backup rate card is set, and switches when admin sets one", async () => {
    const { sourceId, amountIdr } = await seedPaidSource(customerId, adminId);
    const customerCookie = await loginViaApi(customerEmail);
    const adminCookie = await loginViaApi("admin@gpot.test");

    // Feed shows separateBackup available with half_default pricing
    const feedRes = await SELF.fetch("http://localhost/api/me/sources", {
      headers: { cookie: customerCookie },
    });
    expect(feedRes.status).toBe(200);
    const feed = (await feedRes.json()) as {
      sources: {
        id: number;
        separateBackup: { status: string; pricingMode: string; amountIdr: number | null } | null;
      }[];
    };
    const album = feed.sources.find((s) => s.id === sourceId)!;
    expect(album.separateBackup).toEqual({
      status: "available",
      pricingMode: "half_default",
      amountIdr: null,
      paidAt: null,
      completedAt: null,
      downloadStatus: "none",
    });

    // Preview endpoint returns half of paid quote breakdown
    const previewRes = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup`,
      { headers: { cookie: customerCookie } },
    );
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      status: string;
      canPay: boolean;
      pricingMode: string;
      rateCardVersion: number | null;
      originalAmountIdr: number;
      amountIdr: number;
    };
    expect(preview.status).toBe("available");
    expect(preview.canPay).toBe(true);
    expect(preview.pricingMode).toBe("half_default");
    expect(preview.rateCardVersion).toBeNull();
    expect(preview.originalAmountIdr).toBe(amountIdr);
    expect(preview.amountIdr).toBeLessThanOrEqual(Math.ceil(amountIdr / 2));
    expect(preview.amountIdr).toBeGreaterThan(0);

    // Customer cannot create a separate backup rate card (403)
    const forbidden = await SELF.fetch("http://localhost/api/billing/separate-backup-rate-cards", {
      method: "POST",
      headers: { ...ORIGIN, cookie: customerCookie },
      body: JSON.stringify({
        photo_bucket_1_idr: 5,
        photo_bucket_2_idr: 10,
        photo_bucket_3_idr: 20,
        photo_bucket_4_idr: 40,
        video_per_minute_idr: 8,
        video_ceiling_per_gb_idr: 500,
      }),
    });
    expect(forbidden.status).toBe(403);

    // Admin creates a custom separate backup rate card
    const createRc = await SELF.fetch("http://localhost/api/billing/separate-backup-rate-cards", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({
        photo_bucket_1_idr: 5,
        photo_bucket_2_idr: 15,
        photo_bucket_3_idr: 30,
        photo_bucket_4_idr: 60,
        video_per_minute_idr: 12,
        video_ceiling_per_gb_idr: 800,
      }),
    });
    expect(createRc.status).toBe(201);
    const rcRow = (await createRc.json()) as { version: number; photoBucket2Idr: number };
    expect(rcRow.photoBucket2Idr).toBe(15);

    // Now preview switches to rate_card mode!
    // 10 photos (4-14MP) * 15 = 150 + 1 video 1080p (2 min * 12 * 1.5 = 36) = 186
    const previewRes2 = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup`,
      { headers: { cookie: customerCookie } },
    );
    expect(previewRes2.status).toBe(200);
    const preview2 = (await previewRes2.json()) as {
      pricingMode: string;
      rateCardVersion: number;
      amountIdr: number;
    };
    expect(preview2.pricingMode).toBe("rate_card");
    expect(preview2.rateCardVersion).toBe(rcRow.version);
    expect(preview2.amountIdr).toBe(186);
  });

  it("initiates SumoPod separate backup payment, reuses active link, enforces expected amount, and settles via webhook", async () => {
    const { sourceId } = await seedPaidSource(customerId, adminId);
    const customerCookie = await loginViaApi(customerEmail);
    const adminCookie = await loginViaApi("admin@gpot.test");

    const previewRes = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup`,
      { headers: { cookie: customerCookie } },
    );
    const preview = (await previewRes.json()) as { amountIdr: number };

    const testEnv = {
      APP_ORIGIN: "https://gpot.web.id",
      SUMOPOD_PAY_API_KEY: "sandbox-key",
      SUMOPOD_PAY_API_BASE_URL: "https://api-pay-sandbox.sumopod.com",
      SUMOPOD_PAY_METHOD: "qris",
    };

    // Wrong expected amount → 409
    await expect(
      initiateSeparateBackupPayment(
        env.DB,
        testEnv,
        sourceId,
        { id: customerId, email: customerEmail },
        "http://localhost",
        preview.amountIdr + 100,
        Date.now(),
        mockSumoPodFetch(),
      ),
    ).rejects.toMatchObject({ status: 409 });

    let calls = 0;
    let capturedBody: Record<string, unknown> | null = null;
    const fakeFetch: typeof fetch = (async (input, init) => {
      calls += 1;
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return mockSumoPodFetch({ payment_id: `sb-sumo-${calls}` })(input, init);
    }) as typeof fetch;

    const first = await initiateSeparateBackupPayment(
      env.DB,
      testEnv,
      sourceId,
      { id: customerId, email: customerEmail },
      "http://localhost",
      preview.amountIdr,
      Date.now(),
      fakeFetch,
    );
    expect(first.reused).toBe(false);
    expect(first.amountIdr).toBe(preview.amountIdr);
    expect(first.orderId).toMatch(/^GPOT-SB\d+-/);
    expect(calls).toBe(1);
    expect(capturedBody).toMatchObject({
      amount: preview.amountIdr,
      success_return_url: `https://gpot.web.id/albums/${sourceId}?payment=separate_backup_success`,
      cancel_return_url: `https://gpot.web.id/albums/${sourceId}?payment=separate_backup_cancelled`,
    });

    // Repeat click reuses unexpired link
    const second = await initiateSeparateBackupPayment(
      env.DB,
      testEnv,
      sourceId,
      { id: customerId, email: customerEmail },
      "http://localhost",
      preview.amountIdr,
      Date.now(),
      fakeFetch,
    );
    expect(second.reused).toBe(true);
    expect(second.paymentUrl).toBe(first.paymentUrl);
    expect(calls).toBe(1);

    // Webhook payment.completed settles the separate backup order atomically
    const webhookPayload = {
      event_type: "payment.completed",
      data: {
        payment_id: first.paymentId,
        order_id: first.orderId,
        amount: preview.amountIdr,
        fee: 300,
        net_amount: preview.amountIdr - 300,
        payment_method: "qris",
        paid_at: "2026-06-18T12:00:00Z",
      },
    };
    const wh1 = await postWebhook(webhookPayload);
    expect(wh1.status).toBe(200);
    expect(await wh1.json()).toMatchObject({
      ok: true,
      outcome: "paid",
      sourceLinkId: sourceId,
    });

    // Idempotent webhook replay
    const wh2 = await postWebhook(webhookPayload);
    expect(wh2.status).toBe(200);
    expect(await wh2.json()).toMatchObject({ ok: true, outcome: "already_processed" });

    // Customer feed now reports separate backup as paid
    const feedAfter = (await (
      await SELF.fetch("http://localhost/api/me/sources", { headers: { cookie: customerCookie } })
    ).json()) as {
      sources: { id: number; separateBackup: { status: string; amountIdr: number } | null }[];
    };
    expect(feedAfter.sources.find((s) => s.id === sourceId)?.separateBackup).toMatchObject({
      status: "paid",
      amountIdr: preview.amountIdr,
    });

    // Second checkout attempt is rejected (already paid)
    await expect(
      initiateSeparateBackupPayment(
        env.DB,
        testEnv,
        sourceId,
        { id: customerId, email: customerEmail },
        "http://localhost",
        undefined,
        Date.now(),
        fakeFetch,
      ),
    ).rejects.toMatchObject({ status: 409 });

    // Admin billing panel & links list reflect paid separate backup, then admin marks archived
    const panel = await sourceBillingPanel(env.DB, sourceId);
    expect(panel.separateBackup.activeOrder?.status).toBe("paid");
    expect(panel.separateBackupPaymentSessions).toHaveLength(1);
    expect(panel.separateBackupPaymentSessions[0].status).toBe("completed");

    const linksRes = await SELF.fetch("http://localhost/api/links?include_cancelled=true", {
      headers: { cookie: adminCookie },
    });
    const linksBody = (await linksRes.json()) as {
      links: { id: number; separateBackupStatus: string | null }[];
    };
    expect(linksBody.links.find((l) => l.id === sourceId)?.separateBackupStatus).toBe("paid");

    const completeRes = await SELF.fetch(
      `http://localhost/api/billing/separate-backup/${panel.separateBackup.activeOrder!.id}/complete`,
      { method: "POST", headers: { ...ORIGIN, cookie: adminCookie } },
    );
    expect(completeRes.status).toBe(200);

    const linksRes2 = await SELF.fetch("http://localhost/api/links?include_cancelled=true", {
      headers: { cookie: adminCookie },
    });
    const linksBody2 = (await linksRes2.json()) as {
      links: { id: number; separateBackupStatus: string | null }[];
    };
    expect(linksBody2.links.find((l) => l.id === sourceId)?.separateBackupStatus).toBe("completed");
  });

  it("supports admin manual payment recording and blocks unpaid albums", async () => {
    const unpaidSourceId = await createSource(customerId, "Unpaid Album");
    const customerCookie = await loginViaApi(customerEmail);
    const adminCookie = await loginViaApi("admin@gpot.test");

    // Unpaid album preview → 409
    const unpaidPreview = await SELF.fetch(
      `http://localhost/api/me/sources/${unpaidSourceId}/separate-backup`,
      { headers: { cookie: customerCookie } },
    );
    expect(unpaidPreview.status).toBe(409);

    // Paid album → admin records manual separate backup payment
    const { sourceId } = await seedPaidSource(customerId, adminId);
    const previewRes = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup`,
      { headers: { cookie: customerCookie } },
    );
    const preview = (await previewRes.json()) as { amountIdr: number };

    // Wrong amount → 409
    const badManual = await SELF.fetch(
      `http://localhost/api/billing/sources/${sourceId}/separate-backup/payments`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: adminCookie },
        body: JSON.stringify({ amount_idr: preview.amountIdr + 1, note: "QRIS" }),
      },
    );
    expect(badManual.status).toBe(409);

    // Exact amount → 201
    const okManual = await SELF.fetch(
      `http://localhost/api/billing/sources/${sourceId}/separate-backup/payments`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: adminCookie },
        body: JSON.stringify({ amount_idr: preview.amountIdr, note: "QRIS-MANUAL-1" }),
      },
    );
    expect(okManual.status).toBe(201);

    // Duplicate manual payment → 409
    const dupManual = await SELF.fetch(
      `http://localhost/api/billing/sources/${sourceId}/separate-backup/payments`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: adminCookie },
        body: JSON.stringify({ amount_idr: preview.amountIdr }),
      },
    );
    expect(dupManual.status).toBe(409);
  });
});

describe("Separate backup download quota unit tests", () => {
  const T0 = Date.parse("2026-06-01T12:00:00Z");

  it("blocks requests until the separate backup order is archived (completed)", () => {
    const q = computeDownloadQuota("paid", [], 0, T0);
    expect(q.canRequest).toBe(false);
    expect(q.blockedReason).toBe("not_archived");
    expect(q.remainingInWindow).toBe(1);
  });

  it("enforces 1 request per 30-day rolling window, single active request, and lazy expiry", () => {
    // Fresh completed order → eligible
    const fresh = computeDownloadQuota("completed", [], 0, T0);
    expect(fresh.canRequest).toBe(true);
    expect(fresh.blockedReason).toBeNull();
    expect(fresh.remainingInWindow).toBe(1);
    expect(fresh.nextAvailableAt).toBeNull();

    // Pending request → blocked by active_request
    const pending = computeDownloadQuota(
      "completed",
      [{ status: "requested", expiresAt: null, usedBonusCredit: false, createdAt: stamp(T0) }],
      0,
      T0 + 60_000,
    );
    expect(pending.canRequest).toBe(false);
    expect(pending.blockedReason).toBe("active_request");
    expect(pending.usedInWindow).toBe(1);
    expect(pending.nextAvailableAt).toBe(stampDaysOffset(T0, SEPARATE_BACKUP_DOWNLOAD_WINDOW_DAYS));

    // Unexpired ready link → blocked by ready_link_active
    const ready = computeDownloadQuota(
      "completed",
      [
        {
          status: "ready",
          expiresAt: stampDaysOffset(T0, 7),
          usedBonusCredit: false,
          createdAt: stamp(T0),
        },
      ],
      0,
      T0 + 3 * 86_400_000,
    );
    expect(ready.canRequest).toBe(false);
    expect(ready.blockedReason).toBe("ready_link_active");

    // Once link expires at day 8 → lazily treated as expired, blocked by rolling rate limit
    const expiredInWindow = computeDownloadQuota(
      "completed",
      [
        {
          status: "ready",
          expiresAt: stampDaysOffset(T0, 7),
          usedBonusCredit: false,
          createdAt: stamp(T0),
        },
      ],
      0,
      T0 + 8 * 86_400_000,
    );
    expect(expiredInWindow.canRequest).toBe(false);
    expect(expiredInWindow.blockedReason).toBe("rate_limited");
    expect(expiredInWindow.nextAvailableAt).toBe(
      stampDaysOffset(T0, SEPARATE_BACKUP_DOWNLOAD_WINDOW_DAYS),
    );

    // Day 30 + 1 second → rolling window reset, eligible again
    const afterWindow = computeDownloadQuota(
      "completed",
      [
        {
          status: "expired",
          expiresAt: stampDaysOffset(T0, 7),
          usedBonusCredit: false,
          createdAt: stamp(T0),
        },
      ],
      0,
      T0 + 30 * 86_400_000 + 1_000,
    );
    expect(afterWindow.canRequest).toBe(true);
    expect(afterWindow.usedInWindow).toBe(0);
    expect(afterWindow.remainingInWindow).toBe(1);
    expect(afterWindow.nextAvailableAt).toBeNull();
  });

  it("excludes cancelled requests and honors admin bonus credits without shifting rolling reset", () => {
    // Cancelled request does not count against rolling quota
    const afterCancel = computeDownloadQuota(
      "completed",
      [{ status: "cancelled", expiresAt: null, usedBonusCredit: false, createdAt: stamp(T0) }],
      0,
      T0 + 10_000,
    );
    expect(afterCancel.canRequest).toBe(true);
    expect(afterCancel.usedInWindow).toBe(0);

    // Rate-limited in rolling window, but admin granted +1 extra credit → unlocked immediately
    const withCredit = computeDownloadQuota(
      "completed",
      [
        {
          status: "expired",
          expiresAt: stampDaysOffset(T0, 7),
          usedBonusCredit: false,
          createdAt: stamp(T0),
        },
      ],
      1,
      T0 + 10 * 86_400_000,
    );
    expect(withCredit.canRequest).toBe(true);
    expect(withCredit.extraDownloadCredits).toBe(1);
    expect(withCredit.remainingInWindow).toBe(0);
    expect(withCredit.nextAvailableAt).toBe(stampDaysOffset(T0, 30));

    // A consumed bonus credit request at day 12 does not shift the regular reset from T0+30d
    const afterBonusUsed = computeDownloadQuota(
      "completed",
      [
        {
          status: "expired",
          expiresAt: stampDaysOffset(T0, 7),
          usedBonusCredit: false,
          createdAt: stamp(T0),
        },
        {
          status: "expired",
          expiresAt: stampDaysOffset(T0, 19),
          usedBonusCredit: true,
          createdAt: stampDaysOffset(T0, 12),
        },
      ],
      0,
      T0 + 20 * 86_400_000,
    );
    expect(afterBonusUsed.canRequest).toBe(false);
    expect(afterBonusUsed.blockedReason).toBe("rate_limited");
    expect(afterBonusUsed.nextAvailableAt).toBe(stampDaysOffset(T0, 30));
  });
});

describe("Separate backup download flow, rate limiting, and admin fulfillment", () => {
  let adminId: number;
  let customerId: number;
  let customerEmail: string;
  let otherCustomerEmail: string;

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM separate_backup_download_requests").run();
    await env.DB.prepare("DELETE FROM separate_backup_payment_sessions").run();
    await env.DB.prepare("DELETE FROM separate_backup_orders").run();
    await env.DB.prepare("DELETE FROM separate_backup_rate_cards").run();

    const admin = await firstRow<{ id: number }>("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
    adminId = admin!.id;
    customerEmail = `sb-dl-${crypto.randomUUID()}@x.test`;
    customerId = await insertCustomer(customerEmail, "Download Customer");
    otherCustomerEmail = `sb-dl-other-${crypto.randomUUID()}@x.test`;
    await insertCustomer(otherCustomerEmail, "Other Customer");
  });

  async function seedCompletedSeparateBackup(nowMs = Date.now()) {
    const { sourceId } = await seedPaidSource(customerId, adminId, nowMs - 120_000);
    const customerCookie = await loginViaApi(customerEmail);
    const previewRes = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup`,
      { headers: { cookie: customerCookie } },
    );
    const preview = (await previewRes.json()) as { amountIdr: number };
    const actor = { id: adminId, email: "admin@gpot.test" };
    const paid = await recordSeparateBackupManualPayment(
      env.DB,
      sourceId,
      preview.amountIdr,
      "seed-sb",
      actor,
      nowMs - 60_000,
    );
    await completeSeparateBackupOrder(env.DB, paid.orderId, actor, nowMs - 30_000);
    return { sourceId, orderId: paid.orderId, customerCookie };
  }

  it("blocks download requests before archiving, supports full request → fulfill → open lifecycle, and enforces authz", async () => {
    const { sourceId } = await seedPaidSource(customerId, adminId);
    const customerCookie = await loginViaApi(customerEmail);
    const otherCookie = await loginViaApi(otherCustomerEmail);
    const adminCookie = await loginViaApi("admin@gpot.test");

    // No separate backup order yet → 409
    const noOrderRes = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup/downloads`,
      { method: "POST", headers: { ...ORIGIN, cookie: customerCookie }, body: JSON.stringify({}) },
    );
    expect(noOrderRes.status).toBe(409);

    // Record manual payment (paid, not yet archived) → still 409
    const previewRes = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup`,
      { headers: { cookie: customerCookie } },
    );
    const preview = (await previewRes.json()) as { amountIdr: number };
    const paid = await recordSeparateBackupManualPayment(
      env.DB,
      sourceId,
      preview.amountIdr,
      "paid-only",
      { id: adminId, email: "admin@gpot.test" },
    );
    const notArchivedRes = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup/downloads`,
      { method: "POST", headers: { ...ORIGIN, cookie: customerCookie }, body: JSON.stringify({}) },
    );
    expect(notArchivedRes.status).toBe(409);

    // Mark completed → now customer can trigger a download request
    await completeSeparateBackupOrder(env.DB, paid.orderId, {
      id: adminId,
      email: "admin@gpot.test",
    });

    const reqRes = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup/downloads`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: customerCookie },
        body: JSON.stringify({ note: "Need ZIP for client print" }),
      },
    );
    expect(reqRes.status).toBe(201);
    const reqBody = (await reqRes.json()) as {
      request: { id: number; status: string; customerNote: string | null; openPath: string | null };
      quota: { canRequest: boolean; blockedReason: string };
    };
    expect(reqBody.request.status).toBe("requested");
    expect(reqBody.request.customerNote).toBe("Need ZIP for client print");
    expect(reqBody.request.openPath).toBeNull();
    expect(reqBody.quota.canRequest).toBe(false);
    expect(reqBody.quota.blockedReason).toBe("active_request");

    // Duplicate request while pending → 409
    const dupRes = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup/downloads`,
      { method: "POST", headers: { ...ORIGIN, cookie: customerCookie }, body: JSON.stringify({}) },
    );
    expect(dupRes.status).toBe(409);

    // Customer feed shows downloadStatus = "requested"
    const feed1 = (await (
      await SELF.fetch("http://localhost/api/me/sources", { headers: { cookie: customerCookie } })
    ).json()) as {
      sources: { id: number; separateBackup: { downloadStatus: string } | null }[];
    };
    expect(feed1.sources.find((s) => s.id === sourceId)?.separateBackup?.downloadStatus).toBe(
      "requested",
    );

    // Customer cannot access admin download endpoints (403)
    const custAdminQueue = await SELF.fetch("http://localhost/api/billing/separate-backup/downloads", {
      headers: { cookie: customerCookie },
    });
    expect(custAdminQueue.status).toBe(403);

    // Admin global queue and links list show the pending download
    const queueRes = await SELF.fetch("http://localhost/api/billing/separate-backup/downloads", {
      headers: { cookie: adminCookie },
    });
    expect(queueRes.status).toBe(200);
    const queue = (await queueRes.json()) as {
      requests: { id: number; sourceLinkId: number; customerNote: string | null }[];
    };
    expect(queue.requests.some((r) => r.id === reqBody.request.id)).toBe(true);

    const linksRes = await SELF.fetch("http://localhost/api/links?include_cancelled=true", {
      headers: { cookie: adminCookie },
    });
    const linksBody = (await linksRes.json()) as {
      links: { id: number; separateBackupDownloadStatus: string | null }[];
    };
    expect(linksBody.links.find((l) => l.id === sourceId)?.separateBackupDownloadStatus).toBe(
      "requested",
    );

    // Non-HTTPS URL rejected (400) and invalid TTL rejected (400)
    const badUrl = await SELF.fetch(
      `http://localhost/api/billing/separate-backup/downloads/${reqBody.request.id}/fulfill`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: adminCookie },
        body: JSON.stringify({ download_url: "http://insecure.example/a.zip", expires_in_days: 7 }),
      },
    );
    expect(badUrl.status).toBe(400);

    const badTtl = await SELF.fetch(
      `http://localhost/api/billing/separate-backup/downloads/${reqBody.request.id}/fulfill`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: adminCookie },
        body: JSON.stringify({ download_url: "https://files.example/a.zip", expires_in_days: 99 }),
      },
    );
    expect(badTtl.status).toBe(400);

    // Admin fulfills with HTTPS link + 7-day expiry + operator note
    const fulfillRes = await SELF.fetch(
      `http://localhost/api/billing/separate-backup/downloads/${reqBody.request.id}/fulfill`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: adminCookie },
        body: JSON.stringify({
          download_url: "https://files.example/archives/album-1.zip?sig=abc",
          expires_in_days: 7,
          note: "Password: wedding-2026",
        }),
      },
    );
    expect(fulfillRes.status).toBe(200);
    const fulfilled = (await fulfillRes.json()) as {
      status: string;
      downloadUrl: string;
      operatorNote: string;
      openPath: string;
    };
    expect(fulfilled.status).toBe("ready");
    expect(fulfilled.operatorNote).toBe("Password: wedding-2026");
    expect(fulfilled.openPath).toBe(
      `/api/me/sources/${sourceId}/separate-backup/downloads/${reqBody.request.id}/open`,
    );

    // Duplicate trigger while ready link is still active → 409
    const dupReady = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup/downloads`,
      { method: "POST", headers: { ...ORIGIN, cookie: customerCookie }, body: JSON.stringify({}) },
    );
    expect(dupReady.status).toBe(409);

    // Foreign customer opening the link → 404
    const foreignOpen = await SELF.fetch(`http://localhost${fulfilled.openPath}`, {
      headers: { cookie: otherCookie },
      redirect: "manual",
    });
    expect(foreignOpen.status).toBe(404);

    // Owner opening the link → 302 with security headers and increments download_count
    const openRes = await SELF.fetch(`http://localhost${fulfilled.openPath}`, {
      headers: { cookie: customerCookie },
      redirect: "manual",
    });
    expect(openRes.status).toBe(302);
    expect(openRes.headers.get("location")).toBe(
      "https://files.example/archives/album-1.zip?sig=abc",
    );
    expect(openRes.headers.get("cache-control")).toBe("no-store");
    expect(openRes.headers.get("referrer-policy")).toBe("no-referrer");

    const panel = await sourceBillingPanel(env.DB, sourceId);
    expect(panel.separateBackup.downloadRequests[0].downloadCount).toBe(1);
    expect(panel.separateBackup.downloadRequests[0].lastDownloadedAt).not.toBeNull();
  });

  it("enforces rolling 30-day rate limit, lazy expiry, admin bonus credits, and cancel refunds", async () => {
    const T0 = Date.parse("2026-06-01T12:00:00Z");
    const { sourceId, orderId } = await seedCompletedSeparateBackup(T0);
    const adminActor = { id: adminId, email: "admin@gpot.test" };

    // Request #1 at T0
    const r1 = await createSeparateBackupDownloadRequest(env.DB, sourceId, customerId, null, T0);
    expect(r1.request.usedBonusCredit).toBe(false);

    // Admin fulfills with 7-day expiry
    await fulfillSeparateBackupDownloadRequest(
      env.DB,
      r1.request.id,
      { downloadUrl: "https://files.example/r1.zip", expiresInDays: 7 },
      adminActor,
      T0 + 3_600_000,
    );

    // Day 8: link is expired → open rejects with 410 (and lazily marks expired)
    const T_DAY8 = T0 + 8 * 86_400_000;
    await expect(
      openSeparateBackupDownload(env.DB, sourceId, r1.request.id, customerId, T_DAY8),
    ).rejects.toMatchObject({ status: 410 });

    // HTML browser open on expired link redirects cleanly to /albums/:id?download=expired
    const customerCookie = await loginViaApi(customerEmail);
    const htmlExpired = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup/downloads/${r1.request.id}/open`,
      {
        headers: { cookie: customerCookie, accept: "text/html" },
        redirect: "manual",
      },
    );
    expect(htmlExpired.status).toBe(302);
    expect(htmlExpired.headers.get("location")).toBe(`/albums/${sourceId}?download=expired`);

    // Request #2 on Day 8 inside 30-day rolling window → 429 rate-limited
    await expect(
      createSeparateBackupDownloadRequest(env.DB, sourceId, customerId, null, T_DAY8),
    ).rejects.toMatchObject({ status: 429 });

    // Admin grants +1 extra download credit → customer can immediately trigger Request #2
    const granted = await grantSeparateBackupDownloadCredit(
      env.DB,
      orderId,
      1,
      "Customer lost laptop",
      adminActor,
      T_DAY8 + 60_000,
    );
    expect(granted.extraDownloadCredits).toBe(1);

    const r2 = await createSeparateBackupDownloadRequest(
      env.DB,
      sourceId,
      customerId,
      "Urgent restore",
      T_DAY8 + 120_000,
    );
    expect(r2.request.usedBonusCredit).toBe(true);
    expect(r2.quota.extraDownloadCredits).toBe(0);

    // Admin cancels Request #2 → bonus credit is refunded (0 → 1)
    const cancelled = await cancelSeparateBackupDownloadRequest(
      env.DB,
      r2.request.id,
      "Customer cancelled",
      adminActor,
      T_DAY8 + 180_000,
    );
    expect(cancelled.refundedBonusCredit).toBe(true);

    const orderAfterCancel = await firstRow<{ extra_download_credits: number }>(
      `SELECT extra_download_credits FROM separate_backup_orders WHERE id = ${orderId}`,
    );
    expect(orderAfterCancel?.extra_download_credits).toBe(1);

    // Day 31 (past rolling window): request uses rolling slot FIRST and preserves bonus credit!
    const T_DAY31 = T0 + 31 * 86_400_000;
    const r3 = await createSeparateBackupDownloadRequest(env.DB, sourceId, customerId, null, T_DAY31);
    expect(r3.request.usedBonusCredit).toBe(false);
    expect(r3.quota.extraDownloadCredits).toBe(1);

    // Fulfill r3 then admin revokes it early → open returns 410 immediately
    await fulfillSeparateBackupDownloadRequest(
      env.DB,
      r3.request.id,
      { downloadUrl: "https://files.example/r3.zip", expiresInDays: 7 },
      adminActor,
      T_DAY31 + 1_000,
    );
    await expireSeparateBackupDownloadRequest(
      env.DB,
      r3.request.id,
      "Revoked early",
      adminActor,
      T_DAY31 + 2_000,
    );
    await expect(
      openSeparateBackupDownload(env.DB, sourceId, r3.request.id, customerId, T_DAY31 + 3_000),
    ).rejects.toMatchObject({ status: 410 });
  });
});

describe("Admin separate backup operational panel endpoint", () => {
  it("enforces admin auth, returns 404 for unknown sources, and tracks archive & download lifecycle", async () => {
    const customerEmail = `sb-panel-${crypto.randomUUID()}@gpot.test`;
    const customerId = await insertCustomer(customerEmail, "Panel Customer");
    const admin = await firstRow<{ id: number }>("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
    const adminId = admin!.id;
    const { sourceId } = await seedPaidSource(customerId, adminId);

    const customerCookie = await loginViaApi(customerEmail);
    const adminCookie = await loginViaApi("admin@gpot.test");

    // Non-admin → 403
    const forbidden = await SELF.fetch(
      `http://localhost/api/billing/sources/${sourceId}/separate-backup`,
      { headers: { cookie: customerCookie } },
    );
    expect(forbidden.status).toBe(403);

    // Non-existent source → 404
    const missing = await SELF.fetch(
      "http://localhost/api/billing/sources/999999/separate-backup",
      { headers: { cookie: adminCookie } },
    );
    expect(missing.status).toBe(404);

    // Source without paid separate backup order → activeOrder null
    const emptyRes = await SELF.fetch(
      `http://localhost/api/billing/sources/${sourceId}/separate-backup`,
      { headers: { cookie: adminCookie } },
    );
    expect(emptyRes.status).toBe(200);
    const emptyBody = (await emptyRes.json()) as {
      source: { id: number; title: string; status: string };
      activeOrder: null | { id: number; status: string };
      downloadQuota: null | { canRequest: boolean };
      downloadRequests: unknown[];
    };
    expect(emptyBody.source.id).toBe(sourceId);
    expect(emptyBody.activeOrder).toBeNull();
    expect(emptyBody.downloadQuota).toBeNull();
    expect(emptyBody.downloadRequests).toEqual([]);

    // Record separate backup manual payment → activeOrder is "paid"
    const previewRes = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup`,
      { headers: { cookie: customerCookie } },
    );
    const preview = (await previewRes.json()) as { amountIdr: number };
    const payRes = await SELF.fetch(
      `http://localhost/api/billing/sources/${sourceId}/separate-backup/payments`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: adminCookie },
        body: JSON.stringify({ amount_idr: preview.amountIdr, note: "QRIS-PANEL" }),
      },
    );
    expect(payRes.status).toBe(201);

    const paidRes = await SELF.fetch(
      `http://localhost/api/billing/sources/${sourceId}/separate-backup`,
      { headers: { cookie: adminCookie } },
    );
    expect(paidRes.status).toBe(200);
    const paidBody = (await paidRes.json()) as {
      activeOrder: { id: number; status: string } | null;
      downloadQuota: { canRequest: boolean; blockedReason: string | null } | null;
      downloadRequests: unknown[];
    };
    expect(paidBody.activeOrder?.status).toBe("paid");
    expect(paidBody.downloadQuota?.canRequest).toBe(false);
    expect(paidBody.downloadQuota?.blockedReason).toBe("not_archived");

    // Mark archived → activeOrder is "completed", customer can request download
    const completeRes = await SELF.fetch(
      `http://localhost/api/billing/separate-backup/${paidBody.activeOrder!.id}/complete`,
      { method: "POST", headers: { ...ORIGIN, cookie: adminCookie } },
    );
    expect(completeRes.status).toBe(200);

    // Customer requests download → admin panel shows requested
    const reqRes = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/separate-backup/downloads`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: customerCookie },
        body: JSON.stringify({ note: "Need ZIP" }),
      },
    );
    expect(reqRes.status).toBe(201);

    const requestedRes = await SELF.fetch(
      `http://localhost/api/billing/sources/${sourceId}/separate-backup`,
      { headers: { cookie: adminCookie } },
    );
    const requestedBody = (await requestedRes.json()) as {
      activeOrder: { id: number; status: string } | null;
      downloadQuota: { canRequest: boolean; blockedReason: string | null } | null;
      downloadRequests: { id: number; status: string; customerNote: string | null }[];
    };
    expect(requestedBody.activeOrder?.status).toBe("completed");
    expect(requestedBody.downloadQuota?.blockedReason).toBe("active_request");
    expect(requestedBody.downloadRequests).toHaveLength(1);
    expect(requestedBody.downloadRequests[0]).toMatchObject({
      status: "requested",
      customerNote: "Need ZIP",
    });

    // Admin fulfills → admin panel shows ready + downloadUrl
    const fulfillRes = await SELF.fetch(
      `http://localhost/api/billing/separate-backup/downloads/${requestedBody.downloadRequests[0].id}/fulfill`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: adminCookie },
        body: JSON.stringify({ download_url: "https://files.example/archive.zip", expires_in_days: 7 }),
      },
    );
    expect(fulfillRes.status).toBe(200);

    const readyRes = await SELF.fetch(
      `http://localhost/api/billing/sources/${sourceId}/separate-backup`,
      { headers: { cookie: adminCookie } },
    );
    const readyBody = (await readyRes.json()) as {
      downloadQuota: { blockedReason: string | null } | null;
      downloadRequests: { status: string; downloadUrl: string | null }[];
    };
    expect(readyBody.downloadQuota?.blockedReason).toBe("ready_link_active");
    expect(readyBody.downloadRequests[0]).toMatchObject({
      status: "ready",
      downloadUrl: "https://files.example/archive.zip",
    });
  });
});
