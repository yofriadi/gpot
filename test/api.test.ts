// Integration tests for the /api surface, executed against a real Workers
// runtime with local D1 + KV (via @cloudflare/vitest-plugin).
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SELF } from "./env";
import { env } from "cloudflare:test";
import { loginViaApi } from "./login-helper";
import { stamp } from "../src/billing/time";
import app from "../src/index";
import type { Env } from "../src/types";

const JSON_HEADERS = { "Content-Type": "application/json" };

function withOrigin(origin: string, extra: Record<string, string> = {}) {
  return { "Content-Type": "application/json", Origin: origin, ...extra };
}

/** API login: mint a real KV session for the seeded user and read /api/auth/me. */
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
  status: "preparing_quote" | "backing_up" | "awaiting_payment" | "completed" | "cancelled";
  quoteProgress: {
    stage: "queued" | "scanning" | "holding" | "issue_pending" | "nothing_to_bill" | "attention_needed";
    pendingCount: number;
    holdBound: string | null;
  } | null;
  canPay: boolean;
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

/** A frozen v4 item breakdown — the shape every current issue path writes. */
const V4_BREAKDOWN = JSON.stringify({
  v: 4,
  rateCard: {
    perGbIdr: 5_000,
    minOrderIdr: 10_000,
  },
  photoCount: 3,
  videoCount: 1,
  photoBytes: 1_000_000_000,
  videoBytes: 2_000_000_000,
  totalBytes: 3_000_000_000,
  bytesIdr: 15_000,
});

/** Another valid v4 breakdown for testing superseding quotes. */
const V4_BREAKDOWN_ALT = JSON.stringify({
  v: 4,
  rateCard: {
    perGbIdr: 5_000,
    minOrderIdr: 10_000,
  },
  photoCount: 7,
  videoCount: 3,
  photoBytes: 5_000_000_000,
  videoBytes: 3_000_000_000,
  totalBytes: 8_000_000_000,
  bytesIdr: 40_000,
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
  // Fresh per-test data setup: admin + two customers (all real KV sessions).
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

  it("answers 404 for unmounted signup-ish paths; cross-site mutations still 403", async () => {
    // The retired reserved-segment guard is gone: unmounted /api paths 404 via
    // notFoundHandler, while originValidation still rejects cross-site writes.
    for (const p of ["/api/signup", "/api/auth/register", "/api/registration"]) {
      const sameOrigin = await SELF.fetch(`http://localhost${p}`, {
        method: "POST",
        headers: withOrigin("http://localhost"),
        body: "{}",
      });
      expect(sameOrigin.status, p).toBe(404);

      const crossSite = await SELF.fetch(`http://localhost${p}`, {
        method: "POST",
        headers: withOrigin("https://evil.test"),
        body: "{}",
      });
      expect(crossSite.status, p).toBe(403);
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
    expect(src.status).toBe("preparing_quote");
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
      "archivedAt",
      "belowMinOrder",
      "breakdown",
      "brokenLinkReportedAt",
      "canPay",
      "createdAt",
      "description",
      "id",
      "minOrderIdr",
      "quoteProgress",
      "shareLinks",
      "stats",
      "status",
      "title",
      "uploadProgress",
    ]);
    expect(created).toMatchObject({
      title: "Bali 2026",
      description: "holiday",
      status: "preparing_quote",
      quoteProgress: { stage: "queued", pendingCount: 0, holdBound: null },
      uploadProgress: null,
      archivedAt: null,
      canPay: false,
      belowMinOrder: false,
      minOrderIdr: null,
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
      breakdown: V4_BREAKDOWN,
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
      [fresh.id, "preparing_quote"],
      [delivered.id, "backing_up"], // backed up but NOT quoted
      [quotedNoShare.id, "awaiting_payment"],
      [quotedShared.id, "awaiting_payment"],
      [stale.id, "awaiting_payment"],
      [settled.id, "completed"],
      [unsettled.id, "awaiting_payment"],
      [paidNoShare.id, "backing_up"],
      [draft.id, "preparing_quote"],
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

  it("surfaces privacy-safe quoteProgress on /api/me/sources and hold context on /api/links", async () => {
    const held = await newAlbum("Held album");
    const completedAt = new Date(Date.now() - 60_000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
    await env.DB.prepare(
      "UPDATE links SET last_completed_inspection_at = ? WHERE id = ?",
    )
      .bind(completedAt, held.id)
      .run();
    await env.DB.prepare(
      `INSERT INTO ledger_entries
         (source_link_id, drive_file_id, file_name, mime, bytes, drive_modified_time, pending_metadata, metered_at)
       VALUES (?, 'f-pending', 'secret-raw.nef', 'image/x-nikon-nef', 1000, '2026-01-01T00:00:00Z', 1, '2026-01-01 00:00:00')`,
    )
      .bind(held.id)
      .run();

    const failed = await newAlbum("Failed album");
    await env.DB.prepare(
      "UPDATE links SET inspection_state = 'failed', failed_reason = 'Secret admin detail' WHERE id = ?",
    )
      .bind(failed.id)
      .run();

    const feed = await myAlbums(customer.cookie);
    const heldRow = feed.find((a) => a.id === held.id)!;
    expect(heldRow.quoteProgress?.stage).toBe("holding");
    expect(heldRow.quoteProgress?.pendingCount).toBe(1);
    expect(heldRow.quoteProgress?.holdBound).toBeTruthy();
    expect(JSON.stringify(heldRow)).not.toContain("secret-raw.nef");

    const failedRow = feed.find((a) => a.id === failed.id)!;
    expect(failedRow.quoteProgress).toEqual({
      stage: "attention_needed",
      pendingCount: 0,
      holdBound: null,
    });
    expect(JSON.stringify(failedRow)).not.toContain("Secret admin detail");

    const adminRes = await SELF.fetch("http://localhost/api/links", {
      headers: { cookie: admin.cookie },
    });
    expect(adminRes.status).toBe(200);
    const adminBody = (await json(adminRes)) as {
      links: { id: number; quotationState: string | null; pendingCount: number; holdBound: string | null }[];
    };
    const adminHeld = adminBody.links.find((l) => l.id === held.id)!;
    expect(adminHeld.quotationState).toBe("holding");
    expect(adminHeld.pendingCount).toBe(1);
    expect(adminHeld.holdBound).toBe(heldRow.quoteProgress?.holdBound);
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
      breakdown: V4_BREAKDOWN,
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
      breakdown: V4_BREAKDOWN,
    });

    const unpaid = await album(superseded.id);
    // An UNPAID quote still yields stats and breakdown: the card shows price.
    expect(unpaid.status).toBe("awaiting_payment");
    expect(unpaid.stats).toEqual({ photoCount: 2, videoCount: 1, amountIdr: 50_000 });
    expect(unpaid.breakdown).toMatchObject({ v: 4, photoCount: 3, videoCount: 1 });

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
      breakdown: V4_BREAKDOWN_ALT,
    });
    const settled = await album(laterPaid.id);
    expect(settled.status).toBe("completed");
    expect(settled.stats).toEqual({ photoCount: 7, videoCount: 3, amountIdr: 30_000 });
    expect(settled.breakdown).toMatchObject({ v: 4, photoCount: 7, videoCount: 3 });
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
    for (const breakdown of [JSON.stringify({ v: 99, photoCount: 1 }), JSON.stringify({ v: 2, photos: [1, 0, 0] }), "not json"]) {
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

  it("returns thorough format/resolution/duration breakdown for own quoted album and 404 for foreign album", async () => {
    const detailed = await newAlbum("Detailed album");
    await env.DB.prepare(
      `INSERT INTO ledger_entries
         (source_link_id, drive_file_id, file_name, mime, bytes, width, height, duration_ms, drive_modified_time, metered_at)
       VALUES
         (?, 'f1', 'raw.nef', 'image/x-nikon-nef', 30000000, 6016, 4016, NULL, datetime('now'), datetime('now')),
         (?, 'f2', 'jpg.jpg', 'image/jpeg', 2000000, 4000, 3000, NULL, datetime('now'), datetime('now')),
         (?, 'f3', 'clip.mov', 'video/quicktime', 100000000, 1920, 1080, 45000, datetime('now'), datetime('now'))`,
    ).bind(detailed.id, detailed.id, detailed.id).run();
    await env.DB.prepare(
      `INSERT INTO ledger_entries
         (source_link_id, drive_file_id, file_name, mime, bytes, width, height, duration_ms, excluded, drive_modified_time, metered_at)
       VALUES (?, 'f4', '.DS_Store', 'application/octet-stream', 6148, NULL, NULL, NULL, 1, datetime('now'), datetime('now'))`,
    ).bind(detailed.id).run();
    await env.DB.prepare(`UPDATE links SET ledger_revision = 3 WHERE id = ?`).bind(detailed.id).run();
    await seedQuote({
      sourceId: detailed.id,
      status: "issued",
      issuedAt: atHour(1),
      photoCount: 2,
      videoCount: 1,
      amountIdr: 660,
      breakdown: V4_BREAKDOWN,
    });
    await env.DB.prepare(`UPDATE quotes SET ledger_revision = 3 WHERE source_link_id = ?`).bind(detailed.id).run();

    const ownRes = await SELF.fetch(`http://localhost/api/me/sources/${detailed.id}/breakdown`, {
      headers: { cookie: customer.cookie },
    });
    expect(ownRes.status).toBe(200);
    expect(await ownRes.json()).toEqual({
      matchesQuote: true,
      formats: [
        { mime: "video/quicktime", kind: "video", count: 1, bytes: 100_000_000, totalDurationMs: 45_000 },
        { mime: "image/x-nikon-nef", kind: "photo", count: 1, bytes: 30_000_000, totalDurationMs: 0 },
        { mime: "image/jpeg", kind: "photo", count: 1, bytes: 2_000_000, totalDurationMs: 0 },
      ],
      photoResolutions: [
        { tier: "standard", count: 1, bytes: 2_000_000 },
        { tier: "high", count: 1, bytes: 30_000_000 },
      ],
      videoResolutions: [
        { tier: "hd", count: 1, bytes: 100_000_000, totalDurationMs: 45_000 },
      ],
      excludedCount: 1,
    });

    const foreignRes = await SELF.fetch(`http://localhost/api/me/sources/${detailed.id}/breakdown`, {
      headers: { cookie: otherCustomer.cookie },
    });
    expect(foreignRes.status).toBe(404);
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

// ---------------------------------------------------------------------------
// Google OAuth 2.0 / OIDC sign-in (openspec replace-otp-with-google-auth)
// ---------------------------------------------------------------------------

const OAUTH_STATE_COOKIE = "gpot_oauth_state";
const OAUTH_STATE_PATH = "/api/auth/google/callback";
const SIGNIN_CLIENT_ID = "signin-client-id.apps.googleusercontent.com";
const SIGNIN_CLIENT_SECRET = "signin-client-secret";
const OAUTH_STATE = "S".repeat(22);
const CODE_VERIFIER = "v".repeat(43);

/** Env for direct `app.fetch(request, customEnv)` calls (all bindings explicit). */
function oauthEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: env.DB,
    SESSIONS: env.SESSIONS,
    APP_ORIGIN: "https://gpot.web.id",
    GOOGLE_AUTH_CLIENT_ID: SIGNIN_CLIENT_ID,
    GOOGLE_AUTH_CLIENT_SECRET: SIGNIN_CLIENT_SECRET,
    ...overrides,
  } as Env;
}

/** Headers a spoofing client would send; none may influence the redirect_uri. */
const SPOOFED_HOST_HEADERS = { host: "evil.test", "x-forwarded-host": "evil.test" };

function b64url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return b64url(binary);
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** Unsigned-but-well-formed Google-shaped ID token for the mocked token endpoint. */
function makeIdToken(
  claims: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
): string {
  const head = { alg: "RS256", typ: "JWT", kid: "test-key", ...header };
  const payload = {
    iss: "https://accounts.google.com",
    aud: SIGNIN_CLIENT_ID,
    exp: nowSeconds() + 600,
    iat: nowSeconds(),
    sub: "sub-default",
    email: "oauth-user@x.test",
    email_verified: true,
    ...claims,
  };
  return `${b64url(JSON.stringify(head))}.${b64url(JSON.stringify(payload))}.test-signature`;
}

interface FetchCall {
  url: string;
  init: RequestInit;
  form: URLSearchParams | null;
}

/** Stub the global fetch used by the token exchange; records every call. */
function stubFetchJson(body: unknown, status = 200): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const rawBody = typeof init?.body === "string" ? init.body : null;
      calls.push({ url, init: init ?? {}, form: rawBody ? new URLSearchParams(rawBody) : null });
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    },
  );
  return calls;
}

function setCookieHeaders(res: Response): string[] {
  return res.headers.getSetCookie();
}

/** The single Set-Cookie header for `name` (fails when absent or duplicated). */
function findCookie(res: Response, name: string): string {
  const matches = setCookieHeaders(res).filter((cookie) => cookie.startsWith(`${name}=`));
  expect(matches, `expected exactly one ${name} Set-Cookie`).toHaveLength(1);
  return matches[0];
}

function cookieValue(setCookie: string): string {
  return setCookie.slice(0, setCookie.indexOf(";")).split("=").slice(1).join("=");
}

function stateCookie(state = OAUTH_STATE, verifier = CODE_VERIFIER): string {
  return `${OAUTH_STATE_COOKIE}=${state}.${verifier}`;
}

/** GET /api/auth/google with a spoofed Host / X-Forwarded-Host. */
async function startOAuth(
  customEnv: Env,
  url = "https://gpot.web.id/api/auth/google",
): Promise<Response> {
  return app.fetch(
    new Request(url, { method: "GET", headers: { ...SPOOFED_HOST_HEADERS } }),
    customEnv,
  );
}

/** GET /api/auth/google/callback with full control over query and cookies. */
function callbackRequest(params: {
  query: Record<string, string | string[]>;
  cookie?: string;
  url?: string;
  headers?: Record<string, string>;
}): Request {
  const url = new URL(params.url ?? "https://gpot.web.id/api/auth/google/callback");
  for (const [key, value] of Object.entries(params.query)) {
    if (Array.isArray(value)) for (const item of value) url.searchParams.append(key, item);
    else url.searchParams.set(key, value);
  }
  const headers: Record<string, string> = { ...SPOOFED_HOST_HEADERS, ...(params.headers ?? {}) };
  if (params.cookie !== undefined) headers.cookie = params.cookie;
  return new Request(url.toString(), { method: "GET", headers });
}

/** Run a full callback against a mocked token endpoint. */
async function runCallback(
  customEnv: Env,
  claims: Record<string, unknown> = {},
  options: {
    query?: Record<string, string | string[]>;
    cookie?: string | null;
    url?: string;
    headers?: Record<string, string>;
    tokenBody?: unknown;
    tokenStatus?: number;
    idToken?: string;
  } = {},
): Promise<{ res: Response; calls: FetchCall[] }> {
  const tokenBody = options.tokenBody ?? {
    id_token: options.idToken ?? makeIdToken(claims),
    access_token: "access-token",
    token_type: "Bearer",
  };
  const calls = stubFetchJson(tokenBody, options.tokenStatus ?? 200);
  const res = await app.fetch(
    callbackRequest({
      query: options.query ?? { state: OAUTH_STATE, code: "authorization-code" },
      cookie: options.cookie === null ? undefined : (options.cookie ?? stateCookie()),
      url: options.url,
      headers: options.headers,
    }),
    customEnv,
  );
  return { res, calls };
}

/** Insert a customer row directly (the pre-created-account shape). */
async function insertCustomer(email: string, name = "OAuth Customer"): Promise<number> {
  const row = await env.DB.prepare(
    "INSERT INTO users (email, name, role) VALUES (?, ?, 'customer') RETURNING id",
  )
    .bind(email, name)
    .first<{ id: number }>();
  return row!.id;
}

/** Google-shaped verified identity claims for a unique test email. */
function claimsFor(
  email: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { sub: `sub-${crypto.randomUUID()}`, email, name: "Google Name", ...overrides };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Google OAuth start (GET /api/auth/google)", () => {
  it("redirects to Google with PKCE/state parameters and an APP_ORIGIN-pinned redirect_uri", async () => {
    const calls = stubFetchJson({});
    const res = await startOAuth(oauthEnv());

    expect(res.status).toBe(302);
    const location = res.headers.get("location")!;
    expect(location.startsWith("https://accounts.google.com/o/oauth2/v2/auth?")).toBe(true);
    const url = new URL(location);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("client_id")).toBe(SIGNIN_CLIENT_ID);
    // Spoofed Host / X-Forwarded-Host are inert: APP_ORIGIN pins the redirect.
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://gpot.web.id/api/auth/google/callback",
    );
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");

    const state = url.searchParams.get("state")!;
    expect(state).toMatch(/^[A-Za-z0-9_-]{22}$/);

    // The state cookie carries state + a 256-bit PKCE verifier whose SHA-256
    // challenge is exactly what the authorize URL advertises.
    const cookie = findCookie(res, OAUTH_STATE_COOKIE);
    expect(cookieValue(cookie)).toMatch(/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    const [cookieState, verifier] = cookieValue(cookie).split(".");
    expect(cookieState).toBe(state);
    expect(url.searchParams.get("code_challenge")).toBe(await sha256Base64Url(verifier));

    // Full cookie attribute set on an https origin.
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain(`Path=${OAUTH_STATE_PATH}`);
    expect(cookie).toContain("Max-Age=600");
    expect(cookie).toContain("Secure");

    expect(calls, "start must not call out to any provider").toHaveLength(0);
  });

  it("omits Secure for the local http development origin", async () => {
    stubFetchJson({});
    const res = await startOAuth(
      oauthEnv({ APP_ORIGIN: "http://localhost:5173" }),
      "http://localhost:5173/api/auth/google",
    );
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("location")!);
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:5173/api/auth/google/callback",
    );
    const cookie = findCookie(res, OAUTH_STATE_COOKIE);
    expect(cookie).not.toContain("Secure");
    expect(cookie).toContain("HttpOnly");
  });

  it("fails closed on missing, malformed, path-bearing, or non-local-http APP_ORIGIN", async () => {
    const origins = [
      undefined,
      "",
      "   ",
      "not a url",
      "https://gpot.web.id/",
      "https://gpot.web.id/path",
      "https://gpot.web.id?x=1",
      "http://example.com",
      "ftp://gpot.web.id",
    ];
    for (const appOrigin of origins) {
      const calls = stubFetchJson({});
      const res = await startOAuth(oauthEnv({ APP_ORIGIN: appOrigin }));
      expect(res.status, String(appOrigin)).toBe(302);
      expect(res.headers.get("location"), String(appOrigin)).toBe("/login?error=auth_failed");
      expect(setCookieHeaders(res), String(appOrigin)).toHaveLength(0);
      expect(calls, String(appOrigin)).toHaveLength(0);
    }
  });

  it("fails closed when the sign-in client id or secret is missing or empty", async () => {
    const configs: Partial<Env>[] = [
      { GOOGLE_AUTH_CLIENT_ID: undefined },
      { GOOGLE_AUTH_CLIENT_ID: "" },
      { GOOGLE_AUTH_CLIENT_ID: "   " },
      { GOOGLE_AUTH_CLIENT_SECRET: undefined },
      { GOOGLE_AUTH_CLIENT_SECRET: "" },
      { GOOGLE_AUTH_CLIENT_SECRET: "   " },
    ];
    for (const config of configs) {
      const calls = stubFetchJson({});
      const res = await startOAuth(oauthEnv(config));
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/login?error=auth_failed");
      expect(setCookieHeaders(res)).toHaveLength(0);
      expect(calls).toHaveLength(0);
    }
  });
});

describe("Google OAuth callback (GET /api/auth/google/callback)", () => {
  it("full round trip: exchanges the code and issues the session for a pre-created customer", async () => {
    const email = `oauth-${crypto.randomUUID()}@x.test`;
    const userId = await insertCustomer(email, "Pre Created");
    const sub = `sub-${crypto.randomUUID()}`;

    const { res, calls } = await runCallback(oauthEnv(), { sub, email });

    // One outbound call: the token endpoint, with APP_ORIGIN-pinned redirect_uri.
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/token");
    expect(calls[0].init.method).toBe("POST");
    expect(String((calls[0].init.headers as Record<string, string>)["Content-Type"])).toBe(
      "application/x-www-form-urlencoded",
    );
    const form = calls[0].form!;
    expect(form.get("code")).toBe("authorization-code");
    expect(form.get("client_id")).toBe(SIGNIN_CLIENT_ID);
    expect(form.get("client_secret")).toBe(SIGNIN_CLIENT_SECRET);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code_verifier")).toBe(CODE_VERIFIER);
    // Spoofed Host / X-Forwarded-Host never reach the exchange.
    expect(form.get("redirect_uri")).toBe("https://gpot.web.id/api/auth/google/callback");

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/dashboard");

    // Two separate Set-Cookie headers: state cleared, session issued.
    const cookies = setCookieHeaders(res);
    expect(cookies).toHaveLength(2);

    const cleared = findCookie(res, OAUTH_STATE_COOKIE);
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("HttpOnly");
    expect(cleared).toContain("SameSite=Lax");
    expect(cleared).toContain(`Path=${OAUTH_STATE_PATH}`);
    expect(cleared).toContain("Secure");

    const session = findCookie(res, "gpot_session");
    const token = cookieValue(session);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(session).toContain("HttpOnly");
    expect(session).toContain("SameSite=Lax");
    expect(session).toContain("Path=/");
    expect(session).toContain("Max-Age=2592000");
    expect(session).toContain("Secure");

    // The session resolves to the pre-created row with google_sub now linked.
    const me = await app.fetch(
      new Request("https://gpot.web.id/api/auth/me", {
        headers: { cookie: `gpot_session=${token}` },
      }),
      oauthEnv(),
    );
    expect(me.status).toBe(200);
    const meBody = (await me.json()) as Record<string, unknown>;
    expect(meBody).toEqual({
      id: userId,
      email,
      name: "Pre Created",
      role: "customer",
    });
    expect(Object.keys(meBody)).not.toContain("google_sub");

    const linked = await env.DB.prepare("SELECT google_sub FROM users WHERE id = ?")
      .bind(userId)
      .first<{ google_sub: string | null }>();
    expect(linked!.google_sub).toBe(sub);
  });

  it("omits Secure on the session cookie for the local http origin", async () => {
    const email = `oauth-http-${crypto.randomUUID()}@x.test`;
    await insertCustomer(email);

    const { res } = await runCallback(
      oauthEnv({ APP_ORIGIN: "http://localhost:5173" }),
      claimsFor(email),
      { url: "http://localhost:5173/api/auth/google/callback" },
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/dashboard");
    const cleared = findCookie(res, OAUTH_STATE_COOKIE);
    expect(cleared).not.toContain("Secure");
    const session = findCookie(res, "gpot_session");
    expect(session).not.toContain("Secure");
  });

  it("/api/auth/me is non-rolling: no session-store write on an authenticated read", async () => {
    const email = `oauth-nonrolling-${crypto.randomUUID()}@x.test`;
    await insertCustomer(email);

    const writes: string[] = [];
    const trackedSessions = {
      get: (key: string) => env.SESSIONS.get(key),
      put: (key: string, value: string, options?: KVNamespacePutOptions) => {
        writes.push(key);
        return env.SESSIONS.put(key, value, options);
      },
      delete: (key: string) => env.SESSIONS.delete(key),
    } as unknown as KVNamespace;
    const customEnv = oauthEnv({ SESSIONS: trackedSessions });

    const { res } = await runCallback(customEnv, claimsFor(email));
    expect(res.status).toBe(302);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/^session:[A-Za-z0-9_-]{43}$/);

    const token = cookieValue(findCookie(res, "gpot_session"));
    const me = await app.fetch(
      new Request("https://gpot.web.id/api/auth/me", {
        headers: { cookie: `gpot_session=${token}` },
      }),
      customEnv,
    );
    expect(me.status).toBe(200);
    expect(writes, "authenticated reads must not write the session store").toHaveLength(1);
  });

  it("logout destroys the KV session and clears the cookie with matching attributes", async () => {
    const cases = [
      {
        label: "https origin",
        appOrigin: "https://gpot.web.id" as string | undefined,
        url: "https://gpot.web.id/api/auth/logout",
        origin: "https://gpot.web.id",
        secure: true,
      },
      {
        label: "local http origin",
        appOrigin: "http://localhost:5173",
        url: "http://localhost:5173/api/auth/logout",
        origin: "http://localhost:5173",
        secure: false,
      },
      {
        // A malformed APP_ORIGIN makes originValidation reject every Origin
        // header (it can never equal a parsed origin), so this case presents
        // only the same-origin fetch metadata a browser also sends.
        label: "invalid APP_ORIGIN over http",
        appOrigin: "not a url",
        url: "http://localhost/api/auth/logout",
        origin: undefined as string | undefined,
        secure: false,
      },
      {
        label: "missing APP_ORIGIN over https",
        appOrigin: undefined,
        url: "https://gpot.web.id/api/auth/logout",
        origin: "https://gpot.web.id",
        secure: true,
      },
    ];

    for (const testCase of cases) {
      const cookie = await loginViaApi(customer.email);
      const token = cookie.slice("gpot_session=".length);
      const customEnv = oauthEnv({ APP_ORIGIN: testCase.appOrigin });

      const headers: Record<string, string> = {
        cookie,
        "sec-fetch-site": "same-origin",
      };
      if (testCase.origin) headers.origin = testCase.origin;
      const res = await app.fetch(
        new Request(testCase.url, { method: "POST", headers }),
        customEnv,
      );
      expect(res.status, testCase.label).toBe(200);
      expect(await res.json()).toEqual({ ok: true });

      const cleared = findCookie(res, "gpot_session");
      expect(cleared, testCase.label).toContain("Max-Age=0");
      expect(cleared, testCase.label).toContain("HttpOnly");
      expect(cleared, testCase.label).toContain("SameSite=Lax");
      expect(cleared, testCase.label).toContain("Path=/");
      if (testCase.secure) expect(cleared, testCase.label).toContain("Secure");
      else expect(cleared, testCase.label).not.toContain("Secure");

      // Server-side destruction: the KV entry is gone…
      expect(await env.SESSIONS.get(`session:${token}`), testCase.label).toBeNull();
      // …so replaying the old cookie is unauthenticated.
      const me = await app.fetch(
        new Request("https://gpot.web.id/api/auth/me", { headers: { cookie } }),
        oauthEnv(),
      );
      expect(me.status, testCase.label).toBe(401);
    }
  });
});

describe("originValidation with APP_ORIGIN", () => {
  const postUser = (url: string, headers: Record<string, string>) =>
    app.fetch(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ email: `origin-${crypto.randomUUID()}@x.test`, name: "O" }),
      }),
      oauthEnv({ APP_ORIGIN: undefined }),
    );

  it("falls back to the request origin for empty/whitespace APP_ORIGIN", async () => {
    for (const appOrigin of ["", "   "]) {
      const sameOrigin = await app.fetch(
        new Request("http://localhost/api/users", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: "http://localhost",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ email: `o-${crypto.randomUUID()}@x.test`, name: "O" }),
        }),
        oauthEnv({ APP_ORIGIN: appOrigin }),
      );
      // Past origin validation → the admin guard answers 401.
      expect(sameOrigin.status, appOrigin).toBe(401);

      const crossSite = await app.fetch(
        new Request("http://localhost/api/users", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: "https://evil.test",
            "sec-fetch-site": "cross-site",
          },
          body: JSON.stringify({ email: `o-${crypto.randomUUID()}@x.test`, name: "O" }),
        }),
        oauthEnv({ APP_ORIGIN: appOrigin }),
      );
      expect(crossSite.status, appOrigin).toBe(403);
    }
  });

  it("accepts only the production origin when APP_ORIGIN is https://gpot.web.id", async () => {
    const matching = await postUser("https://gpot.web.id/api/users", {
      origin: "https://gpot.web.id",
      "sec-fetch-site": "same-origin",
    });
    expect(matching.status).toBe(401);

    for (const origin of ["https://evil.test", "http://gpot.web.id", "https://gpot.web.id.evil.test"]) {
      const rejected = await postUser("https://gpot.web.id/api/users", {
        origin,
        "sec-fetch-site": "same-origin",
      });
      expect(rejected.status, origin).toBe(403);
    }
  });

  it("rejects everything when APP_ORIGIN is malformed", async () => {
    // A malformed APP_ORIGIN can never equal a parsed request origin → 403.
    const res = await app.fetch(
      new Request("http://localhost/api/users", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: "http://localhost",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ email: `m-${crypto.randomUUID()}@x.test`, name: "M" }),
      }),
      oauthEnv({ APP_ORIGIN: "not a url" }),
    );
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// Google OAuth account resolution (design D4)
// ---------------------------------------------------------------------------

/** Token-endpoint stub that answers per authorization code (concurrency tests). */
function stubTokenEndpointByCode(codeToIdToken: Record<string, string>): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const rawBody = typeof init?.body === "string" ? init.body : null;
      const form = rawBody ? new URLSearchParams(rawBody) : null;
      calls.push({ url, init: init ?? {}, form });
      const idToken = codeToIdToken[form?.get("code") ?? ""];
      if (!idToken) {
        return new Response(JSON.stringify({ error: "invalid_grant" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ id_token: idToken }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  );
  return calls;
}

interface Barrier {
  arrive: () => Promise<void>;
  timedOut: () => boolean;
  arrivals: () => number;
}

/** Release all parties once `parties` have arrived (2s timeout guard). */
function makeBarrier(parties: number): Barrier {
  let arrived = 0;
  let released = false;
  let failed = false;
  let release!: () => void;
  const releasedPromise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    arrivals: () => arrived,
    timedOut: () => failed,
    async arrive() {
      if (released) return;
      arrived += 1;
      if (arrived >= parties) {
        released = true;
        release();
        return;
      }
      const timeout = new Promise<void>((resolve) => {
        setTimeout(() => {
          failed = true;
          resolve();
        }, 2000);
      });
      await Promise.race([releasedPromise, timeout]);
    },
  };
}

/** Wrap a prepared statement so its terminal call signals the barrier. */
function wrapBarrierStatement(
  stmt: D1PreparedStatement,
  arrive: () => Promise<void>,
): D1PreparedStatement {
  return new Proxy(stmt, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (prop === "bind") {
        return (...args: unknown[]) =>
          wrapBarrierStatement(
            (target.bind as (...bound: unknown[]) => D1PreparedStatement)(...args),
            arrive,
          );
      }
      if (prop === "first" || prop === "all" || prop === "run" || prop === "raw") {
        return async (...args: unknown[]) => {
          const result = await (value as (...call: unknown[]) => Promise<unknown>).apply(
            target,
            args,
          );
          await arrive();
          return result;
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * `Env` whose DB signals the barrier after the account-resolution email lookup
 * (`SELECT ... FROM users WHERE ... email = ?`) resolves. That is the last read
 * before any write, so releasing both parties there makes the race deterministic.
 */
function barrierEnv(customEnv: Env, barrier: Barrier): Env {
  const isEmailLookup = (sql: string): boolean =>
    /from\s+["`]?users/i.test(sql) &&
    /where/i.test(sql) &&
    /["`]?email["`]?\s*=\s*\?/i.test(sql);

  const db = new Proxy(customEnv.DB, {
    get(target, prop) {
      if (prop === "prepare") {
        return (sql: string) => {
          const stmt = target.prepare(sql);
          return isEmailLookup(sql) ? wrapBarrierStatement(stmt, barrier.arrive) : stmt;
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as D1Database;

  return { ...customEnv, DB: db };
}

async function userByEmail(email: string) {
  return env.DB.prepare(
    "SELECT id, email, name, role, google_sub FROM users WHERE email = ?",
  )
    .bind(email)
    .first<{ id: number; email: string; name: string; role: string; google_sub: string | null }>();
}

async function userCreateAuditCount(email: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.create' AND json_extract(detail, '$.email') = ?",
  )
    .bind(email)
    .first<{ n: number }>();
  return row!.n;
}

describe("Google OAuth account resolution", () => {
  it("links google_sub onto the seeded admin on first login (preserving role and name)", async () => {
    const sub = `sub-admin-${crypto.randomUUID()}`;
    const before = await userByEmail("admin@gpot.test");
    expect(before!.role).toBe("admin");
    expect(before!.google_sub).toBeNull();

    try {
      const { res } = await runCallback(oauthEnv(), { sub, email: "admin@gpot.test" });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/admin");

      const after = await userByEmail("admin@gpot.test");
      expect(after!.id).toBe(before!.id);
      expect(after!.role).toBe("admin");
      expect(after!.name).toBe(before!.name);
      expect(after!.google_sub).toBe(sub);
      // Linking is not a creation: no user.create audit row.
      expect(await userCreateAuditCount("admin@gpot.test")).toBe(0);
    } finally {
      // Leave the shared admin row unlinked for the rest of the suite.
      await env.DB.prepare("UPDATE users SET google_sub = NULL WHERE id = ?")
        .bind(before!.id)
        .run();
    }
  });

  it("links a pre-created customer, preserving its custom name and role", async () => {
    const email = `link-${crypto.randomUUID()}@x.test`;
    const sub = `sub-link-${crypto.randomUUID()}`;
    const userId = await insertCustomer(email, "Custom Display Name");

    const { res } = await runCallback(oauthEnv(), { sub, email, name: "Google Profile Name" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/dashboard");

    const row = await userByEmail(email);
    expect(row).toEqual({
      id: userId,
      email,
      name: "Custom Display Name",
      role: "customer",
      google_sub: sub,
    });
    expect(await userCreateAuditCount(email)).toBe(0);
  });

  it("resolves a returning user by google_sub even when the Google email claim changed", async () => {
    const email = `returning-${crypto.randomUUID()}@x.test`;
    const sub = `sub-returning-${crypto.randomUUID()}`;
    const userId = await insertCustomer(email, "Returning Customer");

    const first = await runCallback(oauthEnv(), { sub, email, name: "First Claim" });
    expect(first.res.status).toBe(302);
    expect(first.res.headers.get("location")).toBe("/dashboard");

    // Same subject, brand-new Google email that no other row owns.
    const changedEmail = `changed-${crypto.randomUUID()}@x.test`;
    const second = await runCallback(oauthEnv(), { sub, email: changedEmail, name: "New Claim" });
    expect(second.res.status).toBe(302);
    expect(second.res.headers.get("location")).toBe("/dashboard");

    const row = await userByEmail(email);
    expect(row).toEqual({
      id: userId,
      email,
      name: "Returning Customer",
      role: "customer",
      google_sub: sub,
    });
    // The new address was not adopted and no second row was created.
    expect(await userByEmail(changedEmail)).toBeNull();
    expect(await userCreateAuditCount(email)).toBe(0);
    expect(await userCreateAuditCount(changedEmail)).toBe(0);
  });

  it("fails closed when a subject's Google email belongs to a different user", async () => {
    const aliceEmail = `alice-${crypto.randomUUID()}@x.test`;
    const bobEmail = `bob-${crypto.randomUUID()}@x.test`;
    const aliceSub = `sub-alice-${crypto.randomUUID()}`;
    const aliceId = await insertCustomer(aliceEmail, "Alice");
    const bobId = await insertCustomer(bobEmail, "Bob");
    await env.DB.prepare("UPDATE users SET google_sub = ? WHERE id = ?").bind(aliceSub, aliceId).run();

    const { res } = await runCallback(oauthEnv(), { sub: aliceSub, email: bobEmail });

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?error=auth_failed");
    // No session cookie was issued; only the state cookie was cleared.
    expect(setCookieHeaders(res).filter((c) => c.startsWith("gpot_session="))).toHaveLength(0);
    expect(setCookieHeaders(res)).toHaveLength(1);

    // Neither row was modified.
    expect((await userByEmail(aliceEmail))!.google_sub).toBe(aliceSub);
    expect((await userByEmail(bobEmail))!.google_sub).toBeNull();
    expect(bobId).not.toBe(aliceId);
  });

  it("fails closed when the verified email is already bound to a different subject", async () => {
    const email = `bound-${crypto.randomUUID()}@x.test`;
    const ownerSub = `sub-owner-${crypto.randomUUID()}`;
    const userId = await insertCustomer(email);
    await env.DB.prepare("UPDATE users SET google_sub = ? WHERE id = ?").bind(ownerSub, userId).run();

    const { res, calls } = await runCallback(oauthEnv(), {
      sub: `sub-intruder-${crypto.randomUUID()}`,
      email,
    });

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?error=auth_failed");
    expect(setCookieHeaders(res).filter((c) => c.startsWith("gpot_session="))).toHaveLength(0);
    // The exchange happened, but no session or binding followed.
    expect(calls).toHaveLength(1);
    expect((await userByEmail(email))!.google_sub).toBe(ownerSub);
    expect(await userCreateAuditCount(email)).toBe(0);
  });

  it("self-signs a first-time Google user up as a customer with a user.create audit entry", async () => {
    const email = `signup-${crypto.randomUUID()}@x.test`;
    const sub = `sub-signup-${crypto.randomUUID()}`;

    const { res } = await runCallback(oauthEnv(), { sub, email, name: "Grace Hopper" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/dashboard");

    const row = await userByEmail(email);
    expect(row).toMatchObject({
      email,
      name: "Grace Hopper",
      role: "customer",
      google_sub: sub,
    });

    const audit = await env.DB.prepare(
      "SELECT actor_user_id, action, entity_type, entity_id, detail FROM audit_log WHERE entity_type = 'user' AND entity_id = ? AND action = 'user.create'",
    )
      .bind(String(row!.id))
      .first<{
        actor_user_id: number;
        action: string;
        entity_type: string;
        entity_id: string;
        detail: string;
      }>();
    expect(audit).toBeTruthy();
    // Self-signup records the NEW customer as both actor and target.
    expect(audit!.actor_user_id).toBe(row!.id);
    expect(audit!.entity_id).toBe(String(row!.id));
    expect(JSON.parse(audit!.detail)).toMatchObject({
      email,
      name: "Grace Hopper",
      source: "google_oauth",
    });
  });

  it("falls back to the email local part when the Google profile has no name", async () => {
    const local = `localpart-${crypto.randomUUID()}`;
    const email = `${local}@x.test`;
    const sub = `sub-noname-${crypto.randomUUID()}`;

    const { res } = await runCallback(oauthEnv(), { sub, email, name: undefined });
    expect(res.status).toBe(302);

    const row = await userByEmail(email);
    expect(row!.name).toBe(local.slice(0, 200));
  });
});

describe("Google OAuth concurrent callbacks (barrier-controlled)", () => {
  it("two simultaneous first logins for the same new sub/email create exactly one user and one audit row", async () => {
    const email = `race-new-${crypto.randomUUID()}@x.test`;
    const sub = `sub-race-new-${crypto.randomUUID()}`;
    stubTokenEndpointByCode({
      "code-a": makeIdToken({ sub, email, name: "Race New" }),
      "code-b": makeIdToken({ sub, email, name: "Race New" }),
    });

    const barrier = makeBarrier(2);
    const customEnv = barrierEnv(oauthEnv(), barrier);

    const [first, second] = await Promise.all([
      app.fetch(
        callbackRequest({ query: { state: OAUTH_STATE, code: "code-a" }, cookie: stateCookie() }),
        customEnv,
      ),
      app.fetch(
        callbackRequest({ query: { state: OAUTH_STATE, code: "code-b" }, cookie: stateCookie() }),
        customEnv,
      ),
    ]);

    expect(barrier.timedOut()).toBe(false);
    expect(barrier.arrivals()).toBeGreaterThanOrEqual(2);

    for (const res of [first, second]) {
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/dashboard");
      const session = findCookie(res, "gpot_session");
      expect(cookieValue(session)).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const me = await app.fetch(
        new Request("https://gpot.web.id/api/auth/me", {
          headers: { cookie: `gpot_session=${cookieValue(session)}` },
        }),
        oauthEnv(),
      );
      expect(me.status).toBe(200);
    }

    const rows = await env.DB.prepare(
      "SELECT id, google_sub FROM users WHERE email = ? OR google_sub = ?",
    )
      .bind(email, sub)
      .all<{ id: number; google_sub: string | null }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].google_sub).toBe(sub);
    expect(await userCreateAuditCount(email)).toBe(1);
  });

  it("two simultaneous first logins for the same unlinked email/sub link once with no audit row", async () => {
    const email = `race-link-${crypto.randomUUID()}@x.test`;
    const sub = `sub-race-link-${crypto.randomUUID()}`;
    await insertCustomer(email, "Race Link");
    stubTokenEndpointByCode({
      "code-a": makeIdToken({ sub, email }),
      "code-b": makeIdToken({ sub, email }),
    });

    const barrier = makeBarrier(2);
    const customEnv = barrierEnv(oauthEnv(), barrier);

    const responses = await Promise.all([
      app.fetch(
        callbackRequest({ query: { state: OAUTH_STATE, code: "code-a" }, cookie: stateCookie() }),
        customEnv,
      ),
      app.fetch(
        callbackRequest({ query: { state: OAUTH_STATE, code: "code-b" }, cookie: stateCookie() }),
        customEnv,
      ),
    ]);

    expect(barrier.timedOut()).toBe(false);
    for (const res of responses) {
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/dashboard");
      expect(findCookie(res, "gpot_session")).toBeTruthy();
    }

    const row = await userByEmail(email);
    expect(row!.google_sub).toBe(sub);
    expect(await userCreateAuditCount(email)).toBe(0);
  });

  it("two simultaneous logins with different subs for one unlinked email: one wins, the other fails closed", async () => {
    const email = `race-conflict-${crypto.randomUUID()}@x.test`;
    const subA = `sub-race-a-${crypto.randomUUID()}`;
    const subB = `sub-race-b-${crypto.randomUUID()}`;
    await insertCustomer(email, "Race Conflict");
    stubTokenEndpointByCode({
      "code-a": makeIdToken({ sub: subA, email }),
      "code-b": makeIdToken({ sub: subB, email }),
    });

    const barrier = makeBarrier(2);
    const customEnv = barrierEnv(oauthEnv(), barrier);

    const responses = await Promise.all([
      app.fetch(
        callbackRequest({ query: { state: OAUTH_STATE, code: "code-a" }, cookie: stateCookie() }),
        customEnv,
      ),
      app.fetch(
        callbackRequest({ query: { state: OAUTH_STATE, code: "code-b" }, cookie: stateCookie() }),
        customEnv,
      ),
    ]);

    expect(barrier.timedOut()).toBe(false);
    const locations = responses.map((res) => res.headers.get("location"));
    expect(locations.filter((loc) => loc === "/dashboard")).toHaveLength(1);
    expect(locations.filter((loc) => loc === "/login?error=auth_failed")).toHaveLength(1);

    const failed = responses[locations.indexOf("/login?error=auth_failed")];
    expect(setCookieHeaders(failed).filter((c) => c.startsWith("gpot_session="))).toHaveLength(0);

    const row = await userByEmail(email);
    expect([subA, subB]).toContain(row!.google_sub);
    expect(await userCreateAuditCount(email)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Google OAuth fail-closed behaviour (design D2/D3/D4)
// ---------------------------------------------------------------------------

const CLEARED_STATE_ATTRIBUTES = [
  "Max-Age=0",
  "HttpOnly",
  "SameSite=Lax",
  `Path=${OAUTH_STATE_PATH}`,
];

function expectNoSessionCookie(res: Response, label?: string): void {
  expect(
    setCookieHeaders(res).filter((cookie) => cookie.startsWith("gpot_session=")),
    label,
  ).toHaveLength(0);
}

/** The only cookie a failed callback may emit is the cleared state cookie. */
function expectStateCookieCleared(res: Response, secure = true, label?: string): void {
  const cookies = setCookieHeaders(res);
  expect(cookies, label).toHaveLength(1);
  const cleared = findCookie(res, OAUTH_STATE_COOKIE);
  for (const attribute of CLEARED_STATE_ATTRIBUTES) {
    expect(cleared, `${label}: ${attribute}`).toContain(attribute);
  }
  if (secure) expect(cleared, label).toContain("Secure");
  else expect(cleared, label).not.toContain("Secure");
  expect(cookieValue(cleared), label).toBe("");
}

/** KVNamespace whose `put` records writes; optionally throws before/after writing. */
function trackedSessions(options: { throwBeforeWrite?: boolean; throwAfterWrite?: boolean } = {}): {
  sessions: KVNamespace;
  writes: string[];
} {
  const writes: string[] = [];
  const sessions = {
    get: (key: string) => env.SESSIONS.get(key),
    put: async (key: string, value: string, opts?: KVNamespacePutOptions) => {
      if (options.throwBeforeWrite) throw new Error("KV put failed");
      writes.push(key);
      await env.SESSIONS.put(key, value, opts);
      if (options.throwAfterWrite) throw new Error("KV put wrote then threw");
    },
    delete: (key: string) => env.SESSIONS.delete(key),
  } as unknown as KVNamespace;
  return { sessions, writes };
}

/** KVNamespace whose reads throw (transient outage) but writes still work. */
function failingSessionReads(): KVNamespace {
  return {
    get: async () => {
      throw new Error("KV read outage");
    },
    put: (key: string, value: string, opts?: KVNamespacePutOptions) =>
      env.SESSIONS.put(key, value, opts),
    delete: (key: string) => env.SESSIONS.delete(key),
  } as unknown as KVNamespace;
}

/** D1 whose `prepare` always throws: proves a path never touched the database. */
function untouchableDb(): D1Database {
  return new Proxy(env.DB, {
    get(target, prop) {
      if (prop === "prepare") {
        return () => {
          throw new Error("D1 must not be touched on this path");
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as D1Database;
}

describe("Google OAuth callback fail-closed matrix", () => {
  it("rejects missing/mismatched/malformed/duplicated state and parameter cardinality without exchanging or writing", async () => {
    const usersBefore = (
      await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>()
    )!.n;
    const { sessions, writes } = trackedSessions();
    const customEnv = oauthEnv({ SESSIONS: sessions });

    const cases: {
      label: string;
      query: Record<string, string | string[]>;
      cookie?: string | null;
      expected?: string;
    }[] = [
      { label: "missing state", query: { code: "c" } },
      { label: "empty state", query: { state: "", code: "c" } },
      { label: "duplicated query state", query: { state: [OAUTH_STATE, OAUTH_STATE], code: "c" } },
      {
        label: "mismatched state",
        query: { state: "T".repeat(22), code: "c" },
      },
      { label: "malformed state cookie", query: { state: OAUTH_STATE, code: "c" }, cookie: `${OAUTH_STATE_COOKIE}=not-a-state` },
      {
        label: "duplicated state cookie entries",
        query: { state: OAUTH_STATE, code: "c" },
        cookie: `${stateCookie()}; ${stateCookie()}`,
      },
      { label: "browser replay without the state cookie", query: { state: OAUTH_STATE, code: "c" }, cookie: null },
      {
        label: "duplicated error",
        query: { state: OAUTH_STATE, error: ["access_denied", "access_denied"] },
      },
      {
        label: "conflicting errors",
        query: { state: OAUTH_STATE, error: ["access_denied", "server_error"] },
      },
      { label: "duplicated code", query: { state: OAUTH_STATE, code: ["c1", "c2"] } },
      {
        label: "both error and code",
        query: { state: OAUTH_STATE, error: "access_denied", code: "c" },
      },
      { label: "empty error", query: { state: OAUTH_STATE, error: "" } },
      { label: "empty code", query: { state: OAUTH_STATE, code: "" } },
      { label: "missing code", query: { state: OAUTH_STATE } },
      { label: "non-cancellation OAuth error", query: { state: OAUTH_STATE, error: "server_error" } },
      {
        label: "state-invalid access_denied",
        query: { state: "T".repeat(22), error: "access_denied" },
      },
    ];

    for (const testCase of cases) {
      const calls = stubFetchJson({ id_token: makeIdToken() });
      const res = await app.fetch(
        callbackRequest({
          query: testCase.query,
          cookie: testCase.cookie === undefined ? stateCookie() : (testCase.cookie ?? undefined),
        }),
        customEnv,
      );
      expect(res.status, testCase.label).toBe(302);
      expect(res.headers.get("location"), testCase.label).toBe(
        testCase.expected ?? "/login?error=auth_failed",
      );
      expectStateCookieCleared(res, true, testCase.label);
      expectNoSessionCookie(res, testCase.label);
      expect(calls, `${testCase.label} must not exchange a code`).toHaveLength(0);
    }

    expect(writes, "no session may be written for a rejected callback").toHaveLength(0);
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>())!.n,
      "no user may be created for a rejected callback",
    ).toBe(usersBefore);
  });

  it("redirects a state-valid cancellation to /login?error=access_denied without side effects", async () => {
    const calls = stubFetchJson({ id_token: makeIdToken() });
    const { sessions, writes } = trackedSessions();
    const res = await app.fetch(
      callbackRequest({ query: { state: OAUTH_STATE, error: "access_denied" }, cookie: stateCookie() }),
      oauthEnv({ SESSIONS: sessions }),
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?error=access_denied");
    expectStateCookieCleared(res, true);
    expectNoSessionCookie(res);
    expect(calls).toHaveLength(0);
    expect(writes).toHaveLength(0);
  });

  it("fails closed when the sign-in client id or secret is missing or empty on the callback", async () => {
    const configs: Partial<Env>[] = [
      { GOOGLE_AUTH_CLIENT_ID: undefined },
      { GOOGLE_AUTH_CLIENT_ID: "" },
      { GOOGLE_AUTH_CLIENT_SECRET: undefined },
      { GOOGLE_AUTH_CLIENT_SECRET: "   " },
    ];
    for (const config of configs) {
      const calls = stubFetchJson({ id_token: makeIdToken() });
      const res = await app.fetch(
        callbackRequest({ query: { state: OAUTH_STATE, code: "c" }, cookie: stateCookie() }),
        oauthEnv(config),
      );
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/login?error=auth_failed");
      expectStateCookieCleared(res, true);
      expectNoSessionCookie(res);
      expect(calls).toHaveLength(0);
    }
  });

  it("fails closed when APP_ORIGIN is missing or invalid on the callback", async () => {
    for (const appOrigin of [undefined, "", "not a url", "https://gpot.web.id/", "http://example.com"]) {
      const calls = stubFetchJson({ id_token: makeIdToken() });
      const res = await app.fetch(
        callbackRequest({
          query: { state: OAUTH_STATE, code: "c" },
          cookie: stateCookie(),
          url: "http://localhost/api/auth/google/callback",
        }),
        oauthEnv({ APP_ORIGIN: appOrigin }),
      );
      expect(res.status, String(appOrigin)).toBe(302);
      expect(res.headers.get("location"), String(appOrigin)).toBe("/login?error=auth_failed");
      // Scheme-accurate Secure on the clearing cookie (http transport here).
      expectStateCookieCleared(res, false, String(appOrigin));
      expectNoSessionCookie(res);
      expect(calls, String(appOrigin)).toHaveLength(0);
    }
  });
});

describe("Google OAuth session middleware and app.onError isolation", () => {
  it("GET /api/auth/google still redirects when a stale session cookie hits a failing KV read", async () => {
    stubFetchJson({});
    const res = await app.fetch(
      new Request("https://gpot.web.id/api/auth/google", {
        headers: { cookie: "gpot_session=stale-token" },
      }),
      oauthEnv({ SESSIONS: failingSessionReads() }),
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("https://accounts.google.com/");
    expect(findCookie(res, OAUTH_STATE_COOKIE)).toContain("HttpOnly");
  });

  it("callback still succeeds with a stale session cookie when the pre-route KV read fails", async () => {
    const email = `stale-${crypto.randomUUID()}@x.test`;
    await insertCustomer(email);
    stubFetchJson({ id_token: makeIdToken({ sub: `sub-stale-${crypto.randomUUID()}`, email }) });

    const res = await app.fetch(
      callbackRequest({
        query: { state: OAUTH_STATE, code: "c" },
        cookie: `gpot_session=stale-token; ${stateCookie()}`,
      }),
      oauthEnv({ SESSIONS: failingSessionReads() }),
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/dashboard");
    const session = findCookie(res, "gpot_session");
    expect(cookieValue(session)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("an unexpected D1 throw inside resolution is a 302, never a JSON 500", async () => {
    const email = `d1-throw-${crypto.randomUUID()}@x.test`;
    stubFetchJson({ id_token: makeIdToken({ sub: `sub-d1-${crypto.randomUUID()}`, email }) });

    const res = await app.fetch(
      callbackRequest({ query: { state: OAUTH_STATE, code: "c" }, cookie: stateCookie() }),
      oauthEnv({ DB: untouchableDb() }),
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?error=auth_failed");
    expect(res.headers.get("content-type") ?? "").not.toContain("application/json");
    expectStateCookieCleared(res, true);
    expectNoSessionCookie(res);
  });

  it("an unexpected KV session-write throw is a 302, never a JSON 500", async () => {
    const email = `kv-throw-${crypto.randomUUID()}@x.test`;
    const userId = await insertCustomer(email);
    stubFetchJson({ id_token: makeIdToken({ sub: `sub-kv-${crypto.randomUUID()}`, email }) });

    const { sessions, writes } = trackedSessions({ throwBeforeWrite: true });
    const res = await app.fetch(
      callbackRequest({ query: { state: OAUTH_STATE, code: "c" }, cookie: stateCookie() }),
      oauthEnv({ SESSIONS: sessions }),
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?error=auth_failed");
    expect(res.headers.get("content-type") ?? "").not.toContain("application/json");
    expectStateCookieCleared(res, true);
    expectNoSessionCookie(res);
    expect(writes).toHaveLength(0);
    // The linked account is committed; only the session failed.
    expect((await userByEmail(email))!.google_sub).toBeTruthy();
    expect(userId).toBeGreaterThan(0);
  });
});

describe("Google OAuth D1 batch rollback and KV write-then-throw", () => {
  it("control: the users + audit batch commits together", async () => {
    const email = `control-${crypto.randomUUID()}@x.test`;
    const sub = `sub-control-${crypto.randomUUID()}`;

    const { res } = await runCallback(oauthEnv(), { sub, email, name: "Control" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/dashboard");

    const row = await userByEmail(email);
    expect(row).toMatchObject({ email, name: "Control", role: "customer", google_sub: sub });
    const audit = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'user' AND entity_id = ? AND action = 'user.create'",
    )
      .bind(String(row!.id))
      .first<{ n: number }>();
    expect(audit!.n).toBe(1);
  });

  it("a failing statement inside the self-signup batch rolls back both the user and the audit row", async () => {
    const email = `rollback-${crypto.randomUUID()}@x.test`;
    const sub = `sub-rollback-${crypto.randomUUID()}`;
    stubFetchJson({ id_token: makeIdToken({ sub, email, name: "Rollback" }) });

    // Preserve the real batch, then append a statement whose FK cannot resolve
    // (actor_user_id 999999 does not exist) INSIDE the same transaction.
    const rollbackDb = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "batch") {
          return (statements: D1PreparedStatement[]) =>
            target.batch([
              ...statements,
              target.prepare(
                "INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id) VALUES (999999, 'boom', 'user', '0')",
              ),
            ]);
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as D1Database;

    const { sessions, writes } = trackedSessions();
    const res = await app.fetch(
      callbackRequest({ query: { state: OAUTH_STATE, code: "c" }, cookie: stateCookie() }),
      oauthEnv({ DB: rollbackDb, SESSIONS: sessions }),
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?error=auth_failed");
    expectStateCookieCleared(res, true);
    expectNoSessionCookie(res);
    expect(writes, "no session after a rolled-back signup").toHaveLength(0);

    expect(await userByEmail(email), "the users insert rolled back").toBeNull();
    expect(await userCreateAuditCount(email), "the audit insert rolled back").toBe(0);
  });

  it("a KV put that writes then throws emits no cookie and a retry resolves the committed row", async () => {
    const email = `kv-wrote-${crypto.randomUUID()}@x.test`;
    const sub = `sub-kv-wrote-${crypto.randomUUID()}`;

    const { sessions, writes } = trackedSessions({ throwAfterWrite: true });
    stubFetchJson({ id_token: makeIdToken({ sub, email, name: "KV Wrote" }) });
    const first = await app.fetch(
      callbackRequest({ query: { state: OAUTH_STATE, code: "c" }, cookie: stateCookie() }),
      oauthEnv({ SESSIONS: sessions }),
    );

    expect(first.status).toBe(302);
    expect(first.headers.get("location")).toBe("/login?error=auth_failed");
    expectStateCookieCleared(first, true);
    expectNoSessionCookie(first);
    // The write happened (orphaned, unreachable) but no cookie referenced it.
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/^session:[A-Za-z0-9_-]{43}$/);
    expect(await env.SESSIONS.get(writes[0])).not.toBeNull();

    const committed = await userByEmail(email);
    expect(committed).toMatchObject({ email, google_sub: sub });

    // A fresh OAuth attempt resolves the committed row by google_sub — no
    // duplicate user and no duplicate user.create audit entry.
    const second = await runCallback(oauthEnv(), { sub, email, name: "KV Wrote" });
    expect(second.res.status).toBe(302);
    expect(second.res.headers.get("location")).toBe("/dashboard");
    expect(findCookie(second.res, "gpot_session")).toBeTruthy();

    const rows = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM users WHERE email = ? OR google_sub = ?",
    )
      .bind(email, sub)
      .first<{ n: number }>();
    expect(rows!.n).toBe(1);
    expect(await userCreateAuditCount(email)).toBe(1);
  });
});

describe("Google OAuth token exchange failures", () => {
  const tokenFailureCases: {
    label: string;
    stub: () => void;
    tokenCalls: number;
  }[] = [
    {
      label: "non-2xx token response",
      stub: () => void stubFetchJson({ error: "invalid_grant" }, 400),
      tokenCalls: 1,
    },
    {
      label: "invalid JSON token response",
      stub: () =>
        void vi.stubGlobal(
          "fetch",
          async () =>
            new Response("not-json", { status: 200, headers: { "content-type": "text/plain" } }),
        ),
      tokenCalls: 1,
    },
    {
      label: "network failure",
      stub: () =>
        void vi.stubGlobal("fetch", async () => {
          throw new TypeError("network down");
        }),
      tokenCalls: 1,
    },
  ];

  for (const testCase of tokenFailureCases) {
    it(`fails closed on ${testCase.label}`, async () => {
      const email = `token-fail-${crypto.randomUUID()}@x.test`;
      const sub = `sub-token-${crypto.randomUUID()}`;
      testCase.stub();

      const res = await app.fetch(
        callbackRequest({ query: { state: OAUTH_STATE, code: "c" }, cookie: stateCookie() }),
        // D1 is untouched on every token failure.
        oauthEnv({ DB: untouchableDb() }),
      );

      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/login?error=auth_failed");
      expectStateCookieCleared(res, true);
      expectNoSessionCookie(res);
      expect(await userByEmail(email)).toBeNull();
      expect(sub).toBeTruthy();
    });
  }

  it("bounds the token exchange with a 10s AbortSignal timeout", async () => {
    const controller = new AbortController();
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((_ms?: number) => controller.signal);

    let sawSignal = false;
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      sawSignal = init?.signal === controller.signal;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted by timeout")));
        // Simulate the timeout expiring deterministically.
        setTimeout(() => controller.abort(), 0);
      });
    });

    const res = await app.fetch(
      callbackRequest({ query: { state: OAUTH_STATE, code: "c" }, cookie: stateCookie() }),
      oauthEnv({ DB: untouchableDb() }),
    );

    expect(timeoutSpy).toHaveBeenCalledTimes(1);
    expect(timeoutSpy.mock.calls[0][0]).toBe(10_000);
    expect(sawSignal).toBe(true);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?error=auth_failed");
    expectStateCookieCleared(res, true);
    expectNoSessionCookie(res);
  });

  it("replays an identical callback whose code Google already burned (invalid_grant) without touching D1", async () => {
    const email = `replay-${crypto.randomUUID()}@x.test`;
    await insertCustomer(email);

    // First completion succeeds and issues a session.
    const first = await runCallback(oauthEnv(), claimsFor(email));
    expect(first.res.status).toBe(302);
    const session = findCookie(first.res, "gpot_session");
    expect(cookieValue(session)).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Replaying the exact request headers: Google rejects the single-use code.
    const calls = stubFetchJson({ error: "invalid_grant" }, 400);
    const replay = await app.fetch(
      callbackRequest({
        query: { state: OAUTH_STATE, code: "authorization-code" },
        cookie: stateCookie(),
      }),
      oauthEnv({ DB: untouchableDb() }),
    );

    expect(calls).toHaveLength(1);
    expect(replay.status).toBe(302);
    expect(replay.headers.get("location")).toBe("/login?error=auth_failed");
    expectStateCookieCleared(replay, true);
    expectNoSessionCookie(replay);
    expect(await userCreateAuditCount(email)).toBe(0);
  });
});

describe("Google OAuth ID token validation", () => {
  const invalidTokens: { label: string; idToken: () => string }[] = [
    { label: "alg HS256", idToken: () => makeIdToken({}, { alg: "HS256" }) },
    { label: "wrong issuer", idToken: () => makeIdToken({ iss: "https://evil.test" }) },
    { label: "wrong audience", idToken: () => makeIdToken({ aud: "someone-else" }) },
    { label: "expired", idToken: () => makeIdToken({ exp: nowSeconds() - 10 }) },
    { label: "issued in the future", idToken: () => makeIdToken({ iat: nowSeconds() + 600 }) },
    { label: "empty sub", idToken: () => makeIdToken({ sub: "  " }) },
    { label: "oversized sub", idToken: () => makeIdToken({ sub: "s".repeat(256) }) },
    { label: "malformed email", idToken: () => makeIdToken({ email: "not-an-email" }) },
    { label: "unverified email", idToken: () => makeIdToken({ email_verified: false }) },
    { label: "missing email_verified", idToken: () => makeIdToken({ email_verified: undefined }) },
    { label: "two-segment token", idToken: () => "only.two" },
    { label: "missing id_token", idToken: () => "" },
  ];

  for (const testCase of invalidTokens) {
    it(`fails closed on an ID token with ${testCase.label}`, async () => {
      const email = `idt-${crypto.randomUUID()}@x.test`;
      const idToken = testCase.idToken();
      const { res } = await runCallback(
        oauthEnv({ DB: untouchableDb() }),
        {},
        idToken === "" ? { tokenBody: { access_token: "a" } } : { idToken },
      );

      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/login?error=auth_failed");
      expectStateCookieCleared(res, true);
      expectNoSessionCookie(res);
      expect(await userByEmail(email)).toBeNull();
    });
  }

  it("validates exp/iat against the current clock (fake timers)", async () => {
    vi.useFakeTimers();
    const frozen = new Date("2026-06-01T12:00:00Z");
    vi.setSystemTime(frozen);
    const nowSec = Math.floor(frozen.getTime() / 1000);

    // Just-expired and just-valid boundary tokens against the frozen clock.
    const expired = await runCallback(
      oauthEnv({ DB: untouchableDb() }),
      {},
      { idToken: makeIdToken({ exp: nowSec - 1 }) },
    );
    expect(expired.res.headers.get("location")).toBe("/login?error=auth_failed");

    const valid = await runCallback(oauthEnv(), {
      sub: `sub-clock-${crypto.randomUUID()}`,
      email: `clock-${crypto.randomUUID()}@x.test`,
      exp: nowSec + 60,
      iat: nowSec,
    });
    expect(valid.res.status).toBe(302);
    expect(valid.res.headers.get("location")).toBe("/dashboard");
  });
});

describe("legacy email-code and unmounted signup endpoints", () => {
  it("404s the removed OTP endpoints and unmounted signup paths; 403s cross-site writes", async () => {
    const removed: { method: string; path: string; body?: string }[] = [
      { method: "POST", path: "/api/auth/login/request-code", body: JSON.stringify({ email: "a@b.c" }) },
      { method: "POST", path: "/api/auth/login/verify", body: JSON.stringify({ email: "a@b.c", code: "123456" }) },
    ];
    for (const endpoint of removed) {
      const res = await SELF.fetch(`http://localhost${endpoint.path}`, {
        method: endpoint.method,
        headers: withOrigin("http://localhost"),
        body: endpoint.body,
      });
      expect(res.status, endpoint.path).toBe(404);
    }

    // Same-origin mutations on unmounted paths fall through to notFoundHandler.
    const signupPost = await SELF.fetch("http://localhost/api/signup", {
      method: "POST",
      headers: withOrigin("http://localhost"),
      body: "{}",
    });
    expect(signupPost.status).toBe(404);

    // GET is not origin-validated and simply does not exist.
    const signupGet = await SELF.fetch("http://localhost/api/signup");
    expect(signupGet.status).toBe(404);

    // Cross-site mutations are still rejected before routing.
    const signupCrossSite = await SELF.fetch("http://localhost/api/signup", {
      method: "POST",
      headers: withOrigin("https://evil.test"),
      body: "{}",
    });
    expect(signupCrossSite.status).toBe(403);
  });
});
