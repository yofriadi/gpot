import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { cronAdvanceOne } from "../src/routes/inspection";
import { PAUSE_KEY } from "../src/billing/inspection";
import { resetTokenCacheForTest } from "../src/billing/oauth";
import { stamp } from "../src/billing/time";
import type { Env } from "../src/types";
import { FakeDrive, T0, DAY, photo, video, videoPending, createCustomer, createSource, firstRow, allRows } from "./billing-helpers";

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

it("production cron dispatches first-pass, held/OAuth recovery, and expired-window reissue without another listing", async () => {
  const root = "dispatch-late-metadata";
  drive.setRoot(root, [photo("p", "p.jpg", 100, 100, modified), ...["a", "b", "c"].map((id) => videoPending(id, `${id}.mp4`, modified))]);
  const id = await createSource(await createCustomer(), root);
  await cronAdvanceOne(configured);
  expect(drive.listCalls).toBe(1);
  expect(await quotes(id)).toEqual([]);
  expect(await firstRow("SELECT inspection_state,last_completed_inspection_at FROM links WHERE id=?", id))
    .toEqual({ inspection_state: "idle", last_completed_inspection_at: stamp(T0) });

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

  now = T0 + 25 * HOUR;
  await cronAdvanceOne(configured);
  expect((await quotes(id))[0]).toMatchObject({ status: "issued", video_count: 0 });
  now = T0 + 144 * HOUR;
  drive.folders.get(root)![1] = video("a", "a.mp4", 720, 480, 60_000, modified);
  await cronAdvanceOne(configured);
  expect((await quotes(id)).at(-1)).toMatchObject({ status: "issued", video_count: 1 });
  now = T0 + 145 * HOUR;
  drive.folders.get(root)![2] = video("b", "b.mp4", 720, 480, 60_000, modified);
  await cronAdvanceOne(configured);
  expect((await quotes(id)).at(-1)!.status).toBe("stale");
  const before = requests.length;
  now = T0 + 168 * HOUR;
  await cronAdvanceOne(configured);
  expect(requests).toHaveLength(before); // includes zero token mints, not just no files.list
  expect((await quotes(id)).at(-1)).toMatchObject({ status: "issued", video_count: 2 });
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
