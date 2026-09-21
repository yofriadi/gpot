import * as React from "react";
import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { IconPlus } from "@tabler/icons-react";

import { cn } from "@/lib/utils";

/**
 * M3 FAB: squircle shape, 72dp (between the 56dp medium and the wireframe's
 * 96dp large — tuned on a real device), plus icon, tertiary container color
 * (Google Drive reference). Docked at the bottom-right of the scroll
 * container.
 *
 * Uses the bare Base UI Button (not the styled `Button` wrapper) so the M3
 * container colors and press scale aren't fighting the variant classes.
 */
export function Fab({
  label,
  className,
  children,
  ...props
}: {
  /** Accessible name, e.g. "Back up a folder". */
  label: string;
  /** Icon; defaults to the M3 plus icon. */
  children?: React.ReactNode;
} & Omit<React.ComponentProps<typeof ButtonPrimitive>, "children" | "className"> & {
    className?: string;
  }) {
  return (
    <ButtonPrimitive
      data-slot="fab"
      aria-label={label}
      className={cn(
        "fixed right-4 bottom-4 z-40 grid size-18 place-items-center rounded-[22px] bg-tertiary-container text-on-tertiary-container shadow-lg outline-none transition-all select-none hover:shadow-xl focus-visible:ring-3 focus-visible:ring-ring/30 active:scale-95",
        className,
      )}
      {...props}
    >
      {children ?? <IconPlus className="size-8" aria-hidden="true" />}
    </ButtonPrimitive>
  );
}
