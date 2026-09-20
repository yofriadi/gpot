import { cn } from "@/lib/utils";

/**
 * M3 grouped card list (ui-components spec): cards within a group form
 * one stack with adaptive corner radii — first card large-rounded top
 * corners, last card large-rounded bottom corners, middle cards minimal
 * radius, a lone card fully rounded — separated by a small gap; the
 * first/last cards' non-grouped corners use the middle-card radius so every
 * edge facing a gap is softened alike. Radii are applied at render (never
 * :first-child CSS, which breaks across sticky headers), so consumers write
 * no positional classes.
 */

/**
 * Position-based radius class for one card of a group.
 * Exported for reuse/tests; GroupedCardList applies it via the render slot.
 *
 * The class strings MUST stay static literals: Tailwind v4 generates
 * utilities only for literal text it can scan — template literals would
 * silently produce zero radius.
 */
export function groupedRadiusClass(index: number, total: number): string {
  if (total <= 1) return "rounded-[28px]";
  const first = index === 0;
  const last = index === total - 1;
  if (first && !last) return "rounded-t-[28px] rounded-b-sm";
  if (last && !first) return "rounded-t-sm rounded-b-[28px]";
  return "rounded-sm";
}

/**
 * Status surface variants mapped to M3 tonal roles, each with a readable
 * on-color: neutral surface, tertiary container, secondary container, muted
 * error-toned surface.
 */
export type CardSurface = "neutral" | "tertiary" | "secondary" | "error-muted";

export const CARD_SURFACE_CLASS: Record<CardSurface, string> = {
  neutral: "bg-card text-card-foreground",
  tertiary: "bg-tertiary-container text-on-tertiary-container",
  secondary: "bg-secondary-container text-on-secondary-container",
  "error-muted": "bg-error-container-muted text-on-error-container-muted",
};

/** Render slot handed to each card: position plus the resolved classes. */
export interface GroupedCardSlot {
  index: number;
  total: number;
  /** First/last/middle/single corner radius classes for this card. */
  radiusClass: string;
  /** Status surface classes when `surfaceOf` is provided. */
  surfaceClass: string;
}

export function GroupedCardList<T>({
  items,
  keyOf,
  renderItem,
  surfaceOf,
  className,
}: {
  items: T[];
  keyOf: (item: T) => string | number;
  /** Renders one card; apply slot.radiusClass (and surfaceClass) to its root. */
  renderItem: (item: T, slot: GroupedCardSlot) => React.ReactNode;
  /** Per-card status surface variant (M3 tonal roles). */
  surfaceOf?: (item: T) => CardSurface;
  className?: string;
}) {
  return (
    <ul data-slot="grouped-card-list" className={cn("flex flex-col gap-1", className)}>
      {items.map((item, index) => (
        <li key={keyOf(item)} className="flex">
          {renderItem(item, {
            index,
            total: items.length,
            radiusClass: groupedRadiusClass(index, items.length),
            surfaceClass: surfaceOf ? CARD_SURFACE_CLASS[surfaceOf(item)] : "",
          })}
        </li>
      ))}
    </ul>
  );
}
