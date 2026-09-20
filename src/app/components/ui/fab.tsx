import { Button as ButtonPrimitive } from "react-aria-components";
import { IconPlus } from "@tabler/icons-react";
import { cn } from "@/lib/utils";

/**
 * M3 FAB: squircle shape, 72dp (between the 56dp medium and the wireframe's
 * 96dp large — tuned on a real device), plus icon, tertiary container color
 * (Google Drive reference). Docked at the bottom-right of the scroll
 * container.
 */
export function Fab({
  label,
  onPress,
  className,
  children,
}: {
  /** Accessible name, e.g. "Back up a folder". */
  label: string;
  onPress?: () => void;
  className?: string;
  /** Icon; defaults to the M3 plus icon. */
  children?: React.ReactNode;
}) {
  return (
    <ButtonPrimitive
      data-slot="fab"
      aria-label={label}
      onPress={onPress}
      className={cn(
        "fixed right-4 bottom-4 z-40 grid size-18 place-items-center rounded-[22px] bg-tertiary-container text-on-tertiary-container shadow-lg outline-none transition-all select-none hover:shadow-xl focus-visible:ring-3 focus-visible:ring-ring/30 active:scale-95",
        className,
      )}
    >
      {children ?? <IconPlus className="size-8" aria-hidden="true" />}
    </ButtonPrimitive>
  );
}
