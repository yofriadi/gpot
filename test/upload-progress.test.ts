/**
 * Live upload progress integration & unit tests:
 *   - POST /api/webhooks/upload-progress auth (fail-closed 503, 401, Bearer & X-Upload-Token)
 *   - Payload validation, source checks (404 non-source / unknown, 409 cancelled)
 *   - GET /api/me/sources customer DTO projection (backing_up only, byte-weighted %,
 *     99% cap while running, staleness hides ETA, non-customer statuses suppressed)
 *   - Automatic cleanup when admin attaches a gp_share link
 *   - Local lumen-cli wrapper helpers (arg parsing, DB path resolution, dedup-safe ETA)
 */

import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import app from "../src/index";
import { SELF } from "./env";
import { loginViaApi } from "./login-helper";
import { createSource, firstRow } from "./billing-helpers";
import { createQuote, issueQuote, recordPayment } from "../src/billing/quotes";
import { stamp } from "../src/billing/time";
import {
  UPLOAD_PROGRESS_STALE_MS,
  computeUploadPercent,
  toCustomerUploadProgress,
} from "../src/upload-progress";
import {
  buildProgressPayload,
  createCliProgressTracker,
  createThroughputEstimator,
  mapLumenRunStatus,
  parseDotEnvFile,
  parseWrapperArgs,
  resolveLumenDbPath,
} from "../scripts/lumen-progress-lib.mjs";
import type { Env } from "../src/types";
import type { Album } from "../src/app/api";

const TEST_UPLOAD_TOKEN = "upl_test_secret_token_987654321";

function testEnv(overrides: Partial<Env> = {}): Env {
  return {
    ...(env as unknown as Env),
    UPLOAD_PROGRESS_TOKEN: TEST_UPLOAD_TOKEN,
    ...overrides,
  };
}

async function seedPaidSource(email: string) {
  const admin = await firstRow<{ id: number }>("SELECT id FROM users WHERE role = 'admin'");
  const custRes = await env.DB.prepare(
    "INSERT INTO users (email, name, role) VALUES (?, 'Progress Customer', 'customer')",
  )
    .bind(email)
    .run();
  const customerId = Number(custRes.meta.last_row_id);
  const sourceId = await createSource(customerId, `Upload-${crypto.randomUUID().slice(0, 6)}`);
  const nowMs = Date.now();
  const ts = stamp(nowMs - 60_000);
  await env.DB.prepare("UPDATE links SET last_completed_inspection_at = ? WHERE id = ?")
    .bind(ts, sourceId)
    .run();
  await env.DB.prepare(
    `INSERT INTO ledger_entries
       (source_link_id, drive_file_id, file_name, mime, bytes, width, height, duration_ms, drive_modified_time, metered_at)
     VALUES (?, ?, 'shoot.mp4', 'video/mp4', 4000000000, 3840, 2160, 120000, ?, ?)`,
  )
    .bind(sourceId, `file-${crypto.randomUUID()}`, ts, ts)
    .run();

  const actor = { id: admin!.id, email: "admin@gpot.test" };
  const { quote } = await createQuote(env.DB, sourceId, actor, undefined);
  const issued = await issueQuote(env.DB, quote.id, actor, nowMs);
  await recordPayment(env.DB, issued.id, issued.amount_idr, "QRIS", actor, nowMs);

  return { customerId, sourceId };
}

function webhookPost(
  body: unknown,
  headers: Record<string, string> = {},
  envOverrides: Partial<Env> = {},
) {
  const req = new Request("http://localhost/api/webhooks/upload-progress", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return app.fetch(req, testEnv(envOverrides));
}

describe("POST /api/webhooks/upload-progress", () => {
  it("fails closed with 503 when UPLOAD_PROGRESS_TOKEN is not configured", async () => {
    const res = await webhookPost(
      { sourceLinkId: 1, runId: "cli-1-1", status: "running", totalItems: 10, completedItems: 1, totalBytes: 100, completedBytes: 10 },
      { Authorization: `Bearer ${TEST_UPLOAD_TOKEN}` },
      { UPLOAD_PROGRESS_TOKEN: "" },
    );
    expect(res.status).toBe(503);
  });

  it("rejects missing or wrong tokens with 401 without requiring CSRF Origin", async () => {
    const noAuth = await webhookPost({ sourceLinkId: 1 });
    expect(noAuth.status).toBe(401);

    const wrong = await webhookPost(
      { sourceLinkId: 1 },
      { Authorization: "Bearer wrong-token" },
    );
    expect(wrong.status).toBe(401);
  });

  it("validates payloads and rejects unknown or cancelled sources", async () => {
    const { sourceId } = await seedPaidSource(`val-${crypto.randomUUID().slice(0, 6)}@gpot.test`);

    const badJson = await webhookPost("{not-json", {
      Authorization: `Bearer ${TEST_UPLOAD_TOKEN}`,
    });
    expect(badJson.status).toBe(400);

    const badStatus = await webhookPost(
      {
        sourceLinkId: sourceId,
        runId: "cli-1-1",
        status: "bogus",
        totalItems: 10,
        completedItems: 2,
        totalBytes: 1000,
        completedBytes: 200,
      },
      { Authorization: `Bearer ${TEST_UPLOAD_TOKEN}` },
    );
    expect(badStatus.status).toBe(400);

    const missingSource = await webhookPost(
      {
        sourceLinkId: 999_999,
        runId: "cli-1-1",
        status: "running",
        totalItems: 10,
        completedItems: 2,
        totalBytes: 1000,
        completedBytes: 200,
      },
      { "X-Upload-Token": TEST_UPLOAD_TOKEN },
    );
    expect(missingSource.status).toBe(404);

    // Cancel source → 409
    await env.DB.prepare("UPDATE links SET status = 'cancelled', cancelled_at = datetime('now') WHERE id = ?")
      .bind(sourceId)
      .run();
    const cancelledRes = await webhookPost(
      {
        sourceLinkId: sourceId,
        runId: "cli-1-1",
        status: "running",
        totalItems: 10,
        completedItems: 2,
        totalBytes: 1000,
        completedBytes: 200,
      },
      { Authorization: `Bearer ${TEST_UPLOAD_TOKEN}` },
    );
    expect(cancelledRes.status).toBe(409);
  });

  it("upserts progress, surfaces it on GET /api/me/sources while backing_up, handles staleness, and clears on gp_share delivery", async () => {
    const email = `live-${crypto.randomUUID().slice(0, 6)}@gpot.test`;
    const { sourceId } = await seedPaidSource(email);
    const custCookie = await loginViaApi(email);

    // 1. Push running progress via Bearer token
    const push1 = await webhookPost(
      {
        sourceLinkId: sourceId,
        runId: "cli-1765750000000-4242",
        status: "running",
        totalItems: 100,
        completedItems: 40,
        uploadedItems: 35,
        skippedItems: 5,
        failedItems: 0,
        totalBytes: 2_000_000_000,
        completedBytes: 1_280_000_000,
        uploadedBytes: 1_100_000_000,
        bytesPerSec: 2_000_000,
        etaSeconds: 360,
        startedAt: "2026-12-15T00:00:00.000Z",
      },
      { Authorization: `Bearer ${TEST_UPLOAD_TOKEN}` },
    );
    expect(push1.status).toBe(200);
    const push1Json = (await push1.json()) as {
      ok: boolean;
      percent: number;
      etaSeconds: number | null;
    };
    expect(push1Json.ok).toBe(true);
    expect(push1Json.percent).toBe(64);
    expect(push1Json.etaSeconds).toBe(360);

    // 2. Customer feed sees backing_up + live uploadProgress
    const feed1 = await SELF.fetch("http://localhost/api/me/sources", {
      headers: { Cookie: custCookie },
    });
    expect(feed1.status).toBe(200);
    const { sources: sources1 } = (await feed1.json()) as { sources: Album[] };
    const album1 = sources1.find((a) => a.id === sourceId)!;
    expect(album1.status).toBe("backing_up");
    expect(album1.uploadProgress).toMatchObject({
      status: "running",
      percent: 64,
      totalItems: 100,
      completedItems: 40,
      totalBytes: 2_000_000_000,
      completedBytes: 1_280_000_000,
      stale: false,
    });
    expect(album1.uploadProgress!.etaSeconds).toBeGreaterThan(300);
    expect(album1.uploadProgress!.etaSeconds).toBeLessThanOrEqual(360);

    // 3. Simulate stale heartbeat (> 5 min old) → stale=true, etaSeconds=null
    const staleIso = stamp(Date.now() - UPLOAD_PROGRESS_STALE_MS - 30_000);
    await env.DB.prepare("UPDATE upload_progress SET updated_at = ? WHERE source_link_id = ?")
      .bind(staleIso, sourceId)
      .run();
    const feedStale = await SELF.fetch("http://localhost/api/me/sources", {
      headers: { Cookie: custCookie },
    });
    const { sources: sourcesStale } = (await feedStale.json()) as { sources: Album[] };
    const albumStale = sourcesStale.find((a) => a.id === sourceId)!;
    expect(albumStale.uploadProgress?.stale).toBe(true);
    expect(albumStale.uploadProgress?.etaSeconds).toBeNull();
    expect(albumStale.uploadProgress?.percent).toBe(64);

    // 4. Failed/cancelled upload does not leak alarming error state to customer
    const pushCancelled = await webhookPost(
      {
        sourceLinkId: sourceId,
        runId: "cli-1765750000000-4242",
        status: "cancelled",
        totalItems: 100,
        completedItems: 40,
        totalBytes: 2_000_000_000,
        completedBytes: 1_280_000_000,
      },
      { "X-Upload-Token": TEST_UPLOAD_TOKEN },
    );
    expect(pushCancelled.status).toBe(200);
    const feedCancelled = await SELF.fetch("http://localhost/api/me/sources", {
      headers: { Cookie: custCookie },
    });
    const { sources: sourcesCancelled } = (await feedCancelled.json()) as { sources: Album[] };
    expect(sourcesCancelled.find((a) => a.id === sourceId)!.uploadProgress).toBeNull();

    // 5. Completed upload shows 100% finishing state until gp_share link is attached
    const pushDone = await webhookPost(
      {
        sourceLinkId: sourceId,
        runId: "cli-1765750001000-4243",
        status: "completed",
        totalItems: 100,
        completedItems: 100,
        totalBytes: 2_000_000_000,
        completedBytes: 2_000_000_000,
      },
      { Authorization: `Bearer ${TEST_UPLOAD_TOKEN}` },
    );
    expect(pushDone.status).toBe(200);
    const feedDone = await SELF.fetch("http://localhost/api/me/sources", {
      headers: { Cookie: custCookie },
    });
    const { sources: sourcesDone } = (await feedDone.json()) as { sources: Album[] };
    expect(sourcesDone.find((a) => a.id === sourceId)!.uploadProgress).toMatchObject({
      status: "completed",
      percent: 100,
      etaSeconds: null,
      stale: false,
    });

    // 6. Admin delivers gp_share → album transitions to completed and upload_progress row is cleared
    const adminCookie = await loginViaApi("admin@gpot.test");
    const shareRes = await SELF.fetch("http://localhost/api/links", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost",
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        type: "gp_share",
        url: "https://photos.app.goo.gl/delivered123",
        source_link_id: sourceId,
      }),
    });
    expect(shareRes.status).toBe(201);

    const rowAfterShare = await firstRow<{ source_link_id: number }>(
      `SELECT source_link_id FROM upload_progress WHERE source_link_id = ${sourceId}`,
    );
    expect(rowAfterShare).toBeNull();

    const feedDelivered = await SELF.fetch("http://localhost/api/me/sources", {
      headers: { Cookie: custCookie },
    });
    const { sources: sourcesDelivered } = (await feedDelivered.json()) as { sources: Album[] };
    const albumDelivered = sourcesDelivered.find((a) => a.id === sourceId)!;
    expect(albumDelivered.status).toBe("completed");
    expect(albumDelivered.uploadProgress).toBeNull();
  });
});

describe("upload progress pure helpers", () => {
  it("caps running percentage at 99 and falls back to item count when bytes are 0", () => {
    expect(
      computeUploadPercent({
        status: "running",
        totalBytes: 1000,
        completedBytes: 999,
        totalItems: 10,
        completedItems: 9,
      }),
    ).toBe(99);
    expect(
      computeUploadPercent({
        status: "running",
        totalBytes: 0,
        completedBytes: 0,
        totalItems: 10,
        completedItems: 5,
      }),
    ).toBe(50);
    expect(
      computeUploadPercent({
        status: "completed",
        totalBytes: 1000,
        completedBytes: 900,
        totalItems: 10,
        completedItems: 10,
      }),
    ).toBe(100);
  });

  it("derives eta from bytesPerSec when explicit etaSeconds is omitted", () => {
    const nowMs = Date.parse("2026-12-15T06:00:00Z");
    const dto = toCustomerUploadProgress(
      {
        sourceLinkId: 1,
        runId: "cli-1-1",
        status: "running",
        totalItems: 10,
        completedItems: 5,
        uploadedItems: 5,
        skippedItems: 0,
        failedItems: 0,
        totalBytes: 10_000_000,
        completedBytes: 5_000_000,
        uploadedBytes: 5_000_000,
        bytesPerSec: 100_000,
        etaSeconds: null,
        startedAt: "2026-12-15T05:59:00Z",
        updatedAt: "2026-12-15T05:59:50Z",
      },
      nowMs,
    );
    // 5,000,000 / 100,000 = 50s minus 10s elapsed since updatedAt = 40s
    expect(dto?.etaSeconds).toBe(40);
    expect(dto?.stale).toBe(false);

    // SQLite `stamp()` format ("YYYY-MM-DD HH:MM:SS" UTC without trailing Z)
    // must parse as UTC regardless of host timezone, and completedItems clamps to totalItems.
    const stampedDto = toCustomerUploadProgress(
      {
        sourceLinkId: 1,
        runId: "cli-1-2",
        status: "running",
        totalItems: 10,
        completedItems: 12,
        uploadedItems: 12,
        skippedItems: 0,
        failedItems: 0,
        totalBytes: 0,
        completedBytes: 0,
        uploadedBytes: 0,
        bytesPerSec: null,
        etaSeconds: 30,
        startedAt: "2026-12-15T05:59:00Z",
        updatedAt: "2026-12-15 05:59:50",
      },
      nowMs,
    );
    expect(stampedDto?.stale).toBe(false);
    expect(stampedDto?.etaSeconds).toBe(20);
    expect(stampedDto?.completedItems).toBe(10);
  });
});

describe("lumen-cli wrapper helpers (scripts/lumen-progress-lib.mjs)", () => {
  it("parses wrapper flags cleanly and forwards remaining arguments to lumen-cli", () => {
    const { opts, lumenArgs } = parseWrapperArgs([
      "--source-id",
      "42",
      "--gpot-url=https://gpot.web.id",
      "--interval",
      "15",
      "/Users/me/Shoot",
      "--album",
      "Wedding 2026",
      "-r",
      "-t",
      "5",
    ]);
    expect(opts.sourceId).toBe(42);
    expect(opts.gpotUrl).toBe("https://gpot.web.id");
    expect(opts.intervalSec).toBe(15);
    expect(lumenArgs).toEqual(["/Users/me/Shoot", "--album", "Wedding 2026", "-r", "-t", "5"]);

    // pnpm forwards a leading `--` literally when invoked as `pnpm run upload -- ...`
    const withPnpmSeparator = parseWrapperArgs([
      "--",
      "--source-id",
      "12",
      "/Users/me/Shoot",
      "--recursive",
      "--",
      "--help",
    ]);
    expect(withPnpmSeparator.opts.sourceId).toBe(12);
    expect(withPnpmSeparator.opts.help).toBe(false);
    expect(withPnpmSeparator.lumenArgs).toEqual(["/Users/me/Shoot", "--recursive", "--help"]);
  });

  it("resolves Lumen SQLite DB path across macOS, Linux, Windows, and portable mode", () => {
    expect(
      resolveLumenDbPath({
        platform: "darwin",
        homedir: "/Users/alice",
        env: {},
        existsSync: (p: string) => p === "/Users/alice/Library/Application Support/lumen/hash_cache.db",
      }),
    ).toBe("/Users/alice/Library/Application Support/lumen/hash_cache.db");

    expect(
      resolveLumenDbPath({
        platform: "linux",
        homedir: "/home/alice",
        env: { XDG_CONFIG_HOME: "/home/alice/.xdg" },
        existsSync: (p: string) => p === "/home/alice/.xdg/lumen/hashes.db",
      }),
    ).toBe("/home/alice/.xdg/lumen/hashes.db");

    expect(
      resolveLumenDbPath({
        lumenBin: "/opt/lumen/lumen-cli",
        platform: "linux",
        homedir: "/home/alice",
        env: {},
        existsSync: (p: string) => p === "/opt/lumen/lumen.config",
      }),
    ).toBe("/opt/lumen/hash_cache.db");
  });

  it("excludes skipped deduped bytes from speed & ETA calculation", () => {
    const estimator = createThroughputEstimator({ windowMs: 120_000, minElapsedMs: 2_000 });
    const startMs = 1_765_750_000_000;

    // Only skipped items so far → no speed or ETA yet
    const skippedOnly = buildProgressPayload({
      sourceLinkId: 42,
      run: {
        id: "cli-1-100",
        status: "RUNNING",
        total_count: 100,
        total_bytes: 1_000_000_000,
        started_at: startMs,
      },
      items: {
        uploaded_items: 0,
        skipped_items: 50,
        failed_items: 0,
        completed_bytes: 500_000_000,
        uploaded_bytes: 0,
      },
      status: "running",
      nowMs: startMs + 5_000,
      estimator,
    });
    expect(skippedOnly.completedBytes).toBe(500_000_000);
    expect(skippedOnly.bytesPerSec).toBeNull();
    expect(skippedOnly.etaSeconds).toBeNull();

    // Now 100 MB genuinely uploaded over 10s → ~10 MB/s, 400 MB remaining → ~40s ETA
    const withUploads = buildProgressPayload({
      sourceLinkId: 42,
      run: {
        id: "cli-1-100",
        status: "RUNNING",
        total_count: 100,
        total_bytes: 1_000_000_000,
        started_at: startMs,
      },
      items: {
        uploaded_items: 10,
        skipped_items: 50,
        failed_items: 0,
        completed_bytes: 600_000_000,
        uploaded_bytes: 100_000_000,
      },
      status: "running",
      nowMs: startMs + 10_000,
      estimator,
    });
    expect(withUploads.bytesPerSec).toBeGreaterThanOrEqual(9_000_000);
    expect(withUploads.bytesPerSec).toBeLessThanOrEqual(20_000_000);
    expect(withUploads.etaSeconds).toBeGreaterThan(15);
    expect(withUploads.etaSeconds).toBeLessThan(60);
  });

  it("maps Lumen statuses and parses .dev.vars files", () => {
    expect(mapLumenRunStatus("RUNNING", { exited: false })).toBe("running");
    expect(mapLumenRunStatus("RUNNING", { exited: true, exitCode: 0 })).toBe("completed");
    expect(mapLumenRunStatus("RUNNING", { exited: true, cancelled: true })).toBe("cancelled");
    expect(mapLumenRunStatus("COMPLETED", { exited: true, exitCode: 0 })).toBe("completed");
    expect(mapLumenRunStatus("PARTIAL", { exited: true, exitCode: 1 })).toBe("partial");

    expect(
      parseDotEnvFile(`
        # comment
        APP_ORIGIN=http://localhost:5173
        UPLOAD_PROGRESS_TOKEN="secret=123"
      `),
    ).toEqual({
      APP_ORIGIN: "http://localhost:5173",
      UPLOAD_PROGRESS_TOKEN: "secret=123",
    });
  });

  it("parses lumen-cli 2.1.1 ANSI progress bar output as a fallback when SQLite backup_runs is absent", () => {
    const startMs = 1_700_000_000_000;
    const tracker = createCliProgressTracker({ runId: "cli-test-1", startedAtMs: startMs });

    expect(tracker.toSnapshot({ sourceLinkId: 12, nowMs: startMs + 1_000 })).toBeNull();

    tracker.push(
      "Starting upload for account: user@example.com\n" +
        "Scanning files...\n" +
        "Found 1190 candidate files.\n" +
        "Queued 1190 items for upload.\n",
    );

    const queued = tracker.toSnapshot({ sourceLinkId: 12, nowMs: startMs + 2_000 });
    expect(queued).toMatchObject({
      sourceLinkId: 12,
      runId: "cli-test-1",
      status: "running",
      totalItems: 1190,
      completedItems: 0,
      etaSeconds: null,
    });

    // Filenames on Thread lines must not false-match the progress bar parser
    tracker.push("  Thread 0: [====================] uploading: photo 1/2 items.jpg\n");
    expect(tracker.toSnapshot({ sourceLinkId: 12, nowMs: startMs + 5_000 })?.completedItems).toBe(0);

    // First sample after fast resume-skip burst: ETA waits for rolling delta
    tracker.push(
      "\u001b[32m⠖ [00:00:20]\u001b[0m [##########################>-------------] 782/1190 items (66%) Uploading...\r",
    );
    const firstBar = tracker.toSnapshot({ sourceLinkId: 12, nowMs: startMs + 20_000 });
    expect(firstBar).toMatchObject({
      sourceLinkId: 12,
      runId: "cli-test-1",
      status: "running",
      totalItems: 1190,
      completedItems: 782,
      totalBytes: 0,
      completedBytes: 0,
      etaSeconds: null,
    });

    // Second sample 10s later: 10 real uploads in 10s (1 item/s), 398 remaining -> ~398s ETA
    tracker.push(
      "\u001b[32m⠖ [00:00:30]\u001b[0m [##########################>-------------] 792/1190 items (67%) Uploading...\r",
    );
    const secondBar = tracker.toSnapshot({ sourceLinkId: 12, nowMs: startMs + 30_000 });
    expect(secondBar?.completedItems).toBe(792);
    expect(secondBar?.etaSeconds).toBe(398);

    // Summary block with partial failures
    tracker.push(
      "=========================================\n" +
        "Upload Summary\n" +
        "Total Items: 1190\n" +
        "Uploaded:    414\n" +
        "Skipped:     768\n" +
        "Failed:      8\n" +
        "=========================================\n",
    );

    const partial = tracker.toSnapshot({
      sourceLinkId: 12,
      exited: true,
      exitCode: 1,
      nowMs: startMs + 830_000,
    });
    expect(partial).toMatchObject({
      status: "partial",
      totalItems: 1190,
      completedItems: 1182,
      uploadedItems: 414,
      skippedItems: 768,
      failedItems: 8,
      etaSeconds: null,
    });
  });
});
