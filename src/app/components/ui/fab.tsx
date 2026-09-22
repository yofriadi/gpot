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
        // `bottom-[max(1rem,env(safe-area-inset-bottom))]` clears the home
        // indicator once `viewport-fit=cover` lands (see `routes/__root.tsx`);
        // where `env()` is 0 it resolves to the previous `bottom-4`.
        // `[view-transition-name:none]` STATES the invariant — the FAB must not
        // form a named group — but it is not the mechanism: `none` is the
        // property's initial value, nothing else names this element, and the
        // property does not inherit, so the declaration is a documented no-op.
        // What actually keeps the FAB out of the transition is
        // `:root:active-view-transition [data-slot="fab"] { opacity: 0 }` in
        // `index.css`; without it this `position: fixed` element would be baked
        // into BOTH root snapshots and slide with the page content, which the
        // album-portal spec forbids for fixed chrome.
        //
        // IF THE DEVICE PASS FINDS THE FAB SMEARED: whether
        // `:active-view-transition` matches at old-state capture time is
        // implementation-timing dependent. The timing-independent alternative is
        // the opposite of this — give the FAB its OWN `view-transition-name`, so
        // it forms a group whose old and new rects are identical (it is `fixed`,
        // so it cannot move) and it holds still while the root animates
        // underneath. That trades a hide for a cross-fade on mount/unmount, and
        // is a design change, so it is not taken preemptively.
        // `scale`, not `transform`: Tailwind v4 emits `scale-95` as the
        // independent `scale` property, so naming `transform` would leave the
        // press scale unanimated. `opacity` is in the list only so the FAB fades
        // back in when `:active-view-transition` stops matching at the end of a
        // back transition — otherwise it is the one element that snaps while
        // everything else settles.
        "fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 [view-transition-name:none] grid size-18 place-items-center rounded-[22px] bg-tertiary-container text-on-tertiary-container shadow-lg outline-none transition-[box-shadow,scale,opacity] duration-(--duration-press) ease-(--ease-out) select-none hover:shadow-xl focus-visible:ring-3 focus-visible:ring-ring/30 active:scale-95",
        className,
      )}
      {...props}
    >
      {children ?? <IconPlus className="size-8" aria-hidden="true" />}
    </ButtonPrimitive>
  );
}
