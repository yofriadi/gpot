import { cn } from "@/lib/utils";

/**
 * Month grouping for the album list (album-portal spec): albums are grouped
 * into month sections derived from `createdAt`, ordered newest-first, each
 * with a sticky month header that stays visible while its section scrolls.
 */

/**
 * D1 stores timestamps as SQLite `datetime('now')` strings ("YYYY-MM-DD
 * HH:MM:SS") — UTC without a "Z" suffix, so they must be parsed as UTC.
 * Grouping and labels then render in the viewer's local timezone: an album
 * created 1 March 10:00 WIB (28 Feb 23:00 UTC) is, for that customer, a
 * March album.
 */
export function parseDbDate(value: string): Date {
  return new Date(`${value.replace(" ", "T")}Z`);
}

/** Localized month-year label ("February 2026"). */
export function monthYearLabel(value: string, localeTag?: string): string {
  return parseDbDate(value).toLocaleDateString(localeTag, {
    month: "long",
    year: "numeric",
  });
}

/** Localized full-date label ("23 February 2026"). */
export function fullDateLabel(value: string, localeTag?: string): string {
  return parseDbDate(value).toLocaleDateString(localeTag, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export interface MonthGroup<T> {
  /** Sortable "YYYY-MM" key (viewer-local month of createdAt). */
  key: string;
  /** Localized "Month Year" label. */
  label: string;
  items: T[];
}

/**
 * Groups items by their createdAt month. Items are expected newest-first
 * (the API returns createdAt DESC); the first month seen is the newest, and
 * items keep their relative order inside each group.
 */
export function groupByMonth<T>(
  items: T[],
  getCreatedAt: (item: T) => string,
  localeTag?: string,
): MonthGroup<T>[] {
  const groups = new Map<string, MonthGroup<T>>();
  for (const item of items) {
    const createdAt = getCreatedAt(item);
    const date = parseDbDate(createdAt);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, label: monthYearLabel(createdAt, localeTag), items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  return [...groups.values()];
}

/** Sticky month header pinned above the card group it labels. */
export function StickyMonthHeader({
  label,
  className,
}: {
  label: string;
  className?: string;
}) {
  return (
    <div
      data-slot="sticky-month-header"
      className={cn(
        "sticky top-0 z-10 bg-background py-2 text-sm font-medium text-muted-foreground",
        className,
      )}
    >
      {label}
    </div>
  );
}
