export function parseDotEnvFile(text: string): Record<string, string>;

export function resolveLumenDbPath(options: {
  explicitDb?: string | null;
  lumenConfig?: string | null;
  lumenBin?: string | null;
  platform?: string;
  env?: Record<string, string | undefined>;
  homedir: string;
  existsSync: (path: string) => boolean;
}): string;

export interface WrapperOptions {
  sourceId: number | null;
  gpotUrl: string | null;
  gpotToken: string | null;
  lumenBin: string | null;
  lumenConfig: string | null;
  lumenDb: string | null;
  intervalSec: number;
  dryReport: boolean;
  help: boolean;
}

export function parseWrapperArgs(argv: string[]): {
  opts: WrapperOptions;
  lumenArgs: string[];
};

export function mapLumenRunStatus(
  lumenStatus: string | null | undefined,
  state?: { exited?: boolean; exitCode?: number | null; cancelled?: boolean },
): "running" | "completed" | "partial" | "failed" | "cancelled";

export interface ThroughputEstimator {
  record(nowMs: number, uploadedBytes: number): void;
  estimate(input: {
    nowMs: number;
    startedAtMs: number;
    totalBytes: number;
    completedBytes: number;
    uploadedBytes: number;
    uploadedItems: number;
  }): { bytesPerSec: number | null; etaSeconds: number | null };
}

export function createThroughputEstimator(options?: {
  windowMs?: number;
  minElapsedMs?: number;
}): ThroughputEstimator;

export function buildProgressPayload(input: {
  sourceLinkId: number;
  run: {
    id: string;
    status?: string;
    total_count?: number;
    uploaded_count?: number;
    skipped_count?: number;
    failed_count?: number;
    total_bytes?: number;
    started_at?: number;
  };
  items?: {
    uploaded_items?: number;
    skipped_items?: number;
    failed_items?: number;
    completed_bytes?: number;
    uploaded_bytes?: number;
  } | null;
  status: "running" | "completed" | "partial" | "failed" | "cancelled";
  nowMs: number;
  estimator?: ThroughputEstimator | null;
}): {
  sourceLinkId: number;
  runId: string;
  status: "running" | "completed" | "partial" | "failed" | "cancelled";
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
  startedAt: string;
};

export function stripAnsi(text: string): string;

export interface CliProgressTracker {
  push(chunk: string | Uint8Array): void;
  toSnapshot(input: {
    sourceLinkId: number;
    exited?: boolean;
    exitCode?: number | null;
    cancelled?: boolean;
    nowMs: number;
  }): ReturnType<typeof buildProgressPayload> | null;
}

export function createCliProgressTracker(options: {
  runId: string;
  startedAtMs: number;
}): CliProgressTracker;
