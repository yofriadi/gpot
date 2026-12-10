/**
 * Drive API v3 client (metadata only) + file classification.
 *
 * The client is an interface so tests can inject fixture trees without
 * touching the network; the HTTP implementation mints admin OAuth tokens
 * (drive.readonly) and never downloads content.
 *
 * Classification is a single rule, mimeType prefix first (billing spec:
 * "Metering ledger with billable-attribute change detection"):
 *  - image/* with complete imageMediaMetadata (width+height) → billable photo
 *  - video/* with complete videoMediaMetadata (durationMillis+width+height)
 *    → billable video
 *  - image/* / video/* with missing or incomplete metadata → pending_metadata
 *    (Drive populates video metadata lazily; re-polled on later passes)
 *  - image/* / video/* with missing required fields (name, modifiedTime, size)
 *    → needs_review
 *  - application/vnd.google-apps.folder → subfolder, enqueued, never ledgered
 *  - OS junk files (.DS_Store, Thumbs.db, desktop.ini, ._*) and all non-media
 *    files (Google Docs, shortcuts, archives, unknown/non-media mimes, etc.)
 *    → ignored, never ledgered
 */

export interface DriveFileMeta {
  id: string;
  name?: string;
  mimeType?: string;
  size?: string;
  modifiedTime?: string;
  trashed?: boolean;
  imageMediaMetadata?: { width?: number; height?: number };
  videoMediaMetadata?: { durationMillis?: string; width?: number; height?: number };
}

export interface DriveListPage {
  files: DriveFileMeta[];
  nextPageToken?: string;
}

export interface DriveListOptions {
  pageToken?: string | null;
  /**
   * Completed-pass cursor for incremental passes. When set, the listing
   * returns every folder (full tree walk — folder modifiedTime is
   * unreliable) plus only files modified after the cursor.
   */
  incrementalCursor?: string | null;
}

export interface DriveClient {
  /** Actual HTTP calls, including token minting; fixture clients may omit it. */
  readonly subrequests?: number;
  listFiles(folderId: string, opts: DriveListOptions): Promise<DriveListPage>;
  /** files.get metadata — used to resolve `open?id=<id>` links to folders. */
  getMimeType(fileId: string): Promise<string>;
  /** Full metadata for one file — used to re-poll pending_metadata rows. */
  getFileMeta(fileId: string): Promise<DriveFileMeta>;
  /**
   * Optional bounded byte-range fetch (`Range: bytes=start-(start+maxBytes-1)`)
   * used to parse image/RAW dimensions directly when Drive omits `imageMediaMetadata`.
   */
  getFileHeaderRange?(fileId: string, maxBytes: number, startByte?: number): Promise<Uint8Array | null>;
}

export const FOLDER_MIME = "application/vnd.google-apps.folder";
export const GOOGLE_APPS_PREFIX = "application/vnd.google-apps.";

const IGNORED_SYSTEM_FILE_NAMES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

/**
 * OS-generated metadata/junk files that should never enter the metering ledger
 * or trigger admin review (distinct from real `application/octet-stream` files).
 */
export function isIgnoredSystemFile(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("._")) return true;
  return IGNORED_SYSTEM_FILE_NAMES.has(trimmed.toLowerCase());
}

const DRIVE_BASE = "https://www.googleapis.com/drive/v3";
export const FILE_FIELDS =
  "id,name,mimeType,size,modifiedTime,trashed," +
  "imageMediaMetadata(width,height),videoMediaMetadata(durationMillis,width,height)";
export const LIST_FIELDS = `files(${FILE_FIELDS}),nextPageToken`;

/** Classified listing result for one Drive file object. */
export type Classified =
  | { kind: "folder"; folderId: string }
  | {
      kind: "billable";
      mime: string;
      name: string;
      bytes: number | null;
      width: number;
      height: number;
      durationMs: number | null;
      modifiedTime: string;
    }
  | {
      kind: "pending_metadata";
      mime: string;
      name: string;
      bytes: number | null;
      width: number | null;
      height: number | null;
      durationMs: number | null;
      modifiedTime: string;
    }
  | {
      kind: "needs_review";
      mime: string;
      name: string;
      bytes: number | null;
      modifiedTime: string;
    };

const isPositiveInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;

function parseSize(size: string | undefined): number | null {
  if (size === undefined || !/^\d+$/.test(size)) return null;
  const n = Number(size);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/**
 * The single classification rule. Only a missing id prevents ledgering.
 * Missing required non-media attributes need review, not a partial bill.
 */
export function classifyFile(file: DriveFileMeta): Classified | null {
  if (!file.id) return null;
  const mime = file.mimeType ?? "";
  const name = file.name ?? "";
  const modifiedTime = file.modifiedTime ?? "";
  const bytes = parseSize(file.size);

  if (mime === FOLDER_MIME) return { kind: "folder", folderId: file.id };
  if (isIgnoredSystemFile(name)) return null;

  const isImage = mime.startsWith("image/");
  const isVideo = mime.startsWith("video/");
  // Non-media files (Google-native docs/shortcuts, archives, unknown mimes,
  // etc.) are ignored and never enter the ledger or trigger manual review.
  if (!isImage && !isVideo) return null;

  if (!name || !modifiedTime || bytes === null) {
    return { kind: "needs_review", mime, name, bytes, modifiedTime };
  }

  if (isImage) {
    const w = file.imageMediaMetadata?.width;
    const h = file.imageMediaMetadata?.height;
    if (isPositiveInt(w) && isPositiveInt(h)) {
      return { kind: "billable", mime, name, bytes, width: w, height: h, durationMs: null, modifiedTime };
    }
    return { kind: "pending_metadata", mime, name, bytes, width: null, height: null, durationMs: null, modifiedTime };
  }

  if (mime.startsWith("video/")) {
    const v = file.videoMediaMetadata;
    const duration = parseSize(v?.durationMillis);
    if (isPositiveInt(v?.width) && isPositiveInt(v?.height) && isPositiveInt(duration)) {
      return {
        kind: "billable",
        mime,
        name,
        bytes,
        width: v!.width as number,
        height: v!.height as number,
        durationMs: duration,
        modifiedTime,
      };
    }
    return {
      kind: "pending_metadata",
      mime,
      name,
      bytes,
      width: isPositiveInt(v?.width) ? v!.width! : null,
      height: isPositiveInt(v?.height) ? v!.height! : null,
      durationMs: isPositiveInt(duration) ? duration : null,
      modifiedTime,
    };
  }

  // Only reachable if video/* above didn't return (kept exhaustive).
  return null;
}

// ---------------------------------------------------------------------------
// Error taxonomy: permission vs token vs transient (quota/5xx)
// ---------------------------------------------------------------------------

export type DriveErrorKind = "permission" | "token" | "transient" | "invalid";

export class DriveApiError extends Error {
  constructor(
    public readonly kind: DriveErrorKind,
    public readonly status: number,
    detail: string,
  ) {
    super(`Drive API ${status} (${kind}): ${detail}`);
    this.name = "DriveApiError";
  }
}

const QUOTA_REASONS = new Set([
  "ratelimitexceeded",
  "userratelimitexceeded",
  "quotaexceeded",
  "storagequotaexceeded",
  "dailylimitexceeded",
]);

/** Maps a Drive error response to the failure taxonomy. */
export function classifyDriveError(status: number, body: unknown): DriveErrorKind {
  if (status === 401) return "token";
  if (status === 429 || status >= 500) return "transient";
  if (status === 403) {
    const errors = (body as { error?: { errors?: { reason?: string }[] } })?.error?.errors;
    if (Array.isArray(errors) && errors.some((error) =>
      typeof error?.reason === "string" && QUOTA_REASONS.has(error.reason.toLowerCase()),
    )) return "transient";
    return "permission";
  }
  if (status === 404) return "permission"; // not shared with the admin account
  return status === 408 ? "transient" : "invalid";
}

async function throwDriveError(res: Response): Promise<never> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON error body */
  }
  const detail =
    (body as { error?: { message?: string } })?.error?.message ?? `HTTP ${res.status}`;
  throw new DriveApiError(classifyDriveError(res.status, body), res.status, detail);
}

/**
 * Drive's `q` search grammar requires RFC 3339 datetimes (e.g.
 * `2026-08-01T00:00:00Z`). The ledger stores UTC stamps as
 * `"YYYY-MM-DD HH:MM:SS"` (SQLite datetime('now') shape) so SQL comparisons
 * stay lexicographic; convert only for the outbound Drive query. A
 * space-separated value is rejected by Drive with a 400, which would funnel
 * every incremental pass into failSource.
 */
export function toRfc3339(sqliteUtcStamp: string): string {
  // "2026-08-01 00:00:00" → "2026-08-01T00:00:00Z" (the stamp is UTC).
  return sqliteUtcStamp.replace(" ", "T") + "Z";
}

/** HTTP Drive client: metadata-only files.list / files.get, no downloads. */
export class HttpDriveClient implements DriveClient {
  subrequests = 0;

  constructor(private readonly accessToken: (onSubrequest?: () => void) => Promise<string>) {}

  private async fetchJson(url: string): Promise<unknown> {
    const token = await this.accessToken(() => { this.subrequests += 1; });
    this.subrequests += 1;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) await throwDriveError(res);
    return res.json();
  }

  async listFiles(folderId: string, opts: DriveListOptions): Promise<DriveListPage> {
    const url = new URL(`${DRIVE_BASE}/files`);
    // Incremental passes keep the full tree walk: every folder is listed
    // regardless of modifiedTime, while only modified files are returned.
    const q = opts.incrementalCursor
      ? `'${folderId}' in parents and trashed=false and (mimeType = '${FOLDER_MIME}' or modifiedTime > '${toRfc3339(opts.incrementalCursor)}')`
      : `'${folderId}' in parents and trashed=false`;
    url.searchParams.set("q", q);
    url.searchParams.set("fields", LIST_FIELDS);
    url.searchParams.set("pageSize", "100");
    url.searchParams.set("supportsAllDrives", "true");
    url.searchParams.set("includeItemsFromAllDrives", "true");
    if (opts.pageToken) url.searchParams.set("pageToken", opts.pageToken);
    const json = (await this.fetchJson(url.toString())) as {
      files?: DriveFileMeta[];
      nextPageToken?: string;
    };
    return { files: json.files ?? [], nextPageToken: json.nextPageToken };
  }

  async getMimeType(fileId: string): Promise<string> {
    const url = new URL(`${DRIVE_BASE}/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set("fields", "mimeType");
    url.searchParams.set("supportsAllDrives", "true");
    const json = (await this.fetchJson(url.toString())) as { mimeType?: string };
    return json.mimeType ?? "";
  }

  async getFileMeta(fileId: string): Promise<DriveFileMeta> {
    const url = new URL(`${DRIVE_BASE}/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set("fields", FILE_FIELDS);
    url.searchParams.set("supportsAllDrives", "true");
    return (await this.fetchJson(url.toString())) as DriveFileMeta;
  }

  async getFileHeaderRange(fileId: string, maxBytes: number, startByte = 0): Promise<Uint8Array | null> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isSafeInteger(startByte) || startByte < 0) {
      return null;
    }
    const url = new URL(`${DRIVE_BASE}/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set("alt", "media");
    url.searchParams.set("supportsAllDrives", "true");
    const token = await this.accessToken(() => {
      this.subrequests += 1;
    });
    this.subrequests += 1;
    const res = await fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${token}`,
        Range: `bytes=${startByte}-${startByte + maxBytes - 1}`,
      },
    });
    if (res.status === 416) return null; // empty file or invalid range
    if (!res.ok) await throwDriveError(res);
    const bytes = new Uint8Array(await res.arrayBuffer());
    return bytes.length > maxBytes ? bytes.subarray(0, maxBytes) : bytes;
  }
}
