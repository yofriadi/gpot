#!/usr/bin/env node
/**
 * Runs stock `lumen-cli upload ...` and streams live upload progress
 * (percentage + ETA) from Lumen's local WAL SQLite history DB to gpot's
 * `POST /api/webhooks/upload-progress` endpoint.
 *
 * Usage:
 *   pnpm run upload -- --source-id 42 /path/to/album --album "Client Album" --recursive
 *
 * Configuration (CLI flag > env var > local .dev.vars):
 *   --source-id <id>       Required gpot source link ID
 *   --gpot-url <url>       Target gpot origin (env: GPOT_URL or APP_ORIGIN)
 *   --gpot-token <token>   Shared secret (env: GPOT_UPLOAD_TOKEN or UPLOAD_PROGRESS_TOKEN)
 *   --lumen-bin <path>     Path to lumen-cli binary (env: LUMEN_BIN, default: lumen-cli)
 *   --lumen-config <path>  Optional Lumen config path (also passed as --config to lumen-cli)
 *   --lumen-db <path>      Optional override for Lumen's hash_cache.db / hashes.db
 *   --interval <sec>       Poll/push interval in seconds (default: 10, min: 2)
 *   --dry-report           Print payloads to stderr instead of POSTing to gpot
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { clearInterval, clearTimeout, setInterval, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";
import {
  buildProgressPayload,
  createCliProgressTracker,
  createThroughputEstimator,
  mapLumenRunStatus,
  parseDotEnvFile,
  parseWrapperArgs,
  resolveLumenDbPath,
} from "./lumen-progress-lib.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const HEARTBEAT_MAX_IDLE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

function printUsage() {
  console.log(`Usage:
  pnpm run upload -- --source-id <id> [wrapper options] <lumen-cli upload args...>

Wrapper options:
  --source-id <id>       gpot source link ID (required)
  --gpot-url <url>       gpot base URL (default: GPOT_URL or APP_ORIGIN)
  --gpot-token <token>   Webhook bearer token (default: GPOT_UPLOAD_TOKEN or UPLOAD_PROGRESS_TOKEN)
  --lumen-bin <path>     lumen-cli binary (default: LUMEN_BIN or "lumen-cli")
  --lumen-config <path>  Lumen config file (forwarded as --config to lumen-cli)
  --lumen-db <path>      Override Lumen SQLite history DB path
  --interval <seconds>   Report interval in seconds (default: 10, min: 2)
  --dry-report           Log JSON payloads to stderr instead of sending HTTP requests
  -h, --help             Show this help message

All other arguments are forwarded directly to \`lumen-cli upload\`.
Example:
  GPOT_URL=https://gpot.web.id GPOT_UPLOAD_TOKEN=... \\
    pnpm run upload -- --source-id 42 ~/Shoots/Wedding --album "Wedding 2026" --recursive --threads 5
`);
}

function loadLocalDevVars() {
  const devVarsPath = path.join(REPO_ROOT, ".dev.vars");
  try {
    if (!fs.existsSync(devVarsPath)) return {};
    return parseDotEnvFile(fs.readFileSync(devVarsPath, "utf8"));
  } catch {
    return {};
  }
}

async function loadDatabaseSync() {
  try {
    const mod = await import("node:sqlite");
    return mod.DatabaseSync;
  } catch {
    throw new Error(
      "Built-in `node:sqlite` is unavailable. Please run with Node.js 22.5 or newer.",
    );
  }
}

function queryRunSnapshot(DatabaseSync, dbPath, childPid, spawnedAtMs) {
  if (!fs.existsSync(dbPath)) return null;
  let conn;
  try {
    conn = new DatabaseSync(dbPath, { readOnly: true, timeout: 2000 });
    const run =
      conn
        .prepare(
          `SELECT id, status, total_count, uploaded_count, skipped_count, failed_count,
                  total_bytes, started_at, finished_at
           FROM backup_runs
           WHERE id LIKE ? AND started_at >= ?
           ORDER BY started_at DESC
           LIMIT 1`,
        )
        .get(`cli-%-${childPid}`, spawnedAtMs - 5_000) ??
      conn
        .prepare(
          `SELECT id, status, total_count, uploaded_count, skipped_count, failed_count,
                  total_bytes, started_at, finished_at
           FROM backup_runs
           WHERE id LIKE 'cli-%' AND started_at >= ?
           ORDER BY started_at DESC
           LIMIT 1`,
        )
        .get(spawnedAtMs - 5_000);
    if (!run) return null;

    const items = conn
      .prepare(
        `SELECT
           COUNT(*) AS processed_items,
           COALESCE(SUM(CASE WHEN status = 'UPLOADED' THEN 1 ELSE 0 END), 0) AS uploaded_items,
           COALESCE(SUM(CASE WHEN status = 'SKIPPED' THEN 1 ELSE 0 END), 0) AS skipped_items,
           COALESCE(SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END), 0) AS failed_items,
           COALESCE(SUM(CASE WHEN status IN ('UPLOADED', 'SKIPPED') THEN size_bytes ELSE 0 END), 0) AS completed_bytes,
           COALESCE(SUM(CASE WHEN status = 'UPLOADED' THEN size_bytes ELSE 0 END), 0) AS uploaded_bytes
         FROM backup_items
         WHERE run_id = ?`,
      )
      .get(run.id);

    return { run, items };
  } catch (err) {
    // Transient lock or table not initialized yet on a brand-new Lumen install.
    const msg = err instanceof Error ? err.message : String(err);
    if (!/no such table|database is locked|SQLITE_BUSY/i.test(msg)) {
      console.error(`[gpot-upload] Warning reading Lumen DB (${dbPath}): ${msg}`);
    }
    return null;
  } finally {
    try {
      conn?.close();
    } catch {
      /* ignore close errors */
    }
  }
}

async function postProgress(endpointUrl, token, payload, dryReport) {
  if (dryReport) {
    console.error(`[gpot-upload] dry-report ${JSON.stringify(payload)}`);
    return true;
  }
  try {
    const res = await fetch(endpointUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.error(
        `[gpot-upload] Progress update rejected (${res.status}): ${text.slice(0, 200)}`,
      );
      return false;
    }
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[gpot-upload] Failed to send progress update: ${msg}`);
    return false;
  }
}

async function main() {
  const { opts, lumenArgs } = parseWrapperArgs(process.argv.slice(2));

  if (opts.help) {
    printUsage();
    process.exit(0);
  }
  if (!opts.sourceId) {
    console.error("[gpot-upload] Error: --source-id <id> is required.\n");
    printUsage();
    process.exit(2);
  }
  if (lumenArgs.length === 0) {
    console.error("[gpot-upload] Error: provide at least one file or directory for lumen-cli.\n");
    printUsage();
    process.exit(2);
  }

  const devVars = loadLocalDevVars();
  const gpotUrlRaw = (
    opts.gpotUrl ||
    process.env.GPOT_URL ||
    process.env.APP_ORIGIN ||
    devVars.GPOT_URL ||
    devVars.APP_ORIGIN ||
    ""
  ).trim();
  const gpotToken = (
    opts.gpotToken ||
    process.env.GPOT_UPLOAD_TOKEN ||
    process.env.UPLOAD_PROGRESS_TOKEN ||
    devVars.GPOT_UPLOAD_TOKEN ||
    devVars.UPLOAD_PROGRESS_TOKEN ||
    ""
  ).trim();

  if (!opts.dryReport) {
    if (!gpotUrlRaw) {
      console.error(
        "[gpot-upload] Error: --gpot-url (or GPOT_URL / APP_ORIGIN) is required.",
      );
      process.exit(2);
    }
    if (!gpotToken) {
      console.error(
        "[gpot-upload] Error: --gpot-token (or GPOT_UPLOAD_TOKEN / UPLOAD_PROGRESS_TOKEN) is required.",
      );
      process.exit(2);
    }
  }

  let endpointUrl = "";
  if (!opts.dryReport) {
    let parsedUrl;
    try {
      parsedUrl = new URL(gpotUrlRaw);
    } catch {
      console.error(`[gpot-upload] Error: invalid --gpot-url "${gpotUrlRaw}".`);
      process.exit(2);
    }
    endpointUrl = new URL("/api/webhooks/upload-progress", parsedUrl).toString();
  }

  const DatabaseSync = await loadDatabaseSync();
  const lumenBin = opts.lumenBin || process.env.LUMEN_BIN || "lumen-cli";
  const dbPath = resolveLumenDbPath({
    explicitDb: opts.lumenDb,
    lumenConfig: opts.lumenConfig,
    lumenBin,
    homedir: os.homedir(),
    existsSync: fs.existsSync,
  });

  const childArgs = [];
  if (opts.lumenConfig) {
    childArgs.push("--config", opts.lumenConfig);
  }
  childArgs.push("upload", ...lumenArgs);

  const spawnedAtMs = Date.now();
  const useMacScriptPty =
    process.platform === "darwin" && fs.existsSync("/usr/bin/script");
  const child = useMacScriptPty
    ? spawn("/usr/bin/script", ["-q", "/dev/null", lumenBin, ...childArgs], {
        stdio: ["inherit", "pipe", "pipe"],
      })
    : spawn(lumenBin, childArgs, { stdio: ["inherit", "pipe", "pipe"] });

  const cliTracker = createCliProgressTracker({
    runId: `cli-${spawnedAtMs}-${child.pid ?? 0}`,
    startedAtMs: spawnedAtMs,
  });

  child.stdout?.on("data", (chunk) => {
    process.stdout.write(chunk);
    cliTracker.push(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    process.stderr.write(chunk);
    cliTracker.push(chunk);
  });

  let cancelled = false;
  const forwardSignal = (signal) => {
    cancelled = true;
    if (!child.killed && child.pid) {
      try {
        child.kill(signal);
      } catch {
        /* process already exited */
      }
    }
  };
  process.on("SIGINT", () => forwardSignal("SIGINT"));
  process.on("SIGTERM", () => forwardSignal("SIGTERM"));

  const estimator = createThroughputEstimator();
  let lastFingerprint = "";
  let lastSentAtMs = 0;
  let activeReportPromise = null;

  async function reportOnce({ exited = false, exitCode = null } = {}) {
    if (!child.pid) return;
    if (activeReportPromise) {
      if (!exited) return;
      await activeReportPromise;
    }

    const runReport = (async () => {
      const nowMs = Date.now();
      const snap = queryRunSnapshot(DatabaseSync, dbPath, child.pid, spawnedAtMs);
      let payload;
      if (snap) {
        const status = mapLumenRunStatus(snap.run.status, { exited, exitCode, cancelled });
        payload = buildProgressPayload({
          sourceLinkId: opts.sourceId,
          run: snap.run,
          items: snap.items,
          status,
          nowMs,
          estimator,
        });
      } else {
        payload = cliTracker.toSnapshot({
          sourceLinkId: opts.sourceId,
          exited,
          exitCode,
          cancelled,
          nowMs,
        });
      }
      if (!payload) return;

      const fingerprint = JSON.stringify([
        payload.runId,
        payload.status,
        payload.completedItems,
        payload.failedItems,
        payload.completedBytes,
        payload.etaSeconds,
      ]);
      const heartbeatDue = nowMs - lastSentAtMs >= HEARTBEAT_MAX_IDLE_MS;

      if (!exited && fingerprint === lastFingerprint && !heartbeatDue) {
        return;
      }

      const ok = await postProgress(endpointUrl, gpotToken, payload, opts.dryReport);
      if (ok) {
        lastFingerprint = fingerprint;
        lastSentAtMs = nowMs;
      }
    })();

    activeReportPromise = runReport;
    try {
      await runReport;
    } finally {
      if (activeReportPromise === runReport) {
        activeReportPromise = null;
      }
    }
  }

  const initialTimer = setTimeout(() => {
    void reportOnce();
  }, 1_500);
  const pollTimer = setInterval(() => {
    void reportOnce();
  }, opts.intervalSec * 1_000);

  const exitResult = await new Promise((resolve) => {
    child.on("error", (err) => resolve({ code: 1, error: err }));
    child.on("exit", (code, signal) => resolve({ code: code ?? (signal ? 130 : 1), signal }));
  });

  clearTimeout(initialTimer);
  clearInterval(pollTimer);

  if (exitResult.error) {
    console.error(
      `[gpot-upload] Failed to start "${lumenBin}": ${exitResult.error.message}`,
    );
    process.exit(1);
  }

  // Wait briefly if a poll push was in-flight, then emit the final state.
  await reportOnce({ exited: true, exitCode: exitResult.code });
  process.exit(exitResult.code);
}

main().catch((err) => {
  console.error(`[gpot-upload] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
