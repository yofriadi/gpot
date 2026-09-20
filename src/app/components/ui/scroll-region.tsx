import { cn } from "@/lib/utils";

/**
 * Independently scrollable region (ui-components spec): a styled
 * fixed-height `overflow-y-auto` container for content that must scroll
 * inside a fixed-height page (the album detail price breakdown). Deliberately
 * NOT the radix-based shadcn scroll-area — this repo is react-aria-only and
 * the spec requires internal scrolling only. Constrain the height from the
 * consumer (e.g. `flex-1 min-h-0` or an explicit `h-*` class).
 */
export function ScrollRegion({
  className,
  children,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="scroll-region"
      className={cn("overflow-y-auto overscroll-contain", className)}
      {...props}
    >
      {children}
    </div>
  );
}
