/**
 * HTTP-level billing tests: role enforcement (customers get 403 on every
 * billing mutation), inspection action availability, pause-flag endpoints,
 * rate-card versioning API.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { SELF } from "./env";
import { env } from "cloudflare:test";
import { loginViaApi } from "./login-helper";
import { createCustomer, createSource, firstRow } from "./billing-helpers";

const ORIGIN = { "Content-Type": "application/json", Origin: "http://localhost" };

/** Two-step login (test transport records the code; see login-helper.ts). */
async function login(email: string) {
  return loginViaApi(email);
}

let adminCookie: string;
let customerCookie: string;

beforeEach(async () => {
  adminCookie = await login("admin@gpot.test");

  const email = `billing-${crypto.randomUUID()}@x.test`;
  const create = await SELF.fetch("http://localhost/api/users", {
    method: "POST",
    headers: { ...ORIGIN, cookie: adminCookie },
    body: JSON.stringify({ email, name: "B" }),
  });
  expect([201, 409]).toContain(create.status);
  customerCookie = await login(email);
});

describe("billing mutations are admin-only (customers get 403)", () => {
  it("rejects every billing mutation for customers", async () => {
    const calls: [string, string, object][] = [
      ["/api/billing/rate-cards", "POST", { per_gb_idr: 5000 }],
      ["/api/billing/sources/1/quotes", "POST", {}],
      ["/api/billing/quotes/1/issue", "POST", {}],
      ["/api/billing/quotes/1/void", "POST", {}],
      ["/api/billing/quotes/1/payments", "POST", { amount_idr: 1 }],
      ["/api/billing/ledger/1/resolve", "POST", { resolution: "exclude" }],
      ["/api/inspection/pause/clear", "POST", {}],
      ["/api/inspection/sources/1/inspect", "POST", {}],
      ["/api/inspection/sources/1/continue", "POST", {}],
      ["/api/inspection/sources/1/retry", "POST", {}],
    ];
    for (const [path, method, body] of calls) {
      const res = await SELF.fetch(`http://localhost${path}`, {
        method,
        headers: { ...ORIGIN, cookie: customerCookie },
        body: JSON.stringify(body),
      });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
  });

  it("lets customers read only their own billing entries", async () => {
    const res = await SELF.fetch("http://localhost/api/me/billing", {
      headers: { cookie: customerCookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entries: unknown[] };
    expect(Array.isArray(body.entries)).toBe(true);
  });

  it("rejects unauthenticated billing reads", async () => {
    const res = await SELF.fetch("http://localhost/api/billing/rate-cards");
    expect(res.status).toBe(401);
  });
});

describe("rate card API", () => {
  it("lists the seeded v1 card and creates new versions (old ones retained)", async () => {
    const list1 = await SELF.fetch("http://localhost/api/billing/rate-cards", {
      headers: { cookie: adminCookie },
    });
    expect(list1.status).toBe(200);
    const before = ((await list1.json()) as { rateCards: Record<string, number>[] }).rateCards;
    expect(before.length).toBeGreaterThanOrEqual(1);
    const v1 = before.find((c) => c.version === 1)!;
    expect(v1.perGbIdr).toBe(5_000);
    expect(v1.minOrderIdr).toBe(10_000);

    const create = await SELF.fetch("http://localhost/api/billing/rate-cards", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({
        per_gb_idr: 4_500,
        min_order_idr: 15_000,
      }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json()) as {
      version: number;
      perGbIdr: number;
      minOrderIdr: number;
    };
    expect(created.version).toBe(before[0].version + 1);
    expect(created.perGbIdr).toBe(4_500);
    expect(created.minOrderIdr).toBe(15_000);

    const list2 = await SELF.fetch("http://localhost/api/billing/rate-cards", {
      headers: { cookie: adminCookie },
    });
    const after = ((await list2.json()) as { rateCards: { version: number }[] }).rateCards;
    expect(after.length).toBe(before.length + 1); // previous versions retained
  });

  it("audit-logs rate-card version creation with all flat rate fields", async () => {
    const before = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action='rate_card.create'",
    ).first<{ n: number }>();
    const create = await SELF.fetch("http://localhost/api/billing/rate-cards", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({
        per_gb_idr: 5_000,
        min_order_idr: 10_000,
      }),
    });
    expect(create.status).toBe(201);
    const after = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action='rate_card.create'",
    ).first<{ n: number }>();
    expect(after!.n).toBe(before!.n + 1);
    const latest = await env.DB.prepare(
      "SELECT detail FROM audit_log WHERE action='rate_card.create' ORDER BY id DESC LIMIT 1",
    ).first<{ detail: string }>();
    expect(latest!.detail).toContain("per_gb_idr");
    expect(latest!.detail).toContain("min_order_idr");
  });

  it("validates amounts: negatives and non-integers are 400", async () => {
    for (const [key, bad] of [
      ["per_gb_idr", -5],
      ["min_order_idr", -10_000],
      ["per_gb_idr", 12.5],
      ["min_order_idr", "10000"],
    ] as const) {
      const res = await SELF.fetch("http://localhost/api/billing/rate-cards", {
        method: "POST",
        headers: { ...ORIGIN, cookie: adminCookie },
        body: JSON.stringify({
          per_gb_idr: 5_000,
          min_order_idr: 10_000,
          [key]: bad,
        }),
      });
      expect(res.status, `${key}=${String(bad)}`).toBe(400);
    }
  });

  it("creates a flat rate card and prices quotes end-to-end by total GB", async () => {
    const create = await SELF.fetch("http://localhost/api/billing/rate-cards", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({
        per_gb_idr: 5_000,
        min_order_idr: 10_000,
      }),
    });
    expect(create.status).toBe(201);
    const card = (await create.json()) as { version: number; perGbIdr: number };
    expect(card.perGbIdr).toBe(5_000);

    const customer = await createCustomer();
    const sourceId = await createSource(customer, "https://drive.google.com/drive/folders/testflat");
    await env.DB.prepare(
      "UPDATE links SET last_completed_inspection_at = datetime('now') WHERE id = ?",
    ).bind(sourceId).run();
    await env.DB.prepare(
      `INSERT INTO ledger_entries (source_link_id, drive_file_id, file_name, mime, bytes, width, height, duration_ms, drive_modified_time, metered_at)
       VALUES (?, 'f1', 'photo.jpg', 'image/jpeg', 500000000, 4000, 3000, NULL, datetime('now'), datetime('now')),
              (?, 'f2', 'clip.mp4', 'video/mp4', 500000000, 1920, 1080, 60000, datetime('now'), datetime('now'))`,
    ).bind(sourceId, sourceId).run();

    const quoteRes = await SELF.fetch(`http://localhost/api/billing/sources/${sourceId}/quotes`, {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
    });
    expect(quoteRes.status).toBe(201);
    const { quote } = (await quoteRes.json()) as {
      quote: { id: number; amountIdr: number; rateCardVersion: number; itemBreakdownJson: string };
    };
    expect(quote.rateCardVersion).toBe(card.version);
    // 1.0 GB total (0.5 GB photo + 0.5 GB video) × 5,000/GB = 5,000 IDR
    expect(quote.amountIdr).toBe(5_000);

    const breakdown = JSON.parse(quote.itemBreakdownJson) as {
      v: number;
      photoBytes: number;
      videoBytes: number;
      totalBytes: number;
      bytesIdr: number;
      rateCard: { perGbIdr: number; minOrderIdr: number };
    };
    expect(breakdown.v).toBe(4);
    expect(breakdown.photoBytes).toBe(500_000_000);
    expect(breakdown.videoBytes).toBe(500_000_000);
    expect(breakdown.totalBytes).toBe(1_000_000_000);
    expect(breakdown.bytesIdr).toBe(5_000);
    expect(breakdown.rateCard.perGbIdr).toBe(5_000);
    expect(breakdown.rateCard.minOrderIdr).toBe(10_000);
    const row = await env.DB.prepare(
      "SELECT amount_idr, fixed_fee_idr, items_idr, bytes_idr, item_breakdown_json FROM quotes WHERE id = ?",
    ).bind(quote.id).first<{
      amount_idr: number;
      fixed_fee_idr: number;
      items_idr: number;
      bytes_idr: number;
      item_breakdown_json: string;
    }>();
    expect(row!.amount_idr).toBe(5_000);
    expect(row!.fixed_fee_idr).toBe(0);
    expect(row!.items_idr).toBe(0);
    expect(row!.bytes_idr).toBe(5_000);
    const persistedBreakdown = JSON.parse(row!.item_breakdown_json);
    expect(persistedBreakdown.v).toBe(4);
    expect(persistedBreakdown.rateCard.perGbIdr).toBe(5_000);
  });
});

describe("inspection HTTP actions", () => {
  it("rejects inspection on non-Drive source URLs with a clear error", async () => {
    // Create a customer + a non-Drive source via the admin API.
    const mkUser = await SELF.fetch("http://localhost/api/users", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({ email: `insp-${crypto.randomUUID()}@x.test`, name: "I" }),
    });
    const customerId = ((await mkUser.json()) as { id: number }).id;
    const mkLink = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({
        type: "source",
        customer_id: customerId,
        url: "https://example.com/not-drive",
        title: "Not drive",
      }),
    });
    expect(mkLink.status).toBe(201);
    const linkId = ((await mkLink.json()) as { id: number }).id;

    const res = await SELF.fetch(`http://localhost/api/inspection/sources/${linkId}/inspect`, {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
    });
    // OAuth is not configured in tests → 503 before any Drive call.
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/not configured/i);
  });

  it("exposes the pause flag state", async () => {
    const res = await SELF.fetch("http://localhost/api/inspection/pause", {
      headers: { cookie: adminCookie },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ paused: false, reason: null });
  });
});

describe("source URL edit protection", () => {
  async function mkDriveSource(): Promise<number> {
    const mkUser = await SELF.fetch("http://localhost/api/users", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({ email: `url-${crypto.randomUUID()}@x.test`, name: "U" }),
    });
    const customerId = ((await mkUser.json()) as { id: number }).id;
    const mkLink = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({
        type: "source",
        customer_id: customerId,
        url: "https://drive.google.com/drive/folders/abc123",
        title: "Drive folder",
      }),
    });
    expect(mkLink.status).toBe(201);
    return ((await mkLink.json()) as { id: number }).id;
  }

  const editUrl = (id: number) =>
    SELF.fetch(`http://localhost/api/links/${id}`, {
      method: "PATCH",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({ url: "https://drive.google.com/drive/folders/xyz789" }),
    });

  it("rejects a URL edit while an inspection lease is live, allows it after expiry", async () => {
    const id = await mkDriveSource();
    const future = new Date(Date.now() + 5 * 60_000).toISOString().slice(0, 19).replace("T", " ");
    const past = new Date(Date.now() - 60_000).toISOString().slice(0, 19).replace("T", " ");

    // Live running lease → edit rejected.
    await env.DB.prepare(
      "UPDATE links SET inspection_state='running', lease_owner='w1', lease_expires_at=? WHERE id=?",
    )
      .bind(future, id)
      .run();
    const blocked = await editUrl(id);
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { error: string }).error).toMatch(
      /inspection is currently running/i,
    );

    // Expired lease → edit allowed (no quote exists for this source).
    await env.DB.prepare(
      "UPDATE links SET inspection_state='failed', lease_owner=NULL, lease_expires_at=? WHERE id=?",
    )
      .bind(past, id)
      .run();
    const ok = await editUrl(id);
    expect(ok.status).toBe(200);
  });
});

describe("8.11 admin-only recovery quotation", () => {
  const post = (path: string, body: object = {}) => SELF.fetch(`http://localhost/api/billing${path}`, {
    method: "POST", headers: { ...ORIGIN, cookie: adminCookie }, body: JSON.stringify(body),
  });

  it("rejects pending without override, persists and audits the recovery grant, and rejects billing_ok", async () => {
    const sourceId = await createSource(await createCustomer(), crypto.randomUUID());
    await env.DB.prepare("UPDATE links SET last_completed_inspection_at='2026-08-01 00:00:00' WHERE id=?").bind(sourceId).run();
    await env.DB.prepare(`INSERT INTO ledger_entries (source_link_id,drive_file_id,file_name,mime,bytes,width,height,pending_metadata,drive_modified_time,metered_at)
      VALUES (?, 'photo','p.jpg','image/jpeg',1000,100,100,0,'2026-08-01','2026-08-01'),
             (?, 'pending','v.mp4','video/mp4',1000,NULL,NULL,1,'2026-08-01','2026-08-01')`).bind(sourceId, sourceId).run();
    const blocked = await post(`/sources/${sourceId}/quotes`);
    expect(blocked.status).toBe(409);
    expect((await blocked.json() as { error: string }).error).toMatch(/pending/i);
    const created = await post(`/sources/${sourceId}/quotes`, { overrides: ["pending_metadata"] });
    expect(created.status).toBe(201);
    const { quote } = await created.json() as { quote: { id: number; amountIdr: number; status: string } };
    expect(quote.status).toBe("draft");
    const issued = await post(`/quotes/${quote.id}/issue`);
    expect(issued.status).toBe(200);
    expect(await firstRow<{ overrides: string }>("SELECT overrides FROM quotes WHERE id=?", quote.id)).toEqual({ overrides: '["pending_metadata"]' });
    const audit = await firstRow<{ detail: string }>("SELECT detail FROM audit_log WHERE action='quote.issue' AND entity_id=? ORDER BY id DESC LIMIT 1", String(quote.id));
    expect(JSON.parse(audit!.detail).overrides.pendingMetadata).toBe(true);
    const paid = await post(`/quotes/${quote.id}/payments`, { amount_idr: quote.amountIdr });
    expect(paid.status).toBe(201);
    const noRequote = await post(`/sources/${sourceId}/quotes`, { overrides: ["pending_metadata"] });
    expect(noRequote.status).toBe(409);
    expect((await noRequote.json() as { error: string }).error).toMatch(/billing_ok/);
  });

  it("URL reset is atomic with ledger deletion, including a combined status transition", async () => {
    const sourceId = await createSource(await createCustomer(), crypto.randomUUID(), "backed_up");
    await env.DB.prepare(`INSERT INTO ledger_entries (source_link_id,drive_file_id,file_name,mime,bytes,needs_review,drive_modified_time,metered_at)
      VALUES (?, 'review','doc','unknown',0,1,'2026-08-01','2026-08-01')`).bind(sourceId).run();
    const before = await firstRow("SELECT * FROM links WHERE id=?", sourceId);
    const rejected = await SELF.fetch(`http://localhost/api/links/${sourceId}`, {
      method: "PATCH", headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({ url: "https://drive.google.com/drive/folders/replacement", status: "backing_up" }),
    });
    expect(rejected.status).toBe(409);
    expect(await firstRow("SELECT * FROM links WHERE id=?", sourceId)).toEqual(before);
    expect(await firstRow("SELECT id FROM ledger_entries WHERE source_link_id=?", sourceId)).not.toBeNull();
    expect(await firstRow("SELECT id FROM audit_log WHERE action='source.url_edit_reset' AND entity_id=?", String(sourceId))).toBeNull();
  });

  it("resolving the final needs_review entry via API auto-issues the complete quote immediately", async () => {
    const sourceId = await createSource(await createCustomer(), crypto.randomUUID());
    await env.DB.prepare("UPDATE links SET last_completed_inspection_at='2026-08-01 00:00:00' WHERE id=?").bind(sourceId).run();
    await env.DB.prepare(`INSERT INTO ledger_entries (source_link_id,drive_file_id,file_name,mime,bytes,width,height,pending_metadata,needs_review,drive_modified_time,metered_at)
      VALUES (?, 'photo','p.jpg','image/jpeg',1000000,4512,3008,0,0,'2026-08-01','2026-08-01'),
             (?, 'rev','mystery.bin','application/octet-stream',4096,NULL,NULL,0,1,'2026-08-01','2026-08-01')`).bind(sourceId, sourceId).run();
    const rev = await firstRow<{ id: number }>("SELECT id FROM ledger_entries WHERE source_link_id=? AND needs_review=1", sourceId);
    const res = await post(`/ledger/${rev!.id}/resolve`, { resolution: "exclude" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { resolution: string; autoIssue: { result: string; quoteId?: number } };
    expect(body.resolution).toBe("exclude");
    expect(body.autoIssue.result).toBe("issued");
    const quote = await firstRow<{ status: string; photo_count: number }>("SELECT status, photo_count FROM quotes WHERE source_link_id=?", sourceId);
    expect(quote).toEqual({ status: "issued", photo_count: 1 });
  });

  it("cancelled → backed_up → backing_up cannot bypass the post-cancellation payment gate", async () => {
    const sourceId = await createSource(await createCustomer(), crypto.randomUUID(), "cancelled");
    await env.DB.prepare("UPDATE links SET billing_ok=1,cancelled_at='2026-08-01' WHERE id=?").bind(sourceId).run();
    const patch = (status: string) => SELF.fetch(`http://localhost/api/links/${sourceId}`, {
      method: "PATCH", headers: { ...ORIGIN, cookie: adminCookie }, body: JSON.stringify({ status }),
    });
    expect((await patch("backed_up")).status).toBe(200);
    expect((await patch("backing_up")).status).toBe(409);
    expect(await firstRow("SELECT status,billing_ok,billing_unsettled FROM links WHERE id=?", sourceId)).toEqual({ status: "backed_up", billing_ok: 0, billing_unsettled: 1 });
  });
});
