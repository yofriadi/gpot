import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import app from "../src/index";
import {
  KICK_PRIOR_SUBREQUESTS,
  cronAdvanceOne,
  kickSourceInspection,
} from "../src/routes/inspection";
import {
  MAX_SUBREQUESTS,
  PAUSE_KEY,
  advanceInspection,
} from "../src/billing/inspection";
import { resetTokenCacheForTest } from "../src/billing/oauth";
import { stamp } from "../src/billing/time";
import { SESSION_COOKIE, createSession } from "../src/sessions";
import type { Env } from "../src/types";
import {
  FakeDrive,
  T0,
  DAY,
  photo,
  video,
  videoPending,
  adminActor,
  createCustomer,
  createSource,
  firstRow,
  allRows,
} from "./billing-helpers";

const configured: Env = {
  DB: env.DB, SESSIONS: env.SESSIONS,
  GOOGLE_CLIENT_ID: "test-client", GOOGLE_CLIENT_SECRET: "test-secret", GOOGLE_REFRESH_TOKEN: "test-refresh",
};
const HOUR = DAY / 24;
const modified = "2026-07-01T00:00:00.000Z";
let now: number;
let drive: FakeDrive;
let rejectMetadata: boolean;
let requests: URL[];
const quotes = (id: number) => allRows<{ id: number; status: string; amount_idr: number; video_count: number }>(
  "SELECT * FROM quotes WHERE source_link_id=? ORDER BY id", id,
);

beforeEach(async () => {
  now = T0;
  drive = new FakeDrive();
  requests = [];
  rejectMetadata = false;
  resetTokenCacheForTest();
  await env.SESSIONS.delete(PAUSE_KEY);
  await env.DB.prepare("UPDATE links SET status='cancelled' WHERE type='source'").run();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  // Exercise the real production dispatcher, OAuth mint/cache, HTTP Drive client,
  // and D1/KV engine. Only outbound HTTP responses and the clock are synthetic.
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push(url);
    if (url.href === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "test-access", expires_in: 3600 });
    }
    if (url.origin !== "https://www.googleapis.com") throw new Error(`Unexpected HTTP request ${url}`);
    if (url.pathname === "/drive/v3/files") {
      const q = url.searchParams.get("q") ?? "";
      const root = /^'([^']+)' in parents/.exec(q)?.[1];
      if (!root) throw new Error(`Missing folder in ${url}`);
      return Response.json(await drive.listFiles(root, { pageToken: url.searchParams.get("pageToken") }));
    }
    if (url.pathname.startsWith("/drive/v3/files/")) {
      if (rejectMetadata) {
        rejectMetadata = false;
        return Response.json({ error: { message: "token rejected" } }, { status: 401 });
      }
      return Response.json(await drive.getFileMeta(decodeURIComponent(url.pathname.split("/").at(-1)!)));
    }
    throw new Error(`Unexpected Drive endpoint ${url}`);
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetTokenCacheForTest();
});

it("production cron dispatches first-pass, held/OAuth recovery, and all-or-nothing review graduation without another listing", async () => {
  const root = "dispatch-late-metadata";
  drive.setRoot(root, [photo("p", "p.jpg", 100, 100, modified), ...["a", "b", "c"].map((id) => videoPending(id, `${id}.mp4`, modified))]);
  const id = await createSource(await createCustomer(), root);
  await cronAdvanceOne(configured);
  expect(drive.listCalls).toBe(1);
  expect(await quotes(id)).toEqual([]);
  expect(await firstRow("SELECT inspection_state,last_completed_inspection_at FROM links WHERE id=?", id))
    .toEqual({ inspection_state: "idle", last_completed_inspection_at: stamp(T0) });

  // OAuth failure during pending poll pauses cleanly without losing the pass.
  now = T0 + 23 * HOUR;
  rejectMetadata = true;
  await cronAdvanceOne(configured);
  expect(await env.SESSIONS.get(PAUSE_KEY)).not.toBeNull();
  expect(await firstRow("SELECT inspection_state,lease_owner FROM links WHERE id=?", id))
    .toEqual({ inspection_state: "idle", lease_owner: null });
  const pausedRequests = requests.length;
  await cronAdvanceOne(configured);
  expect(requests).toHaveLength(pausedRequests);
  await env.SESSIONS.delete(PAUSE_KEY);

  // Video `a` resolves before 24h; `b` and `c` stay pending until hold expiry.
  now = T0 + 23.5 * HOUR;
  drive.folders.get(root)![1] = video("a", "a.mp4", 720, 480, 60_000, modified);
  await cronAdvanceOne(configured);
  expect(await quotes(id)).toEqual([]); // all-or-nothing: still waiting on b and c

  // Past 24h: unresolved videos `b` and `c` graduate to needs_review (NO partial quote).
  now = T0 + 25 * HOUR;
  await cronAdvanceOne(configured);
  expect(await quotes(id)).toEqual([]);
  const afterHold = await allRows<{ drive_file_id: string; pending_metadata: number; needs_review: number }>(
    "SELECT drive_file_id, pending_metadata, needs_review FROM ledger_entries WHERE source_link_id=? ORDER BY drive_file_id",
    id,
  );
  expect(afterHold).toEqual([
    { drive_file_id: "a", pending_metadata: 0, needs_review: 0 },
    { drive_file_id: "b", pending_metadata: 0, needs_review: 1 },
    { drive_file_id: "c", pending_metadata: 0, needs_review: 1 },
    { drive_file_id: "p", pending_metadata: 0, needs_review: 0 },
  ]);

  // Cron stops touching Drive while awaiting admin review.
  const before = requests.length;
  now = T0 + 26 * HOUR;
  await cronAdvanceOne(configured);
  expect(requests).toHaveLength(before);

  // Admin resolves `b` and `c` (exclude), then cron issues ONE complete quote with zero Drive calls.
  await env.DB.prepare("UPDATE ledger_entries SET needs_review=0, excluded=1 WHERE source_link_id=? AND needs_review=1").bind(id).run();
  now = T0 + 27 * HOUR;
  await cronAdvanceOne(configured);
  expect(requests).toHaveLength(before); // zero Drive calls / zero token mints
  expect(await quotes(id)).toHaveLength(1);
  expect((await quotes(id))[0]).toMatchObject({ status: "issued", photo_count: 1, video_count: 1 });
  expect(drive.listCalls).toBe(1);
  expect(await firstRow("SELECT last_completed_inspection_at FROM links WHERE id=?", id))
    .toEqual({ last_completed_inspection_at: stamp(T0) });
  now += HOUR;
  await cronAdvanceOne(configured);
  expect(requests).toHaveLength(before);
});

it("production cron resumes a released checkpoint using Continue, without restarting the pass", async () => {
  const root = "dispatch-checkpoint";
  drive.pageSize = 1;
  drive.setRoot(root, Array.from({ length: 6 }, (_, i) => photo(`p${i}`, "p.jpg", 100, 100, modified)));
  const id = await createSource(await createCustomer(), root);
  await cronAdvanceOne(configured);
  expect(await firstRow("SELECT inspection_state,lease_owner,pass_started_at,last_completed_inspection_at FROM links WHERE id=?", id))
    .toEqual({ inspection_state: "running", lease_owner: null, pass_started_at: stamp(T0), last_completed_inspection_at: null });
  now += HOUR;
  await cronAdvanceOne(configured);
  expect(drive.listCalls).toBe(6);
  expect(await firstRow("SELECT inspection_state,last_completed_inspection_at FROM links WHERE id=?", id))
    .toEqual({ inspection_state: "idle", last_completed_inspection_at: stamp(T0) });
  expect((await quotes(id))[0].status).toBe("issued");
});

it("a deterministic pricing failure does not consume every production cron tick", async () => {
  const customer = await createCustomer();
  const bad = await createSource(customer, "dispatch-overflow");
  const good = await createSource(customer, "dispatch-good");
  drive.setRoot("dispatch-overflow", [photo("big", "big.jpg", 100, 100, modified, Number.MAX_SAFE_INTEGER), photo("one", "one.jpg", 100, 100, modified, 1)]);
  drive.setRoot("dispatch-good", [photo("good", "good.jpg", 100, 100, modified)]);
  await cronAdvanceOne(configured);
  expect(await firstRow("SELECT inspection_state,lease_owner FROM links WHERE id=?", bad))
    .toEqual({ inspection_state: "failed", lease_owner: null });
  now += DAY;
  await cronAdvanceOne(configured);
  expect((await quotes(good))[0].status).toBe("issued");
  expect(await quotes(bad)).toEqual([]);
});

it("production cron makes no calls or state changes when OAuth is unconfigured", async () => {
  const id = await createSource(await createCustomer(), "dispatch-unconfigured");
  const before = await firstRow("SELECT * FROM links WHERE id=?", id);
  await cronAdvanceOne({ DB: env.DB, SESSIONS: env.SESSIONS });
  expect(requests).toEqual([]);
  expect(await firstRow("SELECT * FROM links WHERE id=?", id)).toEqual(before);
});

function createCountingEnv(baseEnv: Env) {
  let tally = 0;
  function wrapStatement(stmt: D1PreparedStatement): D1PreparedStatement {
    return new Proxy(stmt, {
      get(target, prop, receiver) {
        if (prop === "bind") {
          return (...values: unknown[]) => wrapStatement(target.bind(...values));
        }
        if (prop === "first" || prop === "all" || prop === "run" || prop === "raw") {
          return (...args: unknown[]) => {
            tally++;
            const fn = target[prop as keyof D1PreparedStatement] as (...a: unknown[]) => unknown;
            return fn.apply(target, args);
          };
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === "function" ? val.bind(target) : val;
      },
    });
  }
  const dbProxy = new Proxy(baseEnv.DB, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        return (statements: D1PreparedStatement[]) => {
          tally++;
          return target.batch(statements);
        };
      }
      if (prop === "prepare") {
        return (query: string) => wrapStatement(target.prepare(query));
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  const kvProxy = new Proxy(baseEnv.SESSIONS, {
    get(target, prop, receiver) {
      if (prop === "get" || prop === "put" || prop === "delete") {
        return (...args: unknown[]) => {
          tally++;
          const fn = target[prop as keyof KVNamespace] as (...a: unknown[]) => unknown;
          return fn.apply(target, args);
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  return {
    env: { ...baseEnv, DB: dbProxy, SESSIONS: kvProxy },
    get tally() {
      return tally;
    },
  };
}

it("kick runs the first pass immediately under the subrequest cap (task 4.1)", async () => {
  const root = "kick-pass-immediate";
  drive.setRoot(root, [
    photo("p1", "photo1.jpg", 100, 100, modified),
    videoPending("v1", "video1.mp4", modified),
  ]);
  const customerId = await createCustomer();
  const id = await createSource(customerId, root);

  const result = await kickSourceInspection(configured, id, "submission");
  expect(result).not.toBeNull();
  expect(result!.subrequests).toBeLessThanOrEqual(MAX_SUBREQUESTS);
  expect(drive.listCalls).toBe(1);

  const row = await firstRow<{
    inspection_state: string;
    last_completed_inspection_at: string | null;
  }>("SELECT inspection_state, last_completed_inspection_at FROM links WHERE id=?", id);
  expect(row?.inspection_state).toBe("idle");
  expect(row?.last_completed_inspection_at).toBe(stamp(now));

  const ledger = await firstRow("SELECT * FROM ledger_entries WHERE source_link_id=?", id);
  expect(ledger).not.toBeNull();

  const audit = await firstRow(
    "SELECT * FROM audit_log WHERE action='inspection.complete' AND entity_id=?",
    String(id),
  );
  expect(audit).not.toBeNull();
});

it("kick guards reject non-first-pass states without Drive calls (task 4.2)", async () => {
  const customerId = await createCustomer();
  const root = "guard-cases";
  drive.setRoot(root, [photo("p", "p.jpg", 100, 100, modified)]);

  const assertGuarded = async (id: number, envToUse: Env = configured) => {
    const listCallsBefore = drive.listCalls;
    const rowBefore = await firstRow("SELECT * FROM links WHERE id=?", id);
    const result = await kickSourceInspection(envToUse, id, "submission");
    expect(result).toBeNull();
    expect(drive.listCalls).toBe(listCallsBefore);
    const rowAfter = await firstRow("SELECT * FROM links WHERE id=?", id);
    expect(rowAfter).toEqual(rowBefore);
  };

  // 1. running lease held
  const idRunning = await createSource(customerId, root);
  await env.DB.prepare(
    `UPDATE links SET inspection_state='running', lease_owner='held',
       lease_expires_at=? WHERE id=?`,
  ).bind(stamp(now + DAY), idRunning).run();
  await assertGuarded(idRunning);

  // 2. failed
  const idFailed = await createSource(customerId, root);
  await env.DB.prepare(
    "UPDATE links SET inspection_state='failed', failed_reason='error' WHERE id=?",
  ).bind(idFailed).run();
  await assertGuarded(idFailed);

  // 3. completed pass exists
  const idCompleted = await createSource(customerId, root);
  await env.DB.prepare(
    "UPDATE links SET inspection_state='idle', last_completed_inspection_at=? WHERE id=?",
  ).bind(stamp(now), idCompleted).run();
  await assertGuarded(idCompleted);

  // 4. cancelled
  const idCancelled = await createSource(customerId, root, "cancelled");
  await assertGuarded(idCancelled);

  // 5. non-Drive URL
  const resNonDrive = await env.DB.prepare(
    `INSERT INTO links (type, url, title, status, customer_id)
     VALUES ('source', 'https://example.com/not-drive', 'Non Drive', 'backing_up', ?)`,
  ).bind(customerId).run();
  const idNonDrive = Number(resNonDrive.meta.last_row_id);
  await assertGuarded(idNonDrive);

  // 6. OAuth unconfigured
  const idUnconf = await createSource(customerId, root);
  const unconfiguredEnv: Env = { DB: env.DB, SESSIONS: env.SESSIONS };
  await assertGuarded(idUnconf, unconfiguredEnv);

  // 7. no admin actor
  const idNoAdmin = await createSource(customerId, root);
  const noAdminDb = new Proxy(env.DB, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (query: string) => {
          if (query.includes("WHERE role = 'admin'")) {
            return {
              bind: () => ({ first: async () => null }),
              first: async () => null,
            } as unknown as D1PreparedStatement;
          }
          return target.prepare(query);
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  await assertGuarded(idNoAdmin, { ...configured, DB: noAdminDb });

  // 8. checkpointed mid-pass (inspection_state='running' with lease released)
  const idCheckpointed = await createSource(customerId, root);
  await env.DB.prepare(
    `UPDATE links SET inspection_state='running', lease_owner=NULL,
       lease_expires_at=NULL, pass_started_at=? WHERE id=?`,
  ).bind(stamp(now), idCheckpointed).run();
  await assertGuarded(idCheckpointed);
});

it("customer submission triggers kick end-to-end (task 4.3)", async () => {
  const customerId = await createCustomer();
  const custRow = await firstRow<{ email: string }>(
    "SELECT email FROM users WHERE id=?",
    customerId,
  );
  const { token } = await createSession(env.SESSIONS, {
    id: customerId,
    email: custRow!.email,
    name: "Customer",
    role: "customer",
  });
  const cookie = `${SESSION_COOKIE}=${token}`;

  const root = "submission-e2e-root";
  drive.setRoot(root, [photo("pic1", "pic1.jpg", 100, 100, modified)]);

  const req = new Request("http://localhost/api/me/sources", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost", cookie },
    body: JSON.stringify({
      url: `https://drive.google.com/drive/folders/${root}`,
      title: "My Album",
    }),
  });

  const ctx = createExecutionContext();
  const res = await app.fetch(req, configured, ctx);
  expect(res.status).toBe(201);
  const body = await res.json<{ id: number; status: string }>();
  expect(body.status).toBe("preparing_quote");

  await waitOnExecutionContext(ctx);

  const row = await firstRow<{
    inspection_state: string;
    last_completed_inspection_at: string | null;
  }>("SELECT inspection_state, last_completed_inspection_at FROM links WHERE id=?", body.id);
  expect(row?.inspection_state).toBe("idle");
  expect(row?.last_completed_inspection_at).toBe(stamp(now));

  const quoteRows = await quotes(body.id);
  expect(quoteRows).toHaveLength(1);
  expect(quoteRows[0].status).toBe("issued");

  const ledgerRows = await allRows(
    "SELECT * FROM ledger_entries WHERE source_link_id=?",
    body.id,
  );
  expect(ledgerRows.length).toBeGreaterThan(0);
});

it("admin gp_share creation triggers kick for the source link (task 4.4)", async () => {
  const customerId = await createCustomer();
  const root = "share-kick-e2e-root";
  drive.setRoot(root, [photo("p", "p.jpg", 100, 100, modified)]);
  const sourceId = await createSource(customerId, root);

  const admin = await adminActor();
  const { token } = await createSession(env.SESSIONS, {
    id: admin.id,
    email: admin.email,
    name: "Admin",
    role: "admin",
  });
  const cookie = `${SESSION_COOKIE}=${token}`;

  const req = new Request("http://localhost/api/links", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost", cookie },
    body: JSON.stringify({
      type: "gp_share",
      url: "https://photos.app.goo.gl/share-e2e",
      title: "Shared Album",
      source_link_id: sourceId,
    }),
  });

  const ctx = createExecutionContext();
  const res = await app.fetch(req, configured, ctx);
  expect(res.status).toBe(201);
  const body = await res.json<{ id: number; type: string; sourceLinkId: number }>();
  expect(body.type).toBe("gp_share");
  expect(body.sourceLinkId).toBe(sourceId);

  await waitOnExecutionContext(ctx);

  const sourceRow = await firstRow<{
    inspection_state: string;
    last_completed_inspection_at: string | null;
  }>("SELECT inspection_state, last_completed_inspection_at FROM links WHERE id=?", sourceId);
  expect(sourceRow?.inspection_state).toBe("idle");
  expect(sourceRow?.last_completed_inspection_at).toBe(stamp(now));

  const quoteRows = await quotes(sourceId);
  expect(quoteRows).toHaveLength(1);
  expect(quoteRows[0].status).toBe("issued");
});

it("kick failure path logs error, leaves 201 intact, and allows retry (task 4.5)", async () => {
  const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  const customerId = await createCustomer();
  const custRow = await firstRow<{ email: string }>(
    "SELECT email FROM users WHERE id=?",
    customerId,
  );
  const { token } = await createSession(env.SESSIONS, {
    id: customerId,
    email: custRow!.email,
    name: "Customer",
    role: "customer",
  });
  const cookie = `${SESSION_COOKIE}=${token}`;

  const root = "failure-kick-root";
  const listFilesSpy = vi.spyOn(drive, "listFiles").mockImplementation(async (f) => {
    if (f === root) throw new Error("Simulated Drive network failure");
    return { files: [] };
  });

  const req = new Request("http://localhost/api/me/sources", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost", cookie },
    body: JSON.stringify({
      url: `https://drive.google.com/drive/folders/${root}`,
      title: "Failing Album",
    }),
  });

  const ctx = createExecutionContext();
  const res = await app.fetch(req, configured, ctx);
  expect(res.status).toBe(201);
  const body = await res.json<{ id: number; status: string }>();

  await waitOnExecutionContext(ctx);

  expect(consoleErrorSpy).toHaveBeenCalled();
  const loggedError = consoleErrorSpy.mock.calls.find((call) =>
    typeof call[0] === "string" && call[0].includes(`submission kick for source ${body.id}`),
  );
  expect(loggedError).toBeTruthy();

  const failedRow = await firstRow<{
    inspection_state: string;
    failed_reason: string;
  }>("SELECT inspection_state, failed_reason FROM links WHERE id=?", body.id);
  expect(failedRow?.inspection_state).toBe("failed");
  expect(failedRow?.failed_reason).toContain("Simulated Drive network failure");

  // Restore Drive and assert admin retry can inspect and quote the source
  listFilesSpy.mockRestore();
  drive.setRoot(root, [photo("p", "p.jpg", 100, 100, modified)]);

  const admin = await adminActor();
  const retryResult = await advanceInspection(
    {
      d1: env.DB,
      kv: env.SESSIONS,
      drive,
      actorId: admin.id,
      actorEmail: admin.email,
      nowMs: now,
    },
    body.id,
    "retry",
  );
  expect(retryResult.outcome).toBe("completed");

  const recoveredRow = await firstRow<{ inspection_state: string }>(
    "SELECT inspection_state FROM links WHERE id=?",
    body.id,
  );
  expect(recoveredRow?.inspection_state).toBe("idle");
  expect((await quotes(body.id))[0].status).toBe("issued");
});

it("pins KICK_PRIOR_SUBREQUESTS tallying executed subrequests (task 4.6)", async () => {
  const customerId = await createCustomer();
  const custRow = await firstRow<{ email: string }>(
    "SELECT email FROM users WHERE id=?",
    customerId,
  );
  const { token: custToken } = await createSession(env.SESSIONS, {
    id: customerId,
    email: custRow!.email,
    name: "Customer",
    role: "customer",
  });
  const custCookie = `${SESSION_COOKIE}=${custToken}`;

  const admin = await adminActor();
  const { token: adminToken } = await createSession(env.SESSIONS, {
    id: admin.id,
    email: admin.email,
    name: "Admin",
    role: "admin",
  });
  const adminCookie = `${SESSION_COOKIE}=${adminToken}`;

  const root = "counting-root";
  drive.setRoot(root, [photo("p", "p.jpg", 100, 100, modified)]);
  const sourceId = await createSource(customerId, root);

  // 1. Unset OAuth run for POST /api/me/sources -> matches KICK_PRIOR_SUBREQUESTS.submission
  const unconfCounting = createCountingEnv({ DB: env.DB, SESSIONS: env.SESSIONS });
  const subReq = new Request("http://localhost/api/me/sources", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost",
      cookie: custCookie,
    },
    body: JSON.stringify({
      url: `https://drive.google.com/drive/folders/${root}`,
      title: "Counting Album",
    }),
  });
  const subCtx = createExecutionContext();
  const subRes = await app.fetch(subReq, unconfCounting.env, subCtx);
  expect(subRes.status).toBe(201);
  await waitOnExecutionContext(subCtx);
  expect(unconfCounting.tally).toBe(KICK_PRIOR_SUBREQUESTS.submission);

  // 2. Unset OAuth run for POST /api/links type=gp_share -> matches KICK_PRIOR_SUBREQUESTS.share
  const shareCounting = createCountingEnv({ DB: env.DB, SESSIONS: env.SESSIONS });
  const shareReq = new Request("http://localhost/api/links", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost",
      cookie: adminCookie,
    },
    body: JSON.stringify({
      type: "gp_share",
      url: "https://photos.app.goo.gl/counting-share",
      title: "Counting Share",
      source_link_id: sourceId,
    }),
  });
  const shareCtx = createExecutionContext();
  const shareRes = await app.fetch(shareReq, shareCounting.env, shareCtx);
  expect(shareRes.status).toBe(201);
  await waitOnExecutionContext(shareCtx);
  expect(shareCounting.tally).toBe(KICK_PRIOR_SUBREQUESTS.share);

  // 3. Configured run: total executed calls for the whole invocation stay <= MAX_SUBREQUESTS
  const fullCounting = createCountingEnv(configured);
  const fullReq = new Request("http://localhost/api/me/sources", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost",
      cookie: custCookie,
    },
    body: JSON.stringify({
      url: `https://drive.google.com/drive/folders/${root}`,
      title: "Full Counting Album",
    }),
  });
  const fullCtx = createExecutionContext();
  const fullRes = await app.fetch(fullReq, fullCounting.env, fullCtx);
  expect(fullRes.status).toBe(201);
  await waitOnExecutionContext(fullCtx);
  expect(fullCounting.tally).toBeLessThanOrEqual(MAX_SUBREQUESTS);
});
