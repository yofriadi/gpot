import { eq, sql } from "drizzle-orm";
import { db } from "./db";
import {
  links,
  uploadProgress,
  UPLOAD_PROGRESS_STATUSES,
  type UploadProgressRow,
  type UploadProgressStatus,
} from "./db/schema";
import { timingSafeEqualBytes } from "./billing/sumopod";
import { parseStampMs, stamp } from "./billing/time";
import { ConflictError, NotFoundError, ValidationError } from "./middleware/error";
import type { Env } from "./types";

/**
 * Heartbeat freshness window. A running upload that stops reporting for longer
 * than this is marked `stale` and its ETA is hidden so customers never see a
 * frozen estimate.
 */
export const UPLOAD_PROGRESS_STALE_MS = 5 * 60_000;

export interface UploadProgressInput {
  sourceLinkId: number;
  runId: string;
  status: UploadProgressStatus;
  totalItems: number;
  completedItems: number;
  uploadedItems: number;
  skippedItems: number;
  failedItems: number;
  totalBytes: number;
  completedBytes: number;
  uploadedBytes: number;
  bytesPerSec: number | null;
  etaSeconds: number | null;
  startedAt: string | null;
}

export interface CustomerUploadProgress {
  status: "running" | "completed";
  percent: number;
  totalItems: number;
  completedItems: number;
  failedItems: number;
  totalBytes: number;
  completedBytes: number;
  bytesPerSec: number | null;
  etaSeconds: number | null;
  startedAt: string;
  updatedAt: string;
  stale: boolean;
}

export type UploadTokenAuthResult =
  | { ok: true }
  | { ok: false; status: 503; reason: "unconfigured" }
  | { ok: false; status: 401; reason: "invalid_token" };

/**
 * Verifies the shared secret token on `POST /api/webhooks/upload-progress`
 * using constant-time byte comparison. Accepts either
 * `Authorization: Bearer <token>` or `X-Upload-Token: <token>`.
 */
export function verifyUploadProgressToken(
  env: Pick<Env, "UPLOAD_PROGRESS_TOKEN">,
  headers: Headers,
): UploadTokenAuthResult {
  const configured = env.UPLOAD_PROGRESS_TOKEN?.trim();
  if (!configured) {
    return { ok: false, status: 503, reason: "unconfigured" };
  }

  let candidate: string | null = null;
  const authHeader = headers.get("authorization")?.trim();
  if (authHeader && /^bearer\s+/i.test(authHeader)) {
    candidate = authHeader.replace(/^bearer\s+/i, "").trim();
  }
  if (!candidate) {
    candidate = headers.get("x-upload-token")?.trim() || null;
  }
  if (!candidate) {
    return { ok: false, status: 401, reason: "invalid_token" };
  }

  const encoder = new TextEncoder();
  const ok = timingSafeEqualBytes(encoder.encode(configured), encoder.encode(candidate));
  return ok ? { ok: true } : { ok: false, status: 401, reason: "invalid_token" };
}

function parsePositiveInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError(`${field} must be a positive integer`);
  }
  return value;
}

function parseNonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(`${field} must be a non-negative integer`);
  }
  return value;
}

function parseOptionalNonNegativeInt(
  value: unknown,
  field: string,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  return parseNonNegativeInt(value, field);
}

function parseNullableNonNegativeInt(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  return parseNonNegativeInt(value, field);
}

export function parseUploadProgressPayload(raw: unknown): UploadProgressInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("Request body must be a JSON object");
  }
  const body = raw as Record<string, unknown>;

  const sourceLinkId = parsePositiveInt(body.sourceLinkId, "sourceLinkId");
  const rawRunId = typeof body.runId === "string" ? body.runId.trim() : "";
  if (rawRunId.length === 0 || rawRunId.length > 128) {
    throw new ValidationError("runId must be a non-empty string (1..128 chars)");
  }

  const rawStatus = typeof body.status === "string" ? body.status : "";
  if (!UPLOAD_PROGRESS_STATUSES.includes(rawStatus as UploadProgressStatus)) {
    throw new ValidationError(
      `status must be one of ${UPLOAD_PROGRESS_STATUSES.join(", ")}`,
    );
  }
  const status = rawStatus as UploadProgressStatus;

  const totalItems = parseNonNegativeInt(body.totalItems, "totalItems");
  const completedItems = parseNonNegativeInt(body.completedItems, "completedItems");
  const uploadedItems = parseOptionalNonNegativeInt(
    body.uploadedItems,
    "uploadedItems",
    completedItems,
  );
  const skippedItems = parseOptionalNonNegativeInt(body.skippedItems, "skippedItems", 0);
  const failedItems = parseOptionalNonNegativeInt(body.failedItems, "failedItems", 0);

  const totalBytes = parseNonNegativeInt(body.totalBytes, "totalBytes");
  const completedBytes = parseNonNegativeInt(body.completedBytes, "completedBytes");
  const uploadedBytes = parseOptionalNonNegativeInt(
    body.uploadedBytes,
    "uploadedBytes",
    completedBytes,
  );

  const bytesPerSec = parseNullableNonNegativeInt(body.bytesPerSec, "bytesPerSec");
  const etaSeconds = parseNullableNonNegativeInt(body.etaSeconds, "etaSeconds");

  let startedAt: string | null = null;
  if (body.startedAt !== undefined && body.startedAt !== null && body.startedAt !== "") {
    if (typeof body.startedAt !== "string" || !Number.isFinite(Date.parse(body.startedAt))) {
      throw new ValidationError("startedAt must be a valid ISO-8601 timestamp");
    }
    startedAt = body.startedAt;
  }

  return {
    sourceLinkId,
    runId: rawRunId,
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
    startedAt,
  };
}

/**
 * Byte-weighted completion percentage (0..100), falling back to item ratio when
 * `totalBytes === 0`. Capped at 99 while `status === "running"` so an active
 * transfer never prematurely displays 100%.
 */
export function computeUploadPercent(input: {
  status: UploadProgressStatus;
  totalBytes: number;
  completedBytes: number;
  totalItems: number;
  completedItems: number;
}): number {
  if (input.status === "completed") return 100;
  let ratio = 0;
  if (input.totalBytes > 0) {
    ratio = Math.min(1, Math.max(0, input.completedBytes / input.totalBytes));
  } else if (input.totalItems > 0) {
    ratio = Math.min(1, Math.max(0, input.completedItems / input.totalItems));
  }
  const rounded = Math.round(ratio * 100);
  if (input.status === "running") {
    return Math.min(99, Math.max(0, rounded));
  }
  return Math.min(100, Math.max(0, rounded));
}

/**
 * Derives the customer-facing upload progress DTO from a stored D1 row.
 * Returns `null` for non-customer-facing statuses (`failed`, `cancelled`,
 * `partial`) so the UI falls back calmly to "Backing up…".
 */
export function toCustomerUploadProgress(
  row: UploadProgressRow,
  nowMs: number = Date.now(),
): CustomerUploadProgress | null {
  if (row.status !== "running" && row.status !== "completed") {
    return null;
  }

  const updatedMs = parseStampMs(row.updatedAt);
  const stale =
    row.status === "running" &&
    (!Number.isFinite(updatedMs) || nowMs - updatedMs > UPLOAD_PROGRESS_STALE_MS);

  const percent = computeUploadPercent(row);

  let etaSeconds: number | null = null;
  if (row.status === "running" && !stale) {
    const elapsedSec = Number.isFinite(updatedMs)
      ? Math.max(0, Math.floor((nowMs - updatedMs) / 1000))
      : 0;
    const baseEta =
      row.etaSeconds !== null
        ? row.etaSeconds
        : row.bytesPerSec !== null &&
            row.bytesPerSec > 0 &&
            row.totalBytes > row.completedBytes
          ? Math.round((row.totalBytes - row.completedBytes) / row.bytesPerSec)
          : null;
    if (baseEta !== null) {
      etaSeconds = Math.max(1, baseEta - elapsedSec);
    }
  }

  return {
    status: row.status,
    percent,
    totalItems: row.totalItems,
    completedItems:
      row.totalItems > 0 ? Math.min(row.completedItems, row.totalItems) : row.completedItems,
    failedItems: row.failedItems,
    totalBytes: row.totalBytes,
    completedBytes:
      row.totalBytes > 0 ? Math.min(row.completedBytes, row.totalBytes) : row.completedBytes,
    bytesPerSec: stale ? null : row.bytesPerSec,
    etaSeconds,
    startedAt: row.startedAt,
    updatedAt: row.updatedAt,
    stale,
  };
}

/** Upserts the latest upload progress snapshot for an active source link. */
export async function recordUploadProgress(
  env: Env,
  input: UploadProgressInput,
  nowMs: number = Date.now(),
): Promise<{
  ok: true;
  sourceLinkId: number;
  status: UploadProgressStatus;
  percent: number;
  etaSeconds: number | null;
  updatedAt: string;
}> {
  const d = db(env);
  const source = await d
    .select({ id: links.id, type: links.type, status: links.status })
    .from(links)
    .where(eq(links.id, input.sourceLinkId))
    .get();
  if (!source || source.type !== "source") {
    throw new NotFoundError("Source link not found");
  }
  if (source.status === "cancelled") {
    throw new ConflictError("Cannot record upload progress for a cancelled source");
  }

  const nowIso = stamp(nowMs);
  const startedAt = input.startedAt ?? nowIso;

  await d
    .insert(uploadProgress)
    .values({
      sourceLinkId: input.sourceLinkId,
      runId: input.runId,
      status: input.status,
      totalItems: input.totalItems,
      completedItems: input.completedItems,
      uploadedItems: input.uploadedItems,
      skippedItems: input.skippedItems,
      failedItems: input.failedItems,
      totalBytes: input.totalBytes,
      completedBytes: input.completedBytes,
      uploadedBytes: input.uploadedBytes,
      bytesPerSec: input.bytesPerSec,
      etaSeconds: input.etaSeconds,
      startedAt,
      updatedAt: nowIso,
    })
    .onConflictDoUpdate({
      target: uploadProgress.sourceLinkId,
      set: {
        runId: sql`excluded.run_id`,
        status: sql`excluded.status`,
        totalItems: sql`excluded.total_items`,
        completedItems: sql`excluded.completed_items`,
        uploadedItems: sql`excluded.uploaded_items`,
        skippedItems: sql`excluded.skipped_items`,
        failedItems: sql`excluded.failed_items`,
        totalBytes: sql`excluded.total_bytes`,
        completedBytes: sql`excluded.completed_bytes`,
        uploadedBytes: sql`excluded.uploaded_bytes`,
        bytesPerSec: sql`excluded.bytes_per_sec`,
        etaSeconds: sql`excluded.eta_seconds`,
        startedAt: sql`excluded.started_at`,
        updatedAt: sql`excluded.updated_at`,
      },
    });

  const percent = computeUploadPercent(input);
  return {
    ok: true,
    sourceLinkId: input.sourceLinkId,
    status: input.status,
    percent,
    etaSeconds: input.status === "running" ? input.etaSeconds : null,
    updatedAt: nowIso,
  };
}
