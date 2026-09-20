"use client";

import * as React from "react";
import {
  Dialog as DialogPrimitive,
  ModalOverlay as ModalOverlayPrimitive,
  Modal as ModalPrimitive,
  type ModalOverlayProps as ModalOverlayPrimitiveProps,
} from "react-aria-components";

import { cn } from "@/lib/utils";

/**
 * M3 modal bottom sheet (ui-components spec): the shadcn Dialog primitives
 * (react-aria) restyled as a bottom-pinned panel — slide-up entrance,
 * rounded 28px top corners, centered drag-handle pill, dimmed scrim.
 * Contains whatever children the consumer needs (the album submission form).
 */
export function BottomSheet({
  isOpen,
  onOpenChange,
  isDismissable = true,
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  children,
}: Omit<ModalOverlayPrimitiveProps, "className" | "children"> &
  Pick<React.ComponentProps<typeof DialogPrimitive>, "aria-label" | "aria-labelledby" | "aria-describedby"> & {
    className?: string;
    children: React.ReactNode;
  }) {
  return (
    <ModalOverlayPrimitive
      data-slot="bottom-sheet-overlay"
      isDismissable={isDismissable}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      className="fixed inset-0 isolate z-50 bg-black/50 duration-100 data-entering:animate-in data-entering:fade-in-0 data-exiting:animate-out data-exiting:fade-out-0"
    >
      <ModalPrimitive
        data-slot="bottom-sheet"
        className={cn(
          "fixed inset-x-0 bottom-0 z-50 mx-auto max-h-[85dvh] w-full overflow-y-auto overscroll-contain rounded-t-[28px] bg-popover pt-2 pb-[max(2rem,env(safe-area-inset-bottom))] text-sm text-popover-foreground shadow-2xl outline-none duration-200 data-entering:animate-in data-entering:slide-in-from-bottom-24 data-entering:fade-in-0 data-exiting:animate-out data-exiting:slide-out-to-bottom-24 data-exiting:fade-out-0",
          className,
        )}
      >
        {/* Drag handle pill (decorative — the sheet is dismissable via scrim
            and keyboard). */}
        <div aria-hidden="true" data-slot="bottom-sheet-handle" className="mx-auto mb-2 h-1 w-9 rounded-full bg-muted-foreground/40" />
        <DialogPrimitive
          data-slot="bottom-sheet-dialog"
          className="outline-none"
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={ariaDescribedBy}
        >
          {children}
        </DialogPrimitive>
      </ModalPrimitive>
    </ModalOverlayPrimitive>
  );
}
