/**
 * Pure helpers for the local `lumen-cli` → `gpot` upload progress wrapper.
 * Kept free of side effects so they can be unit-tested directly under Vitest.
 */

import path from "node:path";

/**
 * Parses a `.dev.vars` / `.env` file into key/value pairs without mutating
 * `process.env`. Ignores blank lines and `#` comments.
 */
export function parseDotEnvFile(text) {
  const vars = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (key) vars[key] = val;
  }
  return vars;
}

function pickHashCacheInDir(baseDir, existsSync) {
  const standard = path.join(baseDir, "hash_cache.db");
  if (existsSync(standard)) return standard;
  const alternate = path.join(baseDir, "hashes.db");
  if (existsSync(alternate)) return alternate;
  return null;
}

/**
 * Resolves Lumen's SQLite history/hash-cache DB path, mirroring
 * `lumen-core`'s `determine_config_path` + `determine_hash_cache_path`.
 */
export function resolveLumenDbPath({
  explicitDb,
  lumenConfig,
  lumenBin,
  platform = process.platform,
  env = process.env,
  homedir,
  existsSync,
}) {
  if (explicitDb) return path.resolve(explicitDb);

  if (lumenConfig) {
    const dir = path.dirname(path.resolve(lumenConfig));
    return pickHashCacheInDir(dir, existsSync) ?? path.join(dir, "hash_cache.db");
  }

  // Portable mode: `lumen.config` next to an explicitly pathed binary.
  if (lumenBin && (lumenBin.includes("/") || lumenBin.includes("\\"))) {
    const binDir = path.dirname(path.resolve(lumenBin));
    if (existsSync(path.join(binDir, "lumen.config"))) {
      return pickHashCacheInDir(binDir, existsSync) ?? path.join(binDir, "hash_cache.db");
    }
  }

  let userConfigDir;
  if (platform === "darwin") {
    userConfigDir = path.join(homedir, "Library", "Application Support");
  } else if (platform === "win32") {
    userConfigDir = env.APPDATA || path.join(homedir, "AppData", "Roaming");
  } else {
    userConfigDir = env.XDG_CONFIG_HOME || path.join(homedir, ".config");
  }

  const lumenDir = path.join(userConfigDir, "lumen");
  const fromLumen = pickHashCacheInDir(lumenDir, existsSync);
  if (fromLumen) return fromLumen;

  const legacyDir = path.join(userConfigDir, "gotohp");
  const fromLegacy = pickHashCacheInDir(legacyDir, existsSync);
  if (fromLegacy) return fromLegacy;

  return path.join(lumenDir, "hash_cache.db");
}

/**
 * Splits wrapper flags from arguments forwarded to `lumen-cli upload`.
 * Supports both `--flag value` and `--flag=value`.
 */
export function parseWrapperArgs(argv) {
  const opts = {
    sourceId: null,
    gpotUrl: null,
    gpotToken: null,
    lumenBin: null,
    lumenConfig: null,
    lumenDb: null,
    intervalSec: 10,
    dryReport: false,
    help: false,
  };
  const lumenArgs = [];

  const readValue = (args, index, inlineValue, flagName) => {
    if (inlineValue !== undefined) return { value: inlineValue, nextIndex: index };
    if (index + 1 >= args.length) {
      throw new Error(`${flagName} requires a value`);
    }
    return { value: args[index + 1], nextIndex: index + 1 };
  };

  let passthrough = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (passthrough) {
      lumenArgs.push(arg);
      continue;
    }
    if (arg === "--") {
      // pnpm forwards a leading `--` literally (`pnpm run upload -- --source-id ...`);
      // ignore it at index 0 so wrapper flags still parse, while keeping a later `--`
      // as the explicit end-of-wrapper-flags marker.
      if (i === 0) continue;
      passthrough = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
      continue;
    }
    if (arg === "--dry-report") {
      opts.dryReport = true;
      continue;
    }

    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const inlineValue = eq >= 0 ? arg.slice(eq + 1) : undefined;

    if (flag === "--source-id") {
      const { value, nextIndex } = readValue(argv, i, inlineValue, "--source-id");
      i = nextIndex;
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error("--source-id must be a positive integer");
      }
      opts.sourceId = parsed;
      continue;
    }
    if (flag === "--gpot-url") {
      const { value, nextIndex } = readValue(argv, i, inlineValue, "--gpot-url");
      i = nextIndex;
      opts.gpotUrl = value;
      continue;
    }
    if (flag === "--gpot-token") {
      const { value, nextIndex } = readValue(argv, i, inlineValue, "--gpot-token");
      i = nextIndex;
      opts.gpotToken = value;
      continue;
    }
    if (flag === "--lumen-bin") {
      const { value, nextIndex } = readValue(argv, i, inlineValue, "--lumen-bin");
      i = nextIndex;
      opts.lumenBin = value;
      continue;
    }
    if (flag === "--lumen-config" || flag === "--config") {
      const { value, nextIndex } = readValue(argv, i, inlineValue, flag);
      i = nextIndex;
      opts.lumenConfig = value;
      continue;
    }
    if (flag === "--lumen-db") {
      const { value, nextIndex } = readValue(argv, i, inlineValue, "--lumen-db");
      i = nextIndex;
      opts.lumenDb = value;
      continue;
    }
    if (flag === "--interval") {
      const { value, nextIndex } = readValue(argv, i, inlineValue, "--interval");
      i = nextIndex;
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < 2) {
        throw new Error("--interval must be a number >= 2 seconds");
      }
      opts.intervalSec = Math.round(parsed);
      continue;
    }

    lumenArgs.push(arg);
  }

  return { opts, lumenArgs };
}

/**
 * Maps Lumen's `backup_runs.status` (and process exit state) to gpot's
 * upload progress status enum.
 */
export function mapLumenRunStatus(lumenStatus, { exited = false, exitCode = null, cancelled = false } = {}) {
  const normalized = typeof lumenStatus === "string" ? lumenStatus.trim().toUpperCase() : "";
  switch (normalized) {
    case "COMPLETED":
      return "completed";
    case "PARTIAL":
      return "partial";
    case "FAILED":
      return "failed";
    case "CANCELLED":
    case "DRY_RUN":
      return "cancelled";
    case "RUNNING":
    default:
      if (!exited) return "running";
      if (cancelled) return "cancelled";
      return exitCode === 0 ? "completed" : "failed";
  }
}

/**
 * Sliding-window + overall blended upload throughput estimator.
 *
 * Counts ONLY genuinely uploaded bytes (never deduplicated `SKIPPED` bytes)
 * so instant local hash-cache skips cannot artificially inflate speed or
 * produce wildly optimistic ETAs.
 */
export function createThroughputEstimator({
  windowMs = 120_000,
  minElapsedMs = 2_000,
} = {}) {
  const samples = [];
  let firstUploadAtMs = null;
  let lastUploadedBytes = 0;

  return {
    record(nowMs, uploadedBytes) {
      const bytes = Math.max(0, Number(uploadedBytes) || 0);
      if (bytes > 0 && firstUploadAtMs === null) {
        firstUploadAtMs = nowMs;
      }
      if (bytes < lastUploadedBytes) {
        // New run started; reset history.
        samples.length = 0;
        firstUploadAtMs = bytes > 0 ? nowMs : null;
      }
      lastUploadedBytes = bytes;
      samples.push({ atMs: nowMs, uploadedBytes: bytes });

      // Keep one anchor point just before the window start so deltas stay smooth.
      const cutoff = nowMs - windowMs;
      while (samples.length > 2 && samples[1].atMs < cutoff) {
        samples.shift();
      }
    },

    estimate({ nowMs, startedAtMs, totalBytes, completedBytes, uploadedBytes, uploadedItems }) {
      const realBytes = Math.max(0, Number(uploadedBytes) || 0);
      const realItems = Math.max(0, Number(uploadedItems) || 0);
      if (realItems === 0 || realBytes === 0) {
        return { bytesPerSec: null, etaSeconds: null };
      }

      const overallStart = startedAtMs > 0 ? startedAtMs : (firstUploadAtMs ?? nowMs);
      const overallElapsedMs = nowMs - overallStart;
      const overallRate =
        overallElapsedMs >= minElapsedMs ? (realBytes * 1000) / overallElapsedMs : null;

      let recentRate = null;
      if (samples.length >= 2) {
        const oldest = samples[0];
        const newest = samples[samples.length - 1];
        const dt = newest.atMs - oldest.atMs;
        const db = newest.uploadedBytes - oldest.uploadedBytes;
        if (dt >= minElapsedMs && db > 0) {
          recentRate = (db * 1000) / dt;
        }
      }

      const blended =
        recentRate !== null && overallRate !== null
          ? recentRate * 0.7 + overallRate * 0.3
          : (recentRate ?? overallRate);

      if (blended === null || !Number.isFinite(blended) || blended <= 0) {
        return { bytesPerSec: null, etaSeconds: null };
      }

      const bytesPerSec = Math.max(1, Math.round(blended));
      const remainingBytes = Math.max(
        0,
        (Number(totalBytes) || 0) - (Number(completedBytes) || 0),
      );
      const etaSeconds = remainingBytes > 0 ? Math.max(1, Math.round(remainingBytes / bytesPerSec)) : 0;
      return { bytesPerSec, etaSeconds };
    },
  };
}

/**
 * Builds the `POST /api/webhooks/upload-progress` request body from Lumen's
 * `backup_runs` row + aggregated `backup_items` counters.
 */
export function buildProgressPayload({
  sourceLinkId,
  run,
  items,
  status,
  nowMs,
  estimator,
}) {
  const totalItems = Math.max(0, Number(run.total_count) || 0);
  const totalBytes = Math.max(0, Number(run.total_bytes) || 0);

  const uploadedItems = Math.max(
    0,
    Number(items?.uploaded_items ?? run.uploaded_count ?? 0) || 0,
  );
  const skippedItems = Math.max(
    0,
    Number(items?.skipped_items ?? run.skipped_count ?? 0) || 0,
  );
  const failedItems = Math.max(
    0,
    Number(items?.failed_items ?? run.failed_count ?? 0) || 0,
  );
  const completedItems = uploadedItems + skippedItems;

  const uploadedBytes = Math.max(0, Number(items?.uploaded_bytes ?? 0) || 0);
  const completedBytesRaw = Math.max(0, Number(items?.completed_bytes ?? 0) || 0);
  const completedBytes =
    status === "completed" && totalBytes > 0
      ? Math.max(completedBytesRaw, totalBytes)
      : completedBytesRaw;

  const startedAtMs = Math.max(0, Number(run.started_at) || nowMs);

  let bytesPerSec = null;
  let etaSeconds = null;
  if (status === "running" && estimator) {
    estimator.record(nowMs, uploadedBytes);
    const est = estimator.estimate({
      nowMs,
      startedAtMs,
      totalBytes,
      completedBytes,
      uploadedBytes,
      uploadedItems,
    });
    bytesPerSec = est.bytesPerSec;
    etaSeconds = est.etaSeconds;
  }

  return {
    sourceLinkId,
    runId: String(run.id),
    status,
    totalItems,
    completedItems,
    uploadedItems,
    skippedItems,
    failedItems,
    totalBytes,
    completedBytes,
    uploadedBytes,
    bytesPerSec,
    etaSeconds,
    startedAt: new Date(startedAtMs).toISOString(),
  };
}

const ESC_CHAR = String.fromCharCode(27);
const BEL_CHAR = String.fromCharCode(7);
const ANSI_CSI_RE = new RegExp(`${ESC_CHAR}\\[[0-9;?]*[A-Za-z]`, "g");
const ANSI_OSC_RE = new RegExp(
  `${ESC_CHAR}\\][^${BEL_CHAR}${ESC_CHAR}]*(?:${BEL_CHAR}|${ESC_CHAR}\\\\)`,
  "g",
);

export function stripAnsi(text) {
  return String(text).replace(ANSI_OSC_RE, "").replace(ANSI_CSI_RE, "");
}

/**
 * Fallback progress tracker that parses `lumen-cli` stdout/stderr lines
 * (for versions like `lumen-cli 2.1.1` whose `hash_cache.db` does not
 * contain `backup_runs` / `backup_items` tables).
 */
export function createCliProgressTracker({ runId, startedAtMs }) {
  let totalItems = 0;
  let completedItems = 0;
  let uploadedSummary = null;
  let skippedSummary = null;
  let failedItems = 0;
  let active = false;
  let pending = "";

  // Rolling window of (timestamp, completedItems) samples. Using only recent
  // samples avoids letting an initial hash-cache resume burst skew the ETA.
  const samples = [];
  const windowMs = 60_000;
  const minElapsedMs = 2_000;

  function parseLine(rawLine) {
    const line = stripAnsi(rawLine).trim();
    if (!line) return;

    const foundMatch = line.match(/Found\s+(\d+)\s+candidate\s+files/i);
    if (foundMatch) {
      totalItems = Math.max(totalItems, Number(foundMatch[1]) || 0);
      active = true;
    }

    const queuedMatch = line.match(/Queued\s+(\d+)\s+items\s+for\s+upload/i);
    if (queuedMatch) {
      totalItems = Number(queuedMatch[1]) || totalItems;
      active = true;
    }

    // Require either `[HH:MM:SS]` prefix or `(NN%)` suffix so filenames on
    // `Thread N:` lines containing `1/2 items` cannot false-match.
    // e.g. "⠖ [00:05:38] [################>-----------------------] 483/1190 items (41%) Uploading..."
    const barMatch = line.match(
      /^(?:.*\[(\d{2}):(\d{2}):(\d{2})\]\s+.*?)?(\d+)\s*\/\s*(\d+)\s+items(?:\s+\((\d+)%\))?/i,
    );
    if (barMatch && (barMatch[1] !== undefined || barMatch[6] !== undefined)) {
      const done = Number(barMatch[4]) || 0;
      const total = Number(barMatch[5]) || 0;
      if (total > 0) {
        completedItems = Math.max(completedItems, Math.min(done, total));
        totalItems = Math.max(totalItems, total);
        active = true;
      }
    }

    const summaryTotalMatch = line.match(/^Total\s+Items:\s*(\d+)\b/i);
    if (summaryTotalMatch) {
      totalItems = Number(summaryTotalMatch[1]) || totalItems;
      active = true;
    }

    const uploadedMatch = line.match(/^Uploaded:\s*(\d+)\b/i);
    if (uploadedMatch) {
      uploadedSummary = Number(uploadedMatch[1]) || 0;
    }

    const skippedMatch = line.match(/^Skipped:\s*(\d+)\b/i);
    if (skippedMatch) {
      skippedSummary = Number(skippedMatch[1]) || 0;
    }

    const failedMatch = line.match(/^Failed:\s*(\d+)\b/i);
    if (failedMatch) {
      failedItems = Number(failedMatch[1]) || 0;
    }
  }

  return {
    push(chunk) {
      pending += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const parts = pending.split(/\r\n|\r|\n/);
      pending = parts.pop() ?? "";
      for (const part of parts) {
        parseLine(part);
      }
      // Also inspect the current un-terminated line so single-line `\r` updates
      // without a trailing newline are picked up immediately on poll ticks.
      if (pending) {
        parseLine(pending);
      }
    },

    toSnapshot({ sourceLinkId, exited = false, exitCode = null, cancelled = false, nowMs }) {
      if (!active && !exited) return null;
      if (totalItems === 0 && completedItems === 0) return null;

      let status = mapLumenRunStatus(null, { exited, exitCode, cancelled });
      const hasSummaryCounts = uploadedSummary !== null || skippedSummary !== null;
      const uploadedItems = hasSummaryCounts ? (uploadedSummary ?? 0) : completedItems;
      const skippedItems = hasSummaryCounts ? (skippedSummary ?? 0) : 0;
      let finalCompleted = hasSummaryCounts ? uploadedItems + skippedItems : completedItems;

      if (status === "completed" && totalItems > 0) {
        finalCompleted = Math.max(finalCompleted, totalItems);
      }
      if (exited && !cancelled && status === "failed" && finalCompleted > 0 && failedItems > 0) {
        status = "partial";
      }

      let etaSeconds = null;
      if (status === "running" && finalCompleted > 0 && totalItems > finalCompleted) {
        samples.push({ atMs: nowMs, count: finalCompleted });
        const cutoff = nowMs - windowMs;
        while (samples.length > 2 && samples[1].atMs < cutoff) {
          samples.shift();
        }
        if (samples.length >= 2) {
          const oldest = samples[0];
          const newest = samples[samples.length - 1];
          const dtMs = newest.atMs - oldest.atMs;
          const dc = newest.count - oldest.count;
          if (dtMs >= minElapsedMs && dc > 0) {
            const itemsPerSec = (dc * 1000) / dtMs;
            etaSeconds = Math.max(1, Math.round((totalItems - finalCompleted) / itemsPerSec));
          }
        }
      }

      return {
        sourceLinkId,
        runId,
        status,
        totalItems,
        completedItems: finalCompleted,
        uploadedItems: hasSummaryCounts ? uploadedItems : finalCompleted,
        skippedItems,
        failedItems,
        totalBytes: 0,
        completedBytes: 0,
        uploadedBytes: 0,
        bytesPerSec: null,
        etaSeconds,
        startedAt: new Date(startedAtMs).toISOString(),
      };
    },
  };
}
