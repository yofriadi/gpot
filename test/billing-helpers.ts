/**
 * Test helpers for billing/inspection tests: a fake Drive client backed by an
 * in-memory fixture tree (with pagination, error injection, and metadata-lag
 * simulation) plus D1 seeding shortcuts.
 */

import { expect } from "vitest";
import { env } from "cloudflare:test";
import { DriveApiError, FOLDER_MIME, type DriveClient, type DriveFileMeta, type DriveListPage } from "../src/billing/drive";
import type { InspectionDeps } from "../src/billing/inspection";

export interface FixtureFile extends DriveFileMeta {
  trashed?: boolean;
  /** Optional raw leading bytes served by `FakeDrive.getFileHeaderRange`. */
  headerBytes?: Uint8Array;
}

export const photo = (
  id: string,
  name: string,
  width: number,
  height: number,
  modifiedTime: string,
  bytes = 1_000_000,
): FixtureFile => ({
  id,
  name,
  mimeType: "image/jpeg",
  size: String(bytes),
  modifiedTime,
  imageMediaMetadata: { width, height },
});

export const video = (
  id: string,
  name: string,
  width: number,
  height: number,
  durationMs: number,
  modifiedTime: string,
  bytes = 10_000_000,
): FixtureFile => ({
  id,
  name,
  mimeType: "video/mp4",
  size: String(bytes),
  modifiedTime,
  videoMediaMetadata: { durationMillis: String(durationMs), width, height },
});

/** Photo/RAW whose imageMediaMetadata Drive omitted. */
export const photoPending = (
  id: string,
  name: string,
  modifiedTime: string,
  opts: { mimeType?: string; bytes?: number; headerBytes?: Uint8Array } = {},
): FixtureFile => ({
  id,
  name,
  mimeType: opts.mimeType ?? "image/jpeg",
  size: String(opts.bytes ?? 2_000_000),
  modifiedTime,
  headerBytes: opts.headerBytes,
});

/** Video whose metadata Drive has not populated yet (documented lag). */
export const videoPending = (id: string, name: string, modifiedTime: string): FixtureFile => ({
  id,
  name,
  mimeType: "video/mp4",
  size: "10000000",
  modifiedTime,
});

export const folder = (id: string, name: string, modifiedTime: string): FixtureFile => ({
  id,
  name,
  mimeType: FOLDER_MIME,
  modifiedTime,
});

export const shortcut = (id: string, name: string, modifiedTime: string): FixtureFile => ({
  id,
  name,
  mimeType: "application/vnd.google-apps.shortcut",
  modifiedTime,
});

export const doc = (id: string, name: string, modifiedTime: string): FixtureFile => ({
  id,
  name,
  mimeType: "application/vnd.google-apps.document",
  modifiedTime,
});

export const unknownMime = (id: string, name: string, modifiedTime: string): FixtureFile => ({
  id,
  name,
  mimeType: "application/x-mystery",
  size: "5",
  modifiedTime,
});

export class FakeDrive implements DriveClient {
  folders = new Map<string, FixtureFile[]>();
  pageSize = 100;
  /** Inject a failure for the NEXT Drive call (consumed once). */
  nextError: DriveApiError | null = null;
  /** Inject an OAuth failure for the NEXT call. */
  listCalls = 0;
  getCalls = 0;

  setRoot(folderId: string, children: FixtureFile[]): void {
    this.folders.set(folderId, children);
  }
  addFolder(folderId: string, children: FixtureFile[]): void {
    this.folders.set(folderId, children);
  }
  /** Every file in the tree by id (for getFileMeta + test mutation). */
  allFiles(): Map<string, FixtureFile> {
    const out = new Map<string, FixtureFile>();
    for (const children of this.folders.values()) {
      for (const f of children) out.set(f.id, f);
    }
    return out;
  }

  private maybeFail(): void {
    if (this.nextError) {
      const err = this.nextError;
      this.nextError = null;
      throw err;
    }
  }

  async listFiles(folderId: string, opts: { pageToken?: string | null; incrementalCursor?: string | null }): Promise<DriveListPage> {
    this.listCalls += 1;
    this.maybeFail();
    const children = this.folders.get(folderId);
    if (!children) {
      // Not shared with the admin account → Drive answers 404.
      throw new DriveApiError("permission", 404, `File not found: ${folderId}`);
    }
    let items = children.filter((f) => !f.trashed);
    if (opts.incrementalCursor) {
      // Incremental: every folder (full tree walk) + only modified files.
      items = items.filter(
        (f) => f.mimeType === FOLDER_MIME || (f.modifiedTime ?? "") > opts.incrementalCursor!,
      );
    }
    const start = opts.pageToken ? Number(opts.pageToken) : 0;
    const page = items.slice(start, start + this.pageSize);
    const nextPageToken =
      start + this.pageSize < items.length ? String(start + this.pageSize) : undefined;
    return { files: page, nextPageToken };
  }

  /** Finds a file by id — including folder roots registered as map keys. */
  private lookup(fileId: string): FixtureFile | undefined {
    if (this.folders.has(fileId)) {
      return folder(fileId, fileId, "2026-01-01T00:00:00.000Z");
    }
    return this.allFiles().get(fileId);
  }

  async getMimeType(fileId: string): Promise<string> {
    this.getCalls += 1;
    this.maybeFail();
    const file = this.lookup(fileId);
    if (!file) throw new DriveApiError("permission", 404, `File not found: ${fileId}`);
    return file.mimeType ?? "";
  }

  async getFileMeta(fileId: string): Promise<DriveFileMeta> {
    this.getCalls += 1;
    this.maybeFail();
    const file = this.lookup(fileId);
    if (!file) throw new DriveApiError("permission", 404, `File not found: ${fileId}`);
    return file;
  }

  async getFileHeaderRange(fileId: string, maxBytes: number, startByte = 0): Promise<Uint8Array | null> {
    this.getCalls += 1;
    this.maybeFail();
    const file = this.lookup(fileId);
    if (!file) throw new DriveApiError("permission", 404, `File not found: ${fileId}`);
    if (!file.headerBytes || startByte >= file.headerBytes.length) return null;
    return file.headerBytes.subarray(startByte, Math.min(file.headerBytes.length, startByte + maxBytes));
  }
}

// ---------------------------------------------------------------------------
// D1 seeding
// ---------------------------------------------------------------------------

let seq = 0;
const uniq = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;

export async function adminActor(): Promise<{ id: number; email: string }> {
  const row = await env.DB.prepare("SELECT id, email FROM users WHERE role='admin' LIMIT 1")
    .first<{ id: number; email: string }>();
  expect(row).toBeTruthy();
  return row!;
}

export async function createCustomer(): Promise<number> {
  const email = `cust-${uniq()}@x.test`;
  const res = await env.DB.prepare(
    "INSERT INTO users (email, name, role) VALUES (?, 'C', 'customer')",
  )
    .bind(email)
    .run();
  return Number(res.meta.last_row_id);
}

/** Creates a source link with a Drive folder URL. */
export async function createSource(
  customerId: number,
  folderId: string,
  status: "backing_up" | "backed_up" | "cancelled" = "backing_up",
): Promise<number> {
  const res = await env.DB.prepare(
    `INSERT INTO links (type, url, title, status, customer_id)
     VALUES ('source', ?, ?, ?, ?)`,
  )
    .bind(`https://drive.google.com/drive/folders/${folderId}`, `Source ${uniq()}`, status, customerId)
    .run();
  return Number(res.meta.last_row_id);
}

export async function makeDeps(drive: FakeDrive, nowMs: number): Promise<InspectionDeps> {
  const admin = await adminActor();
  return {
    d1: env.DB,
    kv: env.SESSIONS,
    drive,
    actorId: admin.id,
    actorEmail: admin.email,
    nowMs,
  };
}

export const DAY = 86_400_000;
/** A stable base time (2026-08-01T00:00:00Z). */
export const T0 = Date.UTC(2026, 7, 1);
export const iso = (ms: number) => new Date(ms).toISOString();

export async function firstRow<T>(sqlText: string, ...binds: unknown[]): Promise<T | null> {
  return (await env.DB.prepare(sqlText).bind(...binds).first()) as T | null;
}

export async function allRows<T>(sqlText: string, ...binds: unknown[]): Promise<T[]> {
  const res = await env.DB.prepare(sqlText).bind(...binds).all();
  return res.results as T[];
}
