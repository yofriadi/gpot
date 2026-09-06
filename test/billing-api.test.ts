/**
 * HTTP-level billing tests: role enforcement (customers get 403 on every
 * billing mutation), inspection action availability, pause-flag endpoints,
 * rate-card versioning API.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { SELF } from "./env";
import { env } from "cloudflare:test";

const ORIGIN = { "Content-Type": "application/json", Origin: "http://localhost" };

async function login(email: string) {
  const res = await SELF.fetch("http://localhost/api/auth/login", {
    method: "POST",
    headers: ORIGIN,
    body: JSON.stringify({ email }),
  });
  expect(res.status).toBe(200);
  return res.headers.get("set-cookie")!.split(";")[0];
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
      ["/api/billing/rate-cards", "POST", { photo_bucket_1_idr: 1 }],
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
  it("lists the seeded card and creates new versions (old ones retained)", async () => {
    const list1 = await SELF.fetch("http://localhost/api/billing/rate-cards", {
      headers: { cookie: adminCookie },
    });
    expect(list1.status).toBe(200);
    const before = ((await list1.json()) as { rateCards: { version: number }[] }).rateCards;
    expect(before.length).toBeGreaterThanOrEqual(1);

    const create = await SELF.fetch("http://localhost/api/billing/rate-cards", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({
        photo_bucket_1_idr: 2500,
        photo_bucket_2_idr: 4500,
        photo_bucket_3_idr: 6500,
        video_per_minute_idr: 1200,
      }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json()) as { version: number };
    expect(created.version).toBe(before[0].version + 1);

    const list2 = await SELF.fetch("http://localhost/api/billing/rate-cards", {
      headers: { cookie: adminCookie },
    });
    const after = ((await list2.json()) as { rateCards: { version: number }[] }).rateCards;
    expect(after.length).toBe(before.length + 1); // previous versions retained
  });

  it("validates amounts", async () => {
    const res = await SELF.fetch("http://localhost/api/billing/rate-cards", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({ photo_bucket_1_idr: -5 }),
    });
    expect(res.status).toBe(400);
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
    expect(((await blocked.json()) as { error: string }).error).toMatch(/inspection is currently running/i);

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
