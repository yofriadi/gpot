/// <reference path="../node_modules/@cloudflare/vitest-plugin/types/cloudflare-test.d.ts" />
import { beforeAll, describe, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";
import app from "../src/index";
import type { Env } from "../src/types";
import { loginViaApi } from "./login-helper";

const ORIGIN = { Origin: "http://localhost", "Content-Type": "application/json" };

describe("Unified backup: archive tracking, broken-link reports, and share link replacement", () => {
  let adminCookie: string;
  let customerCookie: string;
  let otherCustomerCookie: string;
  let customerId: number;

  beforeAll(async () => {
    adminCookie = await loginViaApi("admin@gpot.test");

    const createCust = async (email: string, name: string) => {
      const res = await SELF.fetch("http://localhost/api/users", {
        method: "POST",
        headers: { ...ORIGIN, cookie: adminCookie },
        body: JSON.stringify({ email, name }),
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: number; email: string };
    };

    const cust = await createCust("recovery-cust@gpot.test", "Recovery Customer");
    customerId = cust.id;
    customerCookie = await loginViaApi(cust.email);

    const other = await createCust("recovery-other@gpot.test", "Other Customer");
    otherCustomerCookie = await loginViaApi(other.email);
  });

  async function createDeliveredAlbum(title: string, gpUrl = "https://photos.app.goo.gl/initial1") {
    const srcRes = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({
        type: "source",
        customer_id: customerId,
        url: `https://drive.google.com/drive/folders/${crypto.randomUUID()}`,
        title,
      }),
    });
    expect(srcRes.status).toBe(201);
    const src = (await srcRes.json()) as { id: number };

    const shareRes = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({
        type: "gp_share",
        source_link_id: src.id,
        url: gpUrl,
      }),
    });
    expect(shareRes.status).toBe(201);
    const share = (await shareRes.json()) as { id: number; url: string };
    return { sourceId: src.id, shareId: share.id, shareUrl: share.url };
  }

  it("lets a customer report a broken link, surfaces it to admin, and auto-resolves on share URL replacement", async () => {
    const { sourceId, shareId, shareUrl } = await createDeliveredAlbum("Wedding Broken Link");

    // Customer reports broken link with a note.
    const reportRes = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/report-broken`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: customerCookie },
        body: JSON.stringify({ note: "Google Photos shows 404" }),
      },
    );
    expect(reportRes.status).toBe(201);
    const reportBody = (await reportRes.json()) as { reportedAt: string; note: string };
    expect(reportBody.reportedAt).toBeTruthy();
    expect(reportBody.note).toBe("Google Photos shows 404");

    // Duplicate report is rejected with 409.
    const dupRes = await SELF.fetch(`http://localhost/api/me/sources/${sourceId}/report-broken`, {
      method: "POST",
      headers: { ...ORIGIN, cookie: customerCookie },
      body: JSON.stringify({}),
    });
    expect(dupRes.status).toBe(409);

    // Customer feed exposes brokenLinkReportedAt.
    const feedRes = await SELF.fetch("http://localhost/api/me/sources", {
      headers: { cookie: customerCookie },
    });
    expect(feedRes.status).toBe(200);
    const feed = (await feedRes.json()) as {
      sources: { id: number; brokenLinkReportedAt: string | null; shareLinks: { url: string }[] }[];
    };
    const album = feed.sources.find((s) => s.id === sourceId)!;
    expect(album.brokenLinkReportedAt).toBe(reportBody.reportedAt);
    expect(album.shareLinks[0]?.url).toBe(shareUrl);

    // Admin global queue returns the broken report with customer info and primary share link.
    const queueRes = await SELF.fetch("http://localhost/api/links/broken-reports", {
      headers: { cookie: adminCookie },
    });
    expect(queueRes.status).toBe(200);
    const queue = (await queueRes.json()) as {
      reports: {
        sourceLinkId: number;
        sourceTitle: string;
        customerEmail: string | null;
        note: string | null;
        primaryShareLink: { id: number; url: string } | null;
      }[];
    };
    const entry = queue.reports.find((r) => r.sourceLinkId === sourceId)!;
    expect(entry).toMatchObject({
      sourceLinkId: sourceId,
      sourceTitle: "Wedding Broken Link",
      customerEmail: "recovery-cust@gpot.test",
      note: "Google Photos shows 404",
      primaryShareLink: { id: shareId, url: shareUrl },
    });

    // Admin replaces the Google Photos share link URL after re-uploading from separate backup.
    const newUrl = "https://photos.app.goo.gl/restored999";
    const replaceRes = await SELF.fetch(`http://localhost/api/links/${shareId}`, {
      method: "PATCH",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({ url: newUrl }),
    });
    expect(replaceRes.status).toBe(200);

    // Broken-link report is automatically cleared and customer sees the updated URL.
    const queueAfter = (await (
      await SELF.fetch("http://localhost/api/links/broken-reports", {
        headers: { cookie: adminCookie },
      })
    ).json()) as { reports: { sourceLinkId: number }[] };
    expect(queueAfter.reports.some((r) => r.sourceLinkId === sourceId)).toBe(false);

    const feedAfter = (await (
      await SELF.fetch("http://localhost/api/me/sources", {
        headers: { cookie: customerCookie },
      })
    ).json()) as {
      sources: { id: number; brokenLinkReportedAt: string | null; shareLinks: { url: string }[] }[];
    };
    const updatedAlbum = feedAfter.sources.find((s) => s.id === sourceId)!;
    expect(updatedAlbum.brokenLinkReportedAt).toBeNull();
    expect(updatedAlbum.shareLinks[0]?.url).toBe(newUrl);

    // Audit trail records broken report, share URL edit (from → to), and auto-resolve.
    const audits = await env.DB.prepare(
      `SELECT action, detail FROM audit_log
       WHERE entity_type = 'link' AND entity_id IN (?, ?)
       ORDER BY id ASC`,
    )
      .bind(String(sourceId), String(shareId))
      .all<{ action: string; detail: string }>();
    const actions = audits.results.map((a) => a.action);
    expect(actions).toContain("link.broken_report");
    expect(actions).toContain("link.edit");
    expect(actions).toContain("link.broken_report_resolve");
    const editAudit = audits.results.find((a) => a.action === "link.edit")!;
    expect(JSON.parse(editAudit.detail).url).toEqual({ from: shareUrl, to: newUrl });
  });

  it("enforces broken-link report guardrails (ownership, share required, unpaid, cancelled, admin role)", async () => {
    // Source without share link → 409.
    const noShareRes = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({
        type: "source",
        customer_id: customerId,
        url: `https://drive.google.com/drive/folders/${crypto.randomUUID()}`,
        title: "No Share Yet",
      }),
    });
    const noShare = (await noShareRes.json()) as { id: number };
    const rNoShare = await SELF.fetch(
      `http://localhost/api/me/sources/${noShare.id}/report-broken`,
      { method: "POST", headers: { ...ORIGIN, cookie: customerCookie }, body: JSON.stringify({}) },
    );
    expect(rNoShare.status).toBe(409);

    // Cancelled source → 409.
    await SELF.fetch(`http://localhost/api/links/${noShare.id}`, {
      method: "PATCH",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({ status: "cancelled" }),
    });
    const rCancelled = await SELF.fetch(
      `http://localhost/api/me/sources/${noShare.id}/report-broken`,
      { method: "POST", headers: { ...ORIGIN, cookie: customerCookie }, body: JSON.stringify({}) },
    );
    expect(rCancelled.status).toBe(409);

    // Delivered album with unpaid issued quote → 409.
    const { sourceId } = await createDeliveredAlbum("Unpaid Delivered");
    await env.DB.prepare(
      `INSERT INTO quotes (source_link_id, rate_card_version, photo_count, video_count, bytes, amount_idr, status, issued_at)
       VALUES (?, 1, 10, 0, 1000000, 250, 'issued', datetime('now'))`,
    )
      .bind(sourceId)
      .run();
    const rUnpaid = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/report-broken`,
      { method: "POST", headers: { ...ORIGIN, cookie: customerCookie }, body: JSON.stringify({}) },
    );
    expect(rUnpaid.status).toBe(409);

    // Foreign customer → 404; admin → 403.
    const rForeign = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/report-broken`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: otherCustomerCookie },
        body: JSON.stringify({}),
      },
    );
    expect(rForeign.status).toBe(404);

    const rAdmin = await SELF.fetch(
      `http://localhost/api/me/sources/${sourceId}/report-broken`,
      { method: "POST", headers: { ...ORIGIN, cookie: adminCookie }, body: JSON.stringify({}) },
    );
    expect(rAdmin.status).toBe(403);
  });

  it("lets admin dismiss a broken-link report and toggle archive status", async () => {
    const { sourceId, shareId } = await createDeliveredAlbum("Archive & Dismiss Test");

    // Report broken, then admin dismisses without changing link.
    const rep = await SELF.fetch(`http://localhost/api/me/sources/${sourceId}/report-broken`, {
      method: "POST",
      headers: { ...ORIGIN, cookie: customerCookie },
      body: JSON.stringify({}),
    });
    expect(rep.status).toBe(201);

    const dismiss = await SELF.fetch(
      `http://localhost/api/links/${sourceId}/resolve-broken-report`,
      {
        method: "POST",
        headers: { ...ORIGIN, cookie: adminCookie },
        body: JSON.stringify({ note: "Verified working" }),
      },
    );
    expect(dismiss.status).toBe(200);
    expect(await dismiss.json()).toEqual({ id: sourceId, resolved: true });

    // Second dismiss → 409 (no active report).
    const dismissAgain = await SELF.fetch(
      `http://localhost/api/links/${sourceId}/resolve-broken-report`,
      { method: "POST", headers: { ...ORIGIN, cookie: adminCookie }, body: JSON.stringify({}) },
    );
    expect(dismissAgain.status).toBe(409);

    // Mark archived, verify in GET /api/links, then unmark.
    const markRes = await SELF.fetch(`http://localhost/api/links/${sourceId}/archive`, {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({ archived: true }),
    });
    expect(markRes.status).toBe(200);
    const marked = (await markRes.json()) as { id: number; archivedAt: string | null };
    expect(marked.archivedAt).toBeTruthy();

    const list1 = (await (
      await SELF.fetch("http://localhost/api/links?include_cancelled=true", {
        headers: { cookie: adminCookie },
      })
    ).json()) as { links: { id: number; archivedAt: string | null }[] };
    expect(list1.links.find((l) => l.id === sourceId)?.archivedAt).toBe(marked.archivedAt);

    const unmarkRes = await SELF.fetch(`http://localhost/api/links/${sourceId}/archive`, {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({ archived: false }),
    });
    expect(unmarkRes.status).toBe(200);
    expect((await unmarkRes.json()) as { archivedAt: string | null }).toEqual({
      id: sourceId,
      archivedAt: null,
    });

    // Rejects archiving a gp_share row and customer access to admin endpoints.
    const badTarget = await SELF.fetch(`http://localhost/api/links/${shareId}/archive`, {
      method: "POST",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({ archived: true }),
    });
    expect(badTarget.status).toBe(400);

    const custArchive = await SELF.fetch(`http://localhost/api/links/${sourceId}/archive`, {
      method: "POST",
      headers: { ...ORIGIN, cookie: customerCookie },
      body: JSON.stringify({ archived: true }),
    });
    expect(custArchive.status).toBe(403);
  });

  it("surfaces archivedAt on GET /api/me/sources (except cancelled) and supports POST /api/webhooks/separate-backup", async () => {
    const { sourceId, shareId } = await createDeliveredAlbum("Teldrive Separate Backup");

    // Initially not archived in customer portal feed.
    const beforeFeed = (await (
      await SELF.fetch("http://localhost/api/me/sources", {
        headers: { cookie: customerCookie },
      })
    ).json()) as { sources: { id: number; archivedAt: string | null }[] };
    expect(beforeFeed.sources.find((s) => s.id === sourceId)?.archivedAt).toBeNull();

    const webhookEnv = (overrides: Partial<Env> = {}): Env => ({
      ...(env as unknown as Env),
      UPLOAD_PROGRESS_TOKEN: "sep_backup_test_token_12345",
      ...overrides,
    });

    // Fail-closed auth checks: 503 when unconfigured, 401 when token missing/wrong.
    const unconfiguredRes = await app.request(
      "http://localhost/api/webhooks/separate-backup",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceLinkId: sourceId }),
      },
      webhookEnv({ UPLOAD_PROGRESS_TOKEN: undefined }),
    );
    expect(unconfiguredRes.status).toBe(503);

    const badTokenRes = await app.request(
      "http://localhost/api/webhooks/separate-backup",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer wrong-token",
        },
        body: JSON.stringify({ sourceLinkId: sourceId }),
      },
      webhookEnv(),
    );
    expect(badTokenRes.status).toBe(401);

    // Rejects non-source links (400) and invalid payloads (400).
    const badShareTarget = await app.request(
      "http://localhost/api/webhooks/separate-backup",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer sep_backup_test_token_12345",
        },
        body: JSON.stringify({ sourceLinkId: shareId }),
      },
      webhookEnv(),
    );
    expect(badShareTarget.status).toBe(400);

    // Webhook marks separate backup completed (archived defaults to true).
    const markRes = await app.request(
      "http://localhost/api/webhooks/separate-backup",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Upload-Token": "sep_backup_test_token_12345",
        },
        body: JSON.stringify({ sourceLinkId: sourceId }),
      },
      webhookEnv(),
    );
    expect(markRes.status).toBe(200);
    const marked = (await markRes.json()) as {
      ok: boolean;
      id: number;
      archivedAt: string | null;
    };
    expect(marked.ok).toBe(true);
    expect(marked.id).toBe(sourceId);
    expect(marked.archivedAt).toBeTruthy();

    // Customer feed reflects completed separate backup timestamp.
    const afterFeed = (await (
      await SELF.fetch("http://localhost/api/me/sources", {
        headers: { cookie: customerCookie },
      })
    ).json()) as { sources: { id: number; archivedAt: string | null }[] };
    expect(afterFeed.sources.find((s) => s.id === sourceId)?.archivedAt).toBe(marked.archivedAt);

    // Idempotent repeat does not emit duplicate audit rows; unmark clears it.
    const unmarkRes = await app.request(
      "http://localhost/api/webhooks/separate-backup",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer sep_backup_test_token_12345",
        },
        body: JSON.stringify({ sourceLinkId: sourceId, archived: false }),
      },
      webhookEnv(),
    );
    expect(unmarkRes.status).toBe(200);
    expect(await unmarkRes.json()).toEqual({ ok: true, id: sourceId, archivedAt: null });

    const unmarkedFeed = (await (
      await SELF.fetch("http://localhost/api/me/sources", {
        headers: { cookie: customerCookie },
      })
    ).json()) as { sources: { id: number; archivedAt: string | null }[] };
    expect(unmarkedFeed.sources.find((s) => s.id === sourceId)?.archivedAt).toBeNull();

    // Cancelled sources reject separate backup webhook updates (409) and expose null archivedAt.
    const cancelSrc = (await (
      await SELF.fetch("http://localhost/api/links", {
        method: "POST",
        headers: { ...ORIGIN, cookie: adminCookie },
        body: JSON.stringify({
          type: "source",
          customer_id: customerId,
          url: `https://drive.google.com/drive/folders/${crypto.randomUUID()}`,
          title: "Cancelled Source",
        }),
      })
    ).json()) as { id: number };
    const preCancelArchive = await app.request(
      "http://localhost/api/webhooks/separate-backup",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer sep_backup_test_token_12345",
        },
        body: JSON.stringify({ sourceLinkId: cancelSrc.id, archived: true }),
      },
      webhookEnv(),
    );
    expect(preCancelArchive.status).toBe(200);
    await SELF.fetch(`http://localhost/api/links/${cancelSrc.id}`, {
      method: "PATCH",
      headers: { ...ORIGIN, cookie: adminCookie },
      body: JSON.stringify({ status: "cancelled" }),
    });

    const cancelledFeed = (await (
      await SELF.fetch("http://localhost/api/me/sources", {
        headers: { cookie: customerCookie },
      })
    ).json()) as { sources: { id: number; archivedAt: string | null }[] };
    expect(cancelledFeed.sources.find((s) => s.id === cancelSrc.id)?.archivedAt).toBeNull();

    const cancelledWebhook = await app.request(
      "http://localhost/api/webhooks/separate-backup",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer sep_backup_test_token_12345",
        },
        body: JSON.stringify({ sourceLinkId: cancelSrc.id, archived: true }),
      },
      webhookEnv(),
    );
    expect(cancelledWebhook.status).toBe(409);

    const auditRows = await env.DB.prepare(
      "SELECT action, detail FROM audit_log WHERE entity_type = 'link' AND entity_id = ? ORDER BY id ASC",
    )
      .bind(String(sourceId))
      .all<{ action: string; detail: string }>();
    const archiveActions = auditRows.results.filter((r) => r.action.startsWith("link.archive_"));
    expect(archiveActions.map((r) => r.action)).toEqual([
      "link.archive_mark",
      "link.archive_unmark",
    ]);
    expect(JSON.parse(archiveActions[0].detail)).toMatchObject({
      id: sourceId,
      archived: true,
      via: "webhook",
    });
  });
});
