import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

/**
 * Album-portal empty/loading/error states (album-portal spec): lightweight
 * states with a simple inline SVG illustration and one line of copy. Loading
 * announces via role="status", errors via role="alert".
 */

/** Photo-stack illustration: the classic "image" glyph in M3 tones. */
function IllustrationEmpty({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 96 72"
      className={cn("size-24", className)}
      fill="none"
    >
      <rect x="4" y="8" width="88" height="60" rx="12" className="fill-secondary-container" />
      <circle cx="34" cy="28" r="7" className="fill-primary" fillOpacity="0.65" />
      <path
        d="M12 58 L34 36 L48 50 L64 30 L84 58 Z"
        className="fill-primary"
        fillOpacity="0.45"
      />
    </svg>
  );
}

/** Cloud-with-slash illustration for fetch failures. */
function IllustrationError({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 96 72"
      className={cn("size-24", className)}
      fill="none"
    >
      <path
        d="M26 50 a14 14 0 1 1 4-27.5 A18 18 0 0 1 66 28 a11 11 0 0 1 4 22 Z"
        className="fill-error-container-muted"
      />
      <path
        d="M40 24 L56 40 M56 24 L40 40"
        className="stroke-on-error-container-muted"
        strokeWidth="4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Pulsing photo glyph for loading. */
function IllustrationLoading({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 96 72"
      className={cn("size-24 animate-pulse", className)}
      fill="none"
    >
      <rect x="4" y="8" width="88" height="60" rx="12" className="fill-muted" />
      <circle cx="34" cy="28" r="7" className="fill-muted-foreground" fillOpacity="0.35" />
      <path
        d="M12 58 L34 36 L48 50 L64 30 L84 58 Z"
        className="fill-muted-foreground"
        fillOpacity="0.25"
      />
    </svg>
  );
}

function StateView({
  illustration,
  message,
  action,
  role,
  className,
}: {
  illustration: React.ReactNode;
  message: string;
  action?: React.ReactNode;
  role?: "status" | "alert";
  className?: string;
}) {
  return (
    <div
      role={role}
      className={cn("flex flex-col items-center gap-3 px-6 py-12 text-center", className)}
    >
      {illustration}
      <p className="text-sm text-muted-foreground">{message}</p>
      {action}
    </div>
  );
}

/** No albums yet — one line of copy plus the FAB as the obvious next step. */
export function EmptyState({ message, className }: { message: string; className?: string }) {
  return <StateView illustration={<IllustrationEmpty />} message={message} className={className} />;
}

/** Data loading. */
export function LoadingState({ message, className }: { message: string; className?: string }) {
  return (
    <StateView
      role="status"
      illustration={<IllustrationLoading />}
      message={message}
      className={className}
    />
  );
}

/** Fetch failure — retryable. */
export function ErrorState({
  message,
  retryLabel,
  onRetry,
  className,
}: {
  message: string;
  retryLabel?: string;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <StateView
      role="alert"
      illustration={<IllustrationError />}
      message={message}
      action={
        onRetry ? (
          <Button variant="outline" onPress={onRetry}>
            {retryLabel ?? "Retry"}
          </Button>
        ) : undefined
      }
      className={className}
    />
  );
}
