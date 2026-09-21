"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { cn } from "@/lib/utils";

/**
 * M3 modal bottom sheet (ui-components spec): the Base UI Dialog primitives
 * restyled as a bottom-pinned panel — slide-up entrance, rounded 28px top
 * corners, centered drag-handle pill, dimmed scrim. Contains whatever children
 * the consumer needs (the album submission form).
 *
 * Built on Dialog rather than Base UI's Drawer on purpose: Drawer adds real
 * swipe-to-dismiss, but it wants a `Drawer.Provider` + `Drawer.Indent` around
 * the app shell to drive the push-back effect. The handle here is decorative
 * (dismissal is via scrim, Escape and the close affordance), so Dialog is the
 * lighter fit. Swap to Drawer if drag-to-dismiss is ever wanted.
 */
export function BottomSheet({
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  children,
  isDismissable = true,
  showCloseButton = true,
  ...props
}: Omit<DialogPrimitive.Root.Props, "children"> &
  Pick<React.ComponentProps<"div">, "aria-label" | "aria-labelledby" | "aria-describedby"> & {
    /** Extra classes for the sheet panel itself. */
    className?: string;
    children: React.ReactNode;
    /** `false` blocks dismissal by outside press (Escape still closes). */
    isDismissable?: boolean;
    /**
     * Renders a screen-reader-only `Dialog.Close` inside the sheet. Base UI
     * requires one for modal popups: touch screen readers have no Escape key
     * and a scrim tap is not discoverable by swipe. Default `true`.
     */
    showCloseButton?: boolean;
  }) {
  const popupRef = React.useRef<HTMLDivElement>(null);
  // aria props are only spread when defined — see dialog.tsx: an explicit
  // `undefined` would erase the ids Base UI generates from Dialog.Title.
  const ariaProps = {
    ...(ariaLabel === undefined ? null : { "aria-label": ariaLabel }),
    ...(ariaLabelledBy === undefined ? null : { "aria-labelledby": ariaLabelledBy }),
    ...(ariaDescribedBy === undefined ? null : { "aria-describedby": ariaDescribedBy }),
  };
  return (
    <DialogPrimitive.Root disablePointerDismissal={!isDismissable} {...props}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          data-slot="bottom-sheet-overlay"
          // `forceRender` so the scrim survives if a sheet is ever rendered
          // inside another floating subtree: Base UI skips a nested dialog's
          // Backdrop without it, which also kills outside-press dismissal.
          forceRender
          className="fixed inset-0 isolate z-50 bg-black/50 duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
        />
        <DialogPrimitive.Popup
          ref={popupRef}
          data-slot="bottom-sheet"
          // Focus the sheet itself, never its first field. Base UI's default
          // only avoids the first-tabbable focus when it knows the dialog was
          // opened by touch, and it learns that from a Dialog.Trigger — this
          // sheet is opened from a plain onClick, so without this the URL field
          // would be focused on mobile and pop the software keyboard over it.
          initialFocus={popupRef}
          className={cn(
            "fixed inset-x-0 bottom-0 z-50 mx-auto max-h-[85dvh] w-full overflow-y-auto overscroll-contain rounded-t-[28px] bg-popover pt-2 pb-[max(2rem,env(safe-area-inset-bottom))] text-sm text-popover-foreground shadow-2xl outline-none focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover duration-200 data-open:animate-in data-open:slide-in-from-bottom-24 data-open:fade-in-0 data-closed:animate-out data-closed:slide-out-to-bottom-24 data-closed:fade-out-0",
            className,
          )}
          {...ariaProps}
        >
          {showCloseButton && (
            // Base UI requires a Dialog.Close inside a modal popup so touch
            // screen readers can escape it: there is no Escape key on a phone
            // and a scrim tap is not discoverable by swipe. tabIndex={-1}
            // keeps it out of the tab order (a keyboard user would otherwise
            // land on an invisible stop) while leaving it reachable by
            // screen-reader navigation.
            <DialogPrimitive.Close
              data-slot="bottom-sheet-close"
              tabIndex={-1}
              className="sr-only"
            >
              Close
            </DialogPrimitive.Close>
          )}
          {/* Drag handle pill (decorative — the sheet is dismissable via scrim
              and keyboard). */}
          <div
            aria-hidden="true"
            data-slot="bottom-sheet-handle"
            className="mx-auto mb-2 h-1 w-9 rounded-full bg-muted-foreground/40"
          />
          {children}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
