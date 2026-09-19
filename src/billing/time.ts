/**
 * Timestamp shape shared by the billing modules.
 *
 * Lives apart from `inspection.ts` so `quotes.ts` can use it without an
 * import cycle: inspection imports the automatic-quotation entry points from
 * quotes, so quotes must not import back from inspection.
 */

/** "YYYY-MM-DD HH:MM:SS" UTC — the same shape as SQLite datetime('now'),
 * so lexicographic comparison is chronological across all stored stamps. */
export function stamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

/** Hours before `nowMs`, as a comparable stamp. */
export function stampHoursBefore(nowMs: number, hours: number): string {
  return stamp(nowMs - hours * 3_600_000);
}
