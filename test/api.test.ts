// Integration tests for the /api surface, executed against a real Workers
// runtime with local D1 + KV (via @cloudflare/vitest-pool-workers).
//
// Coverage targets:
// - generic login errors (no user enumeration)
// - customer scoping (traced shares, no cross-user data, mutations 403)
// - role enforcement (customers get 403 on admin/mutation routes)
// - origin validation matrix
// - audit atomicity and no-op suppression
// - DB invariants (triggers) for link type/status/reference rules
// - cancelled-filter semantics + cursor pagination
// - album feed DTO: derived status, latest-issued-quote stats/breakdown,
//   cancelled albums kept (price data, no share links), POST symmetry

import { beforeEach, describe, expect, it } from "vitest";
import { SELF } from "./env";
import { env } from "cloudflare:test";
import { loginViaApi, requestLoginCode, latestLoginCode } from "./login-helper";
import { stamp } from "../src/billing/time";

const JSON_HEADERS = { "Content-Type": "application/json" };

function withOrigin(origin: string, extra: Record<string, string> = {}) {
  return { "Content-Type": "application/json", Origin: origin, ...extra };
}

/** Two-step login: request-code → read the test transport's recorded code → verify. */
async function login(email: string) {
  const cookie = await loginViaApi(email);
  const me = await SELF.fetch("http://localhost/api/auth/me", { headers: { cookie } });
  const body = (await me.json()) as { role: string; email: string; id: number };
  return { cookie, role: body.role, email: body.email, id: body.id };
}

async function json(res: Response) {
  return (await res.json()) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Album feed DTO helpers (openspec redesign-customer-album-portal task 1.6)
// ---------------------------------------------------------------------------

/** The album DTO returned by both GET and POST /api/me/sources. */
interface AlbumDto {
  id: number;
  title: string;
  description: string | null;
  createdAt: string;
  status: "backing_up" | "awaiting_payment" | "completed" | "cancelled";
  shareLinks: { id: number; title: string; url: string }[];
  stats: { photoCount: number; videoCount: number; amountIdr: number } | null;
  breakdown: Record<string, unknown> | null;
}

async function myAlbums(cookie: string): Promise<AlbumDto[]> {
  const res = await SELF.fetch("http://localhost/api/me/sources", { headers: { cookie } });
  expect(res.status).toBe(200);
  return (await json(res)).sources as AlbumDto[];
}

const QUOTE_T0 = Date.UTC(2026, 0, 1);
/** `issued_at` stamps an hour apart, so quote ordering is unambiguous. */
const atHour = (hour: number) => stamp(QUOTE_T0 + hour * 3_600_000);

/** A frozen v2 item breakdown — the shape every current issue path writes. */
const V2_BREAKDOWN = JSON.stringify({
  v: 2,
  photos: [2, 1, 0],
  videos: [0, 1, 0],
  videoMinutes: [0, 4, 0],
  videoDurationIdr: [0, 4800, 0],
  videoChargedIdr: [0, 4800, 0],
  videoCeilingBound: 0,
  bytesBrackets: [10, 5, 0, 0],
  rateCard: {
    photoBucket1Idr: 1000,
    photoBucket2Idr: 2000,
    photoBucket3Idr: 3000,
    videoPerMinuteIdr: 1200,
    fixedJobFeeIdr: 0,
    videoCeilingPerGbIdr: 3000,
    bytesFreeGb: 0,
    bytesBracket1Gb: 30,
    bytesBracket2Gb: 100,
    bytesBracket3Gb: 400,
    bytesRate1Idr: 6000,
    bytesRate2Idr: 3000,
    bytesRate3Idr: 2000,
    bytesRate4Idr: 750,
  },
});

/** A v1-era breakdown: quantities frozen, per-item charges never recorded. */
const V1_BREAKDOWN = JSON.stringify({
  v: 1,
  photos: [1, 0, 0],
  videos: [0, 0, 0],
  videoMinutes: [0, 0, 0],
  videoCeilingBound: 0,
  bytesBrackets: [0, 0, 0, 0],
});

/**
 * Inserts a quote row directly. The album feed only READS frozen quote values;
 * the pricing and issue pipeline that writes them is covered by the billing
 * tests. `issuedAt: null` models a draft that was never issued.
 */
async function seedQuote(q: {
  sourceId: number;
  status: "draft" | "issued" | "paid" | "stale" | "void";
  issuedAt: string | null;
  photoCount?: number;
  videoCount?: number;
  amountIdr?: number;
  breakdown?: string | null;
}): Promise<number> {
  const card = await env.DB.prepare("SELECT MAX(version) AS v FROM rate_cards").first<{
    v: number;
  }>();
  const res = await env.DB.prepare(
    `INSERT INTO quotes (source_link_id, rate_card_version, photo_count, video_count,
       bytes, amount_idr, status, issued_at, item_breakdown_json)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  )
    .bind(
      q.sourceId,
      card!.v,
      q.photoCount ?? 0,
      q.videoCount ?? 0,
      q.amountIdr ?? 0,
      q.status,
      q.issuedAt,
      q.breakdown ?? null,
    )
    .run();
  return Number(res.meta.last_row_id);
}

let admin: { cookie: string; role: string; email: string; id: number };
let customer: { cookie: string; role: string; email: string; id: number };
let otherCustomer: { cookie: string; role: string; email: string; id: number };

beforeEach(async () => {
  // Fresh per-test data setup: admin + two customers (all two-step logins).
  const cookie = await loginViaApi("admin@gpot.test");
  admin = { cookie, role: "admin", email: "admin@gpot.test", id: -1 };

  const mk = async (email: string, name: string) => {
    const res = await SELF.fetch("http://localhost/api/users", {
      method: "POST",
      headers: { ...withOrigin("http://localhost"), cookie: admin.cookie },
      body: JSON.stringify({ email, name }),
    });
    expect([201, 409]).toContain(res.status);
    return login(email);
  };
  customer = await mk(`cust-${crypto.randomUUID()}@x.test`, "C");
  otherCustomer = await mk(`other-${crypto.randomUUID()}@x.test`, "O");
});

describe("auth", () => {
  it("request-code: malformed email → generic 401, no code stored", async () => {
    for (const email of ["not-an-email", ""]) {
      const res = await SELF.fetch("http://localhost/api/auth/login/request-code", {
        method: "POST",
        headers: withOrigin("http://localhost"),
        body: JSON.stringify({ email }),
      });
      expect(res.status).toBe(401);
      expect(await json(res)).toEqual({ error: "Login failed" });
    }
    const codes = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_codes").first<{
      n: number;
    }>();
    expect(codes!.n).toBe(0);
  });

  // --- Email-code login (openspec add-email-code-login task 4.4) --------
  it("request-code: existing vs unknown email are indistinguishable", async () => {
    const unknownEmail = `nope-${crypto.randomUUID()}@x.test`;
    const existing = await SELF.fetch("http://localhost/api/auth/login/request-code", {
      method: "POST",
      headers: withOrigin("http://localhost"),
      body: JSON.stringify({ email: admin.email }),
    });
    const unknown = await SELF.fetch("http://localhost/api/auth/login/request-code", {
      method: "POST",
      headers: withOrigin("http://localhost"),
      body: JSON.stringify({ email: unknownEmail }),
    });
    expect(existing.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(await json(existing)).toEqual({ ok: true });
    expect(await json(unknown)).toEqual({ ok: true });
    // …and the unknown email stored/sent nothing.
    const codes = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_codes WHERE email = ?")
      .bind(unknownEmail)
      .first<{ n: number }>();
    expect(codes!.n).toBe(0);
    const sends = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_code_sends WHERE email = ?")
      .bind(unknownEmail)
      .first<{ n: number }>();
    expect(sends!.n).toBe(0);
  });
  it("verify: wrong code → generic 401; correct code still works after a wrong one", async () => {
    await requestLoginCode(admin.email);
    const code = await latestLoginCode(admin.email);
    const wrong = code === "000000" ? "999999" : "000000";

    const bad = await SELF.fetch("http://localhost/api/auth/login/verify", {
      method: "POST",
      headers: withOrigin("http://localhost"),
      body: JSON.stringify({ email: admin.email, code: wrong }),
    });
    expect(bad.status).toBe(401);
    expect(await json(bad)).toEqual({ error: "Login failed" });

    const good = await SELF.fetch("http://localhost/api/auth/login/verify", {
      method: "POST",
      headers: withOrigin("http://localhost"),
      body: JSON.stringify({ email: admin.email, code }),
    });
    expect(good.status).toBe(200);
    expect(await json(good)).toMatchObject({ email: admin.email, role: "admin" });
  });

  it("verify: exhausted attempts → the correct code no longer verifies", async () => {
    const email = `exhaust-${crypto.randomUUID()}@x.test`;
    const res = await SELF.fetch("http://localhost/api/users", {
      method: "POST",
      headers: { ...withOrigin("http://localhost"), cookie: admin.cookie },
      body: JSON.stringify({ email, name: "E" }),
    });
    expect(res.status).toBe(201);

    await requestLoginCode(email);
    const code = await latestLoginCode(email);
    const wrong = code === "000000" ? "999999" : "000000";
    for (let i = 0; i < 5; i++) {
      const r = await SELF.fetch("http://localhost/api/auth/login/verify", {
        method: "POST",
        headers: withOrigin("http://localhost"),
        body: JSON.stringify({ email, code: wrong }),
      });
      expect(r.status).toBe(401);
    }
    const dead = await SELF.fetch("http://localhost/api/auth/login/verify", {
      method: "POST",
      headers: withOrigin("http://localhost"),
      body: JSON.stringify({ email, code }),
    });
    expect(dead.status).toBe(401);
    expect(await json(dead)).toEqual({ error: "Login failed" });
  });

  it("verify: expired code → generic 401", async () => {
    await requestLoginCode(admin.email);
    const code = await latestLoginCode(admin.email);
    // Push the stored row past its 10-minute TTL.
    await env.DB.prepare("UPDATE login_codes SET expires_at = ? WHERE email = ?")
      .bind(Date.now() - 1, admin.email)
      .run();
    const res = await SELF.fetch("http://localhost/api/auth/login/verify", {
      method: "POST",
      headers: withOrigin("http://localhost"),
      body: JSON.stringify({ email: admin.email, code }),
    });
    expect(res.status).toBe(401);
  });

  it("verify: unknown email → same generic 401, no session", async () => {
    const res = await SELF.fetch("http://localhost/api/auth/login/verify", {
      method: "POST",
      headers: withOrigin("http://localhost"),
      body: JSON.stringify({ email: `ghost-${crypto.randomUUID()}@x.test`, code: "123456" }),
    });
    expect(res.status).toBe(401);
    expect(await json(res)).toEqual({ error: "Login failed" });
  });

  it("verify creates a session identical to the previous login shape (cookie + me parity)", async () => {
    await requestLoginCode(customer.email);
    const code = await latestLoginCode(customer.email);
    const res = await SELF.fetch("http://localhost/api/auth/login/verify", {
      method: "POST",
      headers: withOrigin("http://localhost"),
      body: JSON.stringify({ email: customer.email, code }),
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toEqual({ id: customer.id, email: customer.email, name: "C", role: "customer" });
    const cookie = res.headers.get("set-cookie")!.split(";")[0];
    const me = await SELF.fetch("http://localhost/api/auth/me", { headers: { cookie } });
    expect(me.status).toBe(200);
  });

  it("request-code throttle: a second request within 60s sends nothing new", async () => {
    await requestLoginCode(admin.email);
    const before = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM login_code_sends WHERE email = ?",
    )
      .bind(admin.email)
      .first<{ n: number }>();
    await requestLoginCode(admin.email); // within 60s — suppressed
    const after = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_code_sends WHERE email = ?")
      .bind(admin.email)
      .first<{ n: number }>();
    expect(after!.n).toBe(before!.n);
  });

  it("dispatch failure fails closed: {ok:true}, no verifiable code row", async () => {
    // Make the test transport's send-record write fail — the D1 insert into
    // login_code_sends is the test transport's only action, so dropping the
    // table makes dispatch throw exactly like a provider outage.
    const email = `fail-${crypto.randomUUID()}@x.test`;
    const created = await env.DB.prepare(
      "INSERT INTO users (email, name, role) VALUES (?, 'F', 'customer') RETURNING id",
    )
      .bind(email)
      .first<{ id: number }>();
    expect(created).toBeTruthy();

    await env.DB.prepare("DROP TABLE login_code_sends").run();
    try {
      const res = await SELF.fetch("http://localhost/api/auth/login/request-code", {
        method: "POST",
        headers: withOrigin("http://localhost"),
        body: JSON.stringify({ email }),
      });
      // Enumeration safety outranks operability signals: still ok.
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ ok: true });

      // Fail-closed: the undeliverable code row was deleted — the recorded
      // code (which we cannot read without the table) is unverifiable.
      const row = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM login_codes WHERE email = ?",
      )
        .bind(email)
        .first<{ n: number }>();
      expect(row!.n).toBe(0);
    } finally {
      // Restore the send-record table for the rest of the suite.
      await env.DB.prepare(
        "CREATE TABLE IF NOT EXISTS login_code_sends (id integer PRIMARY KEY AUTOINCREMENT, email text NOT NULL, code text NOT NULL, sent_at integer NOT NULL)",
      ).run();
    }
  });

  it("the old one-step POST /api/auth/login is gone (404)", async () => {
    const res = await SELF.fetch("http://localhost/api/auth/login", {
      method: "POST",
      headers: withOrigin("http://localhost"),
      body: JSON.stringify({ email: admin.email }),
    });
    expect(res.status).toBe(404);
  });

  it("rejects mutating requests without origin headers", async () => {
    const res = await SELF.fetch("http://localhost/api/users", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: "noorigin@x.test", name: "N" }),
    });
    expect(res.status).toBe(403);
  });

  it("rejects cross-site origins", async () => {
    const res = await SELF.fetch("http://localhost/api/users", {
      method: "POST",
      headers: withOrigin("https://evil.test"),
      body: JSON.stringify({ email: "cross@x.test", name: "N" }),
    });
    expect(res.status).toBe(403);
  });

  it("rejects opaque origin values", async () => {
    const res = await SELF.fetch("http://localhost/api/users", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "null",
        "Sec-Fetch-Site": "same-origin",
      },
      body: JSON.stringify({ email: "opaque@x.test", name: "N" }),
    });
    expect(res.status).toBe(403);
  });

  it("rejects cross-site sec-fetch-site", async () => {
    const res = await SELF.fetch("http://localhost/api/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" },
      body: JSON.stringify({ email: "sfs@x.test", name: "N" }),
    });
    expect(res.status).toBe(403);
  });

  it("401s /api/auth/me when unauthenticated", async () => {
    const res = await SELF.fetch("http://localhost/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("answers 404 for any signup-ish path", async () => {
    for (const p of [
      "/api/signup",
      "/api/auth/register",
      "/api/users/SIGNUP/x",
      "/api/registration",
    ]) {
      const res = await SELF.fetch(`http://localhost${p}`, {
        method: "POST",
        headers: withOrigin("https://evil.test"),
        body: "{}",
      });
      expect(res.status, p).toBe(404);
    }
  });
});

describe("user management", () => {
  it("creates, lists, edits customers; rejects duplicates", async () => {
    const email = `dup-${crypto.randomUUID()}@x.test`;
    const create = await SELF.fetch("http://localhost/api/users", {
      method: "POST",
      headers: { ...withOrigin("http://localhost"), cookie: admin.cookie },
      body: JSON.stringify({ email, name: "First" }),
    });
    expect(create.status).toBe(201);

    const dup = await SELF.fetch("http://localhost/api/users", {
      method: "POST",
      headers: { ...withOrigin("http://localhost"), cookie: admin.cookie },
      body: JSON.stringify({ email, name: "Second" }),
    });
    expect(dup.status).toBe(409);

    const list = await SELF.fetch("http://localhost/api/users", {
      headers: { cookie: admin.cookie },
    });
    const body = await json(list);
    const users = body.users as { email: string; role: string }[];
    expect(users.some((u) => u.email === email)).toBe(true);
    expect(users.every((u) => u.role === "customer")).toBe(true);
  });

  it("403s customer access to user management", async () => {
    const res = await SELF.fetch("http://localhost/api/users", {
      headers: { cookie: customer.cookie },
    });
    expect(res.status).toBe(403);
  });
});

describe("links", () => {
  const adminH = () => ({ ...withOrigin("http://localhost"), cookie: admin.cookie });

  async function createSource(customerEmail?: string, extra: Record<string, unknown> = {}) {
    const list = await SELF.fetch("http://localhost/api/users", {
      headers: { cookie: admin.cookie },
    });
    const users = (await json(list)).users as { id: number; email: string }[];
    const cust = customerEmail
      ? users.find((u) => u.email === customerEmail)
      : users.find((u) => u.email === customer.email);

    const res = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: adminH(),
      body: JSON.stringify({
        type: "source",
        url: `https://drive.google.com/f/${crypto.randomUUID()}`,
        title: "Src",
        customer_id: cust!.id,
        ...extra,
      }),
    });
    expect(res.status).toBe(201);
    const row = (await json(res)) as { id: number; status: string };
    // Sources start at backing_up — there is no `new` status.
    expect(row.status).toBe("backing_up");
    return { id: row.id, customerId: cust!.id, status: row.status };
  }

  async function createShare(sourceId: number, extra: Record<string, unknown> = {}) {
    const res = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: adminH(),
      body: JSON.stringify({
        type: "gp_share",
        url: `https://photos.app.goo.gl/${crypto.randomUUID()}`,
        source_link_id: sourceId,
        ...extra,
      }),
    });
    expect(res.status).toBe(201);
    return json(res);
  }

  it("requires customer for source links; validates https urls", async () => {
    const bad1 = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: adminH(),
      body: JSON.stringify({ type: "source", url: "https://x.test/a", title: "T" }),
    });
    expect(bad1.status).toBe(400);

    const bad2 = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: adminH(),
      body: JSON.stringify({
        type: "source",
        url: "ftp://x.test/a",
        title: "T",
        customer_id: 2,
      }),
    });
    expect(bad2.status).toBe(400);
  });

  it("hides cancelled by default, shows on explicit filter", async () => {
    const src = await createSource();

    await SELF.fetch(`http://localhost/api/links/${src.id}`, {
      method: "PATCH",
      headers: adminH(),
      body: JSON.stringify({ status: "cancelled" }),
    });

    const def = await json(
      await SELF.fetch("http://localhost/api/links?type=source", {
        headers: { cookie: admin.cookie },
      }),
    );
    expect((def.links as Record<string, unknown>[]).some((l) => l.id === src.id)).toBe(false);

    const filt = await json(
      await SELF.fetch("http://localhost/api/links?status=cancelled", {
        headers: { cookie: admin.cookie },
      }),
    );
    expect((filt.links as Record<string, unknown>[]).some((l) => l.id === src.id)).toBe(true);

    const incl = await json(
      await SELF.fetch("http://localhost/api/links?include_cancelled=true", {
        headers: { cookie: admin.cookie },
      }),
    );
    expect((incl.links as Record<string, unknown>[]).some((l) => l.id === src.id)).toBe(true);
  });

  it("exposes shareLinks on source rows and full status pipeline incl. cancel/reopen", async () => {
    const src = await createSource();
    const share = await createShare(src.id, { title: "Share" });
    const shareId = share.id as number;

    const list = await json(
      await SELF.fetch("http://localhost/api/links?type=source", {
        headers: { cookie: admin.cookie },
      }),
    );
    const row = (list.links as Record<string, unknown>[]).find((l) => l.id === src.id)!;
    expect((row.shareLinks as { id: number }[]).map((s) => s.id)).toContain(shareId);

    // The share completed the backup: source advanced to backed_up.
    expect(row.status).toBe("backed_up");

    // Manual pipeline: `backed_up → backing_up` is gated by billing_ok (an
    // UNPAID source cannot resume backups); `backing_up → backed_up` stays
    // free. This source was never paid → the resume is a 409 billing
    // rejection with a clear reason.
    const resume = await SELF.fetch(`http://localhost/api/links/${src.id}`, {
      method: "PATCH",
      headers: adminH(),
      body: JSON.stringify({ status: "backing_up" }),
    });
    expect(resume.status).toBe(409);
    expect(((await resume.json()) as { error: string }).error).toMatch(/billing gate/i);
    const cancel = await SELF.fetch(`http://localhost/api/links/${src.id}`, {
      method: "PATCH",
      headers: adminH(),
      body: JSON.stringify({ status: "cancelled" }),
    });
    expect(cancel.status).toBe(400);
  });

  it("cancels a shareless source and keeps it listed under include_cancelled", async () => {
    const src = await createSource();
    const cancel = await SELF.fetch(`http://localhost/api/links/${src.id}`, {
      method: "PATCH",
      headers: adminH(),
      body: JSON.stringify({ status: "cancelled" }),
    });
    expect(cancel.status).toBe(200);
    const body = (await cancel.json()) as Record<string, unknown>;
    expect(body.status).toBe("cancelled");
  });

  it("rejects status on gp_share and source_link_id changes", async () => {
    const src = await createSource();
    const share = await createShare(src.id);

    const status = await SELF.fetch(`http://localhost/api/links/${share.id}`, {
      method: "PATCH",
      headers: adminH(),
      body: JSON.stringify({ status: "backed_up" }),
    });
    expect(status.status).toBe(400);

    // Traceability: the source reference cannot be moved after creation.
    const move = await SELF.fetch(`http://localhost/api/links/${share.id}`, {
      method: "PATCH",
      headers: adminH(),
      body: JSON.stringify({ source_link_id: src.id }),
    });
    expect(move.status).toBe(400);

    // Source ownership is likewise immutable (cancel-and-recreate instead).
    const reassign = await SELF.fetch(`http://localhost/api/links/${src.id}`, {
      method: "PATCH",
      headers: adminH(),
      body: JSON.stringify({ customer_id: src.customerId }),
    });
    expect(reassign.status).toBe(400);
  });

  it("default list is source-centric: no gp_share primary rows; no-op edits are rejected", async () => {
    const src = await createSource();
    await createShare(src.id);

    const def = await json(
      await SELF.fetch("http://localhost/api/links", { headers: { cookie: admin.cookie } }),
    );
    const rows = def.links as { type: string }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.type === "source")).toBe(true);

    // A no-op edit (same title) must be rejected, not audited.
    const noop = await SELF.fetch(`http://localhost/api/links/${src.id}`, {
      method: "PATCH",
      headers: adminH(),
      body: JSON.stringify({ title: "Src" }),
    });
    expect(noop.status).toBe(400);
  });

  it("a share never resurrects a cancelled source", async () => {
    const src = await createSource();
    await SELF.fetch(`http://localhost/api/links/${src.id}`, {
      method: "PATCH",
      headers: adminH(),
      body: JSON.stringify({ status: "cancelled" }),
    });
    const share = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: adminH(),
      body: JSON.stringify({
        type: "gp_share",
        url: `https://photos.app.goo.gl/${crypto.randomUUID()}`,
        source_link_id: src.id,
      }),
    });
    expect(share.status).toBe(201);

    const list = await json(
      await SELF.fetch("http://localhost/api/links?include_cancelled=true", {
        headers: { cookie: admin.cookie },
      }),
    );
    const row = (list.links as Record<string, unknown>[]).find((l) => l.id === src.id)!;
    expect(row.status).toBe("cancelled");

    // The share wrote no auto-advance status_change (the only status_change
    // for this source is the manual backing_up → cancelled above).
    const audit = await json(
      await SELF.fetch("http://localhost/api/audit", { headers: { cookie: admin.cookie } }),
    );
    const entries = audit.entries as { action: string; detail: string | null; entityId: string }[];
    const advances = entries.filter(
      (e) =>
        e.action === "link.status_change" &&
        e.entityId === String(src.id) &&
        (e.detail ?? "").includes('"backed_up"'),
    );
    expect(advances.length).toBe(0);
  });

  it("assignment endpoints are gone; /me/links is gone", async () => {
    const src = await createSource();
    const put = await SELF.fetch(`http://localhost/api/links/${src.id}/assignments`, {
      method: "PUT",
      headers: adminH(),
      body: JSON.stringify({ user_id: src.customerId }),
    });
    expect([404, 405]).toContain(put.status);

    const del = await SELF.fetch(`http://localhost/api/links/${src.id}/assignments`, {
      method: "DELETE",
      headers: adminH(),
      body: JSON.stringify({ user_id: src.customerId }),
    });
    expect([404, 405]).toContain(del.status);

    const me = await SELF.fetch("http://localhost/api/me/links", {
      headers: { cookie: customer.cookie },
    });
    expect(me.status).toBe(404);
  });

  it("has no delete path — retirement is status cancelled", async () => {
    const src = await createSource();
    const del = await SELF.fetch(`http://localhost/api/links/${src.id}`, {
      method: "DELETE",
      headers: adminH(),
    });
    expect([404, 405]).toContain(del.status);

    // The source is still there.
    const list = await json(
      await SELF.fetch("http://localhost/api/links?type=source", {
        headers: { cookie: admin.cookie },
      }),
    );
    expect((list.links as Record<string, unknown>[]).some((l) => l.id === src.id)).toBe(true);
  });
});

describe("customer portal scoping", () => {
  it("shows own sources with traced shares immediately; mutations 403", async () => {
    const adminH = { ...withOrigin("http://localhost"), cookie: admin.cookie };

    // The customer submits their own folder.
    const submit = await SELF.fetch("http://localhost/api/me/sources", {
      method: "POST",
      headers: { ...withOrigin("http://localhost"), cookie: customer.cookie },
      body: JSON.stringify({
        url: `https://drive.google.com/f/${crypto.randomUUID()}`,
        title: "My folder",
        description: "holiday",
      }),
    });
    expect(submit.status).toBe(201);
    // POST answers with the album DTO, description included.
    const src = (await json(submit)) as unknown as AlbumDto;
    expect(src.status).toBe("backing_up");
    expect(src.description).toBe("holiday");

    // Admin adds a GP share traced to that source.
    const share = await json(
      await SELF.fetch("http://localhost/api/links", {
        method: "POST",
        headers: adminH,
        body: JSON.stringify({
          type: "gp_share",
          url: `https://photos.app.goo.gl/${crypto.randomUUID()}`,
          source_link_id: src.id,
        }),
      }),
    );

    // Traced share is visible immediately — no assignment step.
    const mineSrc = (await myAlbums(customer.cookie)).find((s) => s.id === src.id)!;
    expect(mineSrc.shareLinks.map((s) => s.id)).toContain(share.id as number);
    // The album title is always the submitted source title — never the share
    // URL that a title-less share link defaults to.
    expect(mineSrc.title).toBe("My folder");

    // Other customers see nothing of it.
    expect((await myAlbums(otherCustomer.cookie)).some((s) => s.id === src.id)).toBe(false);

    // Cancelled albums REMAIN in the owning customer's feed (spec:
    // album-portal "Status signaling via M3 surface color") — with their price
    // data intact, but cancellation revokes share visibility.
    const cancelTarget = (await json(
      await SELF.fetch("http://localhost/api/me/sources", {
        method: "POST",
        headers: { ...withOrigin("http://localhost"), cookie: customer.cookie },
        body: JSON.stringify({
          url: `https://drive.google.com/f/${crypto.randomUUID()}`,
          title: "Cancel me",
        }),
      }),
    )) as { id: number };
    // It was quoted before it was cancelled: the amount must survive.
    await seedQuote({
      sourceId: cancelTarget.id,
      status: "issued",
      issuedAt: atHour(1),
      photoCount: 3,
      videoCount: 1,
      amountIdr: 28_000,
    });
    const cancel = await SELF.fetch(`http://localhost/api/links/${cancelTarget.id}`, {
      method: "PATCH",
      headers: adminH,
      body: JSON.stringify({ status: "cancelled" }),
    });
    expect(cancel.status).toBe(200);
    // A share traced to a cancelled source stays invisible to the customer.
    const cancelledShare = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: adminH,
      body: JSON.stringify({
        type: "gp_share",
        url: `https://photos.app.goo.gl/${crypto.randomUUID()}`,
        source_link_id: cancelTarget.id,
      }),
    });
    expect(cancelledShare.status).toBe(201);

    const cancelledRow = (await myAlbums(customer.cookie)).find((s) => s.id === cancelTarget.id);
    expect(cancelledRow).toMatchObject({
      title: "Cancel me",
      status: "cancelled",
      shareLinks: [],
      stats: { photoCount: 3, videoCount: 1, amountIdr: 28_000 },
    });

    // …and it is still nobody else's album.
    expect((await myAlbums(otherCustomer.cookie)).some((s) => s.id === cancelTarget.id)).toBe(
      false,
    );

    // Admins have no customer portal feed.
    const adminMe = await SELF.fetch("http://localhost/api/me/sources", {
      headers: { cookie: admin.cookie },
    });
    expect(adminMe.status).toBe(403);

    // Customers cannot mutate the admin link surface.
    const post = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: { ...withOrigin("http://localhost"), cookie: customer.cookie },
      body: JSON.stringify({
        type: "gp_share",
        url: "https://x.test/1",
        source_link_id: src.id,
      }),
    });
    expect(post.status).toBe(403);

    const del = await SELF.fetch(`http://localhost/api/links/${src.id}`, {
      method: "DELETE",
      headers: { ...withOrigin("http://localhost"), cookie: customer.cookie },
    });
    expect(del.status).toBe(403);
  });
});

describe("album feed DTO (/api/me/sources)", () => {
  const adminH = () => ({ ...withOrigin("http://localhost"), cookie: admin.cookie });
  const custH = () => ({ ...withOrigin("http://localhost"), cookie: customer.cookie });

  /** Customer submission through the portal endpoint (owner from the session). */
  function submit(body: Record<string, unknown>) {
    return SELF.fetch("http://localhost/api/me/sources", {
      method: "POST",
      headers: custH(),
      body: JSON.stringify(body),
    });
  }

  async function newAlbum(title: string, extra: Record<string, unknown> = {}): Promise<AlbumDto> {
    const res = await submit({
      url: `https://drive.google.com/f/${crypto.randomUUID()}`,
      title,
      ...extra,
    });
    expect(res.status).toBe(201);
    return (await json(res)) as unknown as AlbumDto;
  }

  /** Admin traces a GP share to a source (which advances it to backed_up). */
  async function addShare(sourceId: number, title?: string): Promise<number> {
    const res = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: adminH(),
      body: JSON.stringify({
        type: "gp_share",
        url: `https://photos.app.goo.gl/${crypto.randomUUID()}`,
        source_link_id: sourceId,
        ...(title === undefined ? {} : { title }),
      }),
    });
    expect(res.status).toBe(201);
    return (await json(res)).id as number;
  }

  /** "Money is or was owed" — set by the billing pipeline, seeded here. */
  async function markUnsettled(sourceId: number) {
    await env.DB.prepare("UPDATE links SET billing_unsettled = 1 WHERE id = ?")
      .bind(sourceId)
      .run();
  }

  async function album(id: number): Promise<AlbumDto> {
    const found = (await myAlbums(customer.cookie)).find((a) => a.id === id);
    expect(found, `album ${id} is missing from the feed`).toBeTruthy();
    return found!;
  }

  it("POST answers with the album DTO the feed returns (request/response symmetric)", async () => {
    const created = await newAlbum("Bali 2026", { description: "holiday" });
    expect(Object.keys(created).sort()).toEqual([
      "breakdown",
      "createdAt",
      "description",
      "id",
      "shareLinks",
      "stats",
      "status",
      "title",
    ]);
    expect(created).toMatchObject({
      title: "Bali 2026",
      description: "holiday",
      status: "backing_up",
      shareLinks: [],
      stats: null,
      breakdown: null,
    });
    expect(typeof created.createdAt).toBe("string");
    // A fresh submission needs no refetch: the list can prepend this row.
    expect(await album(created.id)).toEqual(created);
  });

  it("stores description (not the retired note key) and validates its shape", async () => {
    expect((await newAlbum("Empty description", { description: "" })).description).toBeNull();
    expect((await newAlbum("Retired note key", { note: "holiday" })).description).toBeNull();
    expect(
      (await newAlbum("Max length", { description: "x".repeat(1000) })).description,
    ).toHaveLength(1000);

    for (const description of ["x".repeat(1001), 42, {}]) {
      const res = await submit({
        url: `https://drive.google.com/f/${crypto.randomUUID()}`,
        title: "Bad description",
        description,
      });
      expect(res.status, `description ${typeof description}`).toBe(400);
    }
    // Every rejected submission created nothing.
    expect(
      (await myAlbums(customer.cookie)).filter((a) => a.title === "Bad description"),
    ).toHaveLength(0);
  });

  it("derives album status from link status, share presence, and billing state", async () => {
    const fresh = await newAlbum("No share, no quote");

    // Backed up but never quoted: a share exists, billing is not in play yet.
    const delivered = await newAlbum("Delivered, not quoted");
    await addShare(delivered.id);

    const quotedNoShare = await newAlbum("Quoted, not delivered");
    await seedQuote({
      sourceId: quotedNoShare.id,
      status: "issued",
      issuedAt: atHour(1),
      photoCount: 3,
      videoCount: 1,
      amountIdr: 25_000,
    });

    const quotedShared = await newAlbum("Quoted and delivered");
    await addShare(quotedShared.id);
    await seedQuote({
      sourceId: quotedShared.id,
      status: "issued",
      issuedAt: atHour(1),
      photoCount: 5,
      videoCount: 2,
      amountIdr: 50_000,
      breakdown: V2_BREAKDOWN,
    });

    // A stale latest quote still means money owed.
    const stale = await newAlbum("Latest quote stale");
    await addShare(stale.id);
    await seedQuote({
      sourceId: stale.id,
      status: "stale",
      issuedAt: atHour(1),
      amountIdr: 40_000,
    });

    const settled = await newAlbum("Paid and settled");
    await addShare(settled.id);
    await seedQuote({
      sourceId: settled.id,
      status: "paid",
      issuedAt: atHour(1),
      amountIdr: 60_000,
    });

    // Paid, but the gate was cleared afterwards: owed again.
    const unsettled = await newAlbum("Paid but unsettled");
    await addShare(unsettled.id);
    await seedQuote({
      sourceId: unsettled.id,
      status: "paid",
      issuedAt: atHour(1),
      amountIdr: 70_000,
    });
    await markUnsettled(unsettled.id);

    // Settled but NOT delivered: `completed` requires a delivered share, so
    // this stays backing_up (the detail action keys off share presence).
    const paidNoShare = await newAlbum("Paid, no share yet");
    await seedQuote({
      sourceId: paidNoShare.id,
      status: "paid",
      issuedAt: atHour(1),
      amountIdr: 80_000,
    });

    // A draft was never issued: no price, no payment state.
    const draft = await newAlbum("Draft only");
    await seedQuote({
      sourceId: draft.id,
      status: "draft",
      issuedAt: null,
      amountIdr: 999_999,
    });

    const expected: [number, AlbumDto["status"]][] = [
      [fresh.id, "backing_up"],
      [delivered.id, "backing_up"], // backed up but NOT quoted
      [quotedNoShare.id, "awaiting_payment"],
      [quotedShared.id, "awaiting_payment"],
      [stale.id, "awaiting_payment"],
      [settled.id, "completed"],
      [unsettled.id, "awaiting_payment"],
      [paidNoShare.id, "backing_up"],
      [draft.id, "backing_up"],
    ];
    const feed = await myAlbums(customer.cookie);
    for (const [id, status] of expected) {
      expect(feed.find((a) => a.id === id)?.status, `album ${id}`).toBe(status);
    }

    // Without an issued quote the feed carries no price at all — the draft's
    // amount never leaks.
    for (const id of [fresh.id, delivered.id, draft.id]) {
      const row = feed.find((a) => a.id === id)!;
      expect(row.stats, `album ${id} stats`).toBeNull();
      expect(row.breakdown, `album ${id} breakdown`).toBeNull();
    }
    // A quoted album carries that quote's frozen counts and amount.
    expect(feed.find((a) => a.id === quotedShared.id)!.stats).toEqual({
      photoCount: 5,
      videoCount: 2,
      amountIdr: 50_000,
    });

    // Newest first (created_at DESC, id DESC) so the list anchors at the latest.
    const ids = feed.map((a) => a.id);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
  });

  it("reads stats and breakdown from the latest non-void issued quote", async () => {
    const superseded = await newAlbum("Superseded quotes");
    await addShare(superseded.id);
    await seedQuote({
      sourceId: superseded.id,
      status: "paid",
      issuedAt: atHour(1),
      photoCount: 1,
      videoCount: 0,
      amountIdr: 10_000,
      breakdown: V2_BREAKDOWN,
    });
    // Newest issued_at, but void: the selection rule skips it.
    await seedQuote({
      sourceId: superseded.id,
      status: "void",
      issuedAt: atHour(3),
      photoCount: 9,
      videoCount: 9,
      amountIdr: 999_999,
    });
    await seedQuote({
      sourceId: superseded.id,
      status: "issued",
      issuedAt: atHour(2),
      photoCount: 2,
      videoCount: 1,
      amountIdr: 50_000,
      breakdown: V1_BREAKDOWN,
    });

    const unpaid = await album(superseded.id);
    // An UNPAID quote still yields stats and breakdown: the card shows price.
    expect(unpaid.status).toBe("awaiting_payment");
    expect(unpaid.stats).toEqual({ photoCount: 2, videoCount: 1, amountIdr: 50_000 });
    expect(unpaid.breakdown).toMatchObject({ v: 1, photos: [1, 0, 0] });

    // A later paid quote supersedes the earlier issued one.
    const laterPaid = await newAlbum("Paid after issue");
    await addShare(laterPaid.id);
    await seedQuote({
      sourceId: laterPaid.id,
      status: "issued",
      issuedAt: atHour(1),
      amountIdr: 20_000,
    });
    await seedQuote({
      sourceId: laterPaid.id,
      status: "paid",
      issuedAt: atHour(2),
      photoCount: 7,
      videoCount: 3,
      amountIdr: 30_000,
      breakdown: V2_BREAKDOWN,
    });
    const settled = await album(laterPaid.id);
    expect(settled.status).toBe("completed");
    expect(settled.stats).toEqual({ photoCount: 7, videoCount: 3, amountIdr: 30_000 });
    expect(settled.breakdown).toMatchObject({ v: 2, photos: [2, 1, 0] });
  });

  it("degrades honestly when a quote froze no usable item breakdown", async () => {
    // Legacy pre-freeze row: counts and amount survive, per-item detail does not.
    const legacy = await newAlbum("Pre-freeze quote");
    await seedQuote({
      sourceId: legacy.id,
      status: "issued",
      issuedAt: atHour(1),
      photoCount: 4,
      videoCount: 2,
      amountIdr: 15_000,
      breakdown: null,
    });
    const legacyRow = await album(legacy.id);
    expect(legacyRow.stats).toEqual({ photoCount: 4, videoCount: 2, amountIdr: 15_000 });
    expect(legacyRow.breakdown).toBeNull();

    // An unrecognized or malformed payload is absent detail, never a guess.
    for (const breakdown of [JSON.stringify({ v: 3, photos: [1, 0, 0] }), "not json"]) {
      const unreadable = await newAlbum("Unreadable breakdown");
      await seedQuote({
        sourceId: unreadable.id,
        status: "issued",
        issuedAt: atHour(1),
        amountIdr: 16_000,
        breakdown,
      });
      const row = await album(unreadable.id);
      expect(row.stats?.amountIdr, breakdown).toBe(16_000);
      expect(row.breakdown, breakdown).toBeNull();
    }
  });

  it("lists every traced share newest-first and never surfaces share titles", async () => {
    const twoShares = await newAlbum("Two shares");
    const first = await addShare(twoShares.id); // title defaults to the share URL
    const second = await addShare(twoShares.id, "Superseding share");

    const row = await album(twoShares.id);
    // The album title is the submitted source title, not a share URL.
    expect(row.title).toBe("Two shares");
    expect(row.shareLinks.map((s) => s.id)).toEqual([second, first]);
    expect(row.shareLinks[0].url).toMatch(/^https:\/\/photos\.app\.goo\.gl\//);
  });
});

describe("audit", () => {
  it("records events atomically; share create writes exactly one status_change", async () => {
    const list = await json(
      await SELF.fetch("http://localhost/api/users", { headers: { cookie: admin.cookie } }),
    );
    const cust = (list.users as { id: number }[])[0];

    const src = await json(
      await SELF.fetch("http://localhost/api/links", {
        method: "POST",
        headers: { ...withOrigin("http://localhost"), cookie: admin.cookie },
        body: JSON.stringify({
          type: "source",
          url: `https://drive.google.com/f/${crypto.randomUUID()}`,
          title: "Audit src",
          customer_id: cust.id,
        }),
      }),
    );
    void cust;

    const shareRes = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: { ...withOrigin("http://localhost"), cookie: admin.cookie },
      body: JSON.stringify({
        type: "gp_share",
        url: `https://photos.app.goo.gl/${crypto.randomUUID()}`,
        source_link_id: src.id,
      }),
    });
    expect(shareRes.status).toBe(201);
    const share = await json(shareRes);

    // Second share on the already-backed-up source: no-op, no new event.
    const second = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: { ...withOrigin("http://localhost"), cookie: admin.cookie },
      body: JSON.stringify({
        type: "gp_share",
        url: `https://photos.app.goo.gl/${crypto.randomUUID()}`,
        source_link_id: src.id,
      }),
    });
    expect(second.status).toBe(201);

    const audit = await json(
      await SELF.fetch("http://localhost/api/audit", { headers: { cookie: admin.cookie } }),
    );
    const entries = audit.entries as { action: string; entityId: string }[];
    const statusChanges = entries.filter(
      (e) => e.action === "link.status_change" && e.entityId === String(src.id),
    );
    expect(statusChanges.length).toBe(1); // the auto-advance, and nothing else
    expect(entries.some((e) => e.action === "link.create")).toBe(true);
    void share;
  });

  it("paginates with a before cursor", async () => {
    const p1 = await json(
      await SELF.fetch("http://localhost/api/audit", { headers: { cookie: admin.cookie } }),
    );
    const entries1 = p1.entries as { id: number }[];
    if (entries1.length < 100) {
      // Not enough data to paginate; verify the cursor is simply null.
      expect(p1.nextCursor).toBeNull();
      return;
    }
    const p2 = await json(
      await SELF.fetch(`http://localhost/api/audit?before=${p1.nextCursor}`, {
        headers: { cookie: admin.cookie },
      }),
    );
    const ids2 = (p2.entries as { id: number }[]).map((e) => e.id);
    expect(ids2.length).toBeGreaterThan(0);
    expect(Math.max(...ids2)).toBeLessThan(Math.min(...entries1.map((e) => e.id)));
  });
});

describe("db invariants", () => {
  // These states are unreachable through the API; the triggers guard direct /
  // operational writes and future routes. Probed via the D1 binding itself.
  const expectReject = async (stmt: string, ...params: unknown[]) => {
    await expect(
      env.DB.prepare(stmt)
        .bind(...params)
        .run(),
    ).rejects.toThrow();
  };

  it("rejects source links without a status", async () => {
    await expectReject(
      "INSERT INTO links (type, url, title, status) VALUES ('source', ?, ?, NULL)",
      `https://x.test/${crypto.randomUUID()}`,
      "No status",
    );
  });

  it("rejects the retired 'new' status", async () => {
    const cust = await env.DB.prepare(
      "SELECT id FROM users WHERE role = 'customer' LIMIT 1",
    ).first<{ id: number }>();
    await expectReject(
      "INSERT INTO links (type, url, title, status, customer_id) VALUES ('source', ?, 'S', 'new', ?)",
      `https://x.test/${crypto.randomUUID()}`,
      cust!.id,
    );
  });

  it("rejects gp_share referencing a non-source link", async () => {
    const cust = await env.DB.prepare(
      "SELECT id FROM users WHERE role = 'customer' LIMIT 1",
    ).first<{ id: number }>();
    const share = await env.DB.prepare(
      "INSERT INTO links (type, url, title, source_link_id) VALUES ('gp_share', ?, 'Ref share', (SELECT id FROM links WHERE type = 'source' LIMIT 1)) RETURNING id",
    )
      .bind(`https://x.test/${crypto.randomUUID()}`)
      .first<{ id: number }>();
    void cust;
    await expectReject(
      "INSERT INTO links (type, url, title, source_link_id) VALUES ('gp_share', ?, 'Bad', ?)",
      `https://x.test/${crypto.randomUUID()}`,
      share!.id,
    );
  });

  it("user_links is gone", async () => {
    await expect(env.DB.prepare("SELECT COUNT(*) AS n FROM user_links").first()).rejects.toThrow();
  });

  it("rejects a source link owned by the admin account", async () => {
    const admin = await env.DB.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").first<{
      id: number;
    }>();
    await expectReject(
      "INSERT INTO links (type, url, title, status, customer_id) VALUES ('source', ?, 'T', 'backing_up', ?)",
      `https://x.test/${crypto.randomUUID()}`,
      admin!.id,
    );
  });

  it("rejects updates that would violate invariants", async () => {
    const cust = await env.DB.prepare(
      "SELECT id FROM users WHERE role = 'customer' LIMIT 1",
    ).first<{ id: number }>();

    const source = await env.DB.prepare(
      "INSERT INTO links (type, url, title, status, customer_id) VALUES ('source', ?, 'S', 'backing_up', ?) RETURNING id, title",
    )
      .bind(`https://x.test/${crypto.randomUUID()}`, cust!.id)
      .first<{ id: number; title: string }>();
    const share = await env.DB.prepare(
      "INSERT INTO links (type, url, title, source_link_id) VALUES ('gp_share', ?, 'Sh', ?) RETURNING id",
    )
      .bind(`https://x.test/${crypto.randomUUID()}`, source!.id)
      .first<{ id: number }>();

    // NULL status on update
    await expectReject("UPDATE links SET status = NULL WHERE id = ?", source!.id);
    // link type is immutable
    await expectReject("UPDATE links SET type = 'gp_share' WHERE id = ?", source!.id);
    // source reference must point at a source (share → share)
    await expectReject("UPDATE links SET source_link_id = ? WHERE id = ?", share!.id, share!.id);
    // role is immutable
    await expectReject("UPDATE users SET role = 'admin' WHERE id = ?", cust!.id);
  });
});

describe("link list cursor pagination", () => {
  it("pages deterministically through same-timestamp links and exhausts", async () => {
    const list = await json(
      await SELF.fetch("http://localhost/api/users", { headers: { cookie: admin.cookie } }),
    );
    const cust = (list.users as { id: number }[])[0];

    // 101 links sharing one created_at: only the row-id tie-break can order them.
    const stamp = "2020-01-01 00:00:00";
    await env.DB.prepare(
      `INSERT INTO links (type, url, title, status, customer_id, created_at, updated_at)
       WITH RECURSIVE seq(value) AS (
         SELECT 1 UNION ALL SELECT value + 1 FROM seq WHERE value < 101
       )
       SELECT 'source', 'https://x.test/pg-' || value, 'Page ' || value, 'backing_up', ?, ?, ?
       FROM seq`,
    )
      .bind(cust.id, stamp, stamp)
      .run();

    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    // Walk with limit=50 so the walk exercises the chunked secondary queries too.
    for (;;) {
      const url = `http://localhost/api/links?type=source&limit=50${cursor ? `&before=${encodeURIComponent(cursor)}` : ""}`;
      const res = await SELF.fetch(url, { headers: { cookie: admin.cookie } });
      expect(res.status).toBe(200);
      const body = await json(res);
      const rows = body.links as { id: number; title: string }[];
      pages += 1;
      if (rows.length === 0) {
        expect(body.nextCursor).toBeNull();
        break;
      }
      seen.push(...rows.map((r) => r.id));
      if (body.nextCursor === null) break;
      cursor = body.nextCursor as string;
      expect(pages).toBeLessThan(20); // guard against infinite loops
    }

    const pageRows = seen.filter((id) => Number.isInteger(id));
    const unique = new Set(pageRows);
    expect(unique.size).toBe(pageRows.length); // no duplicates across pages
    // All 101 seeded paging rows are covered (older links from other tests share
    // the 2020 timestamp only with these).
    const titles = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM links WHERE title LIKE 'Page %'",
    ).first<{ n: number }>();
    expect(pageRows.filter((id) => id !== undefined).length).toBeGreaterThanOrEqual(titles!.n);
  });
});
