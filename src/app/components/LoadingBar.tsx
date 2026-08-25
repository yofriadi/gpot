import { cn } from "@/lib/utils";

/**
 * Indeterminate progress bar — signals background processing (e.g. a shared
 * folder still being backed up). Decorative by design: the sibling status
 * badge already announces the state, so the bar is aria-hidden.
 */
export function LoadingBar({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      data-slot="loading-bar"
      className={cn("h-1 w-full overflow-hidden rounded-full bg-muted", className)}
    >
      <div className="h-full w-1/3 animate-loading-slide rounded-full bg-primary/70" />
    </div>
  );
}
