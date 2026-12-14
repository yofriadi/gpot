"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { IconX } from "@tabler/icons-react";

import { useI18n } from "../../i18n";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/components/ui/button";

/** Close affordance: the styled `Button` composed into `Dialog.Close`. */
function DialogClose({
  className,
  variant = "outline",
  size = "default",
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      data-slot="dialog-close"
      variant={variant}
      size={size}
      className={cn(className)}
      render={<DialogPrimitive.Close />}
      {...props}
    />
  );
}

/**
 * Anchor-styled close affordance: a real link composed into `Dialog.Close`
 * (design D4 of add-empty-state-example-flow). `nativeButton={false}` is
 * required — Base UI dev-errors when a Close-rendered element is not a native
 * button; it merges `role="button"` onto the anchor instead, matching its
 * dialog-confirm behavior. One click both closes the dialog (Base UI never
 * `preventDefault`s) and lets native link navigation proceed. NOT composed
 * through the shared `Button`: its `useButton` defaults `nativeButton: true`
 * with no way to pass `false`.
 */
function DialogCloseLink({ className, ...props }: React.ComponentProps<"a">) {
  return (
    <DialogPrimitive.Close
      data-slot="dialog-close-link"
      nativeButton={false}
      render={<a className={cn(buttonVariants(), className)} {...props} />}
    />
  );
}

/**
 * Dimmed scrim behind the panel; click it to dismiss.
 *
 * `forceRender` matters for nested dialogs: Base UI skips `Dialog.Backdrop`
 * entirely when the Root is nested (`enabled: forceRender || !nested`), which
 * would leave the nested panel with no scrim AND no outside-press dismissal
 * (its `outsidePress` only fires on its own backdrop element).
 */
function DialogOverlay({
  className,
  ...props
}: Omit<DialogPrimitive.Backdrop.Props, "className"> & { className?: string }) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      forceRender
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/30 duration-(--duration-fast) ease-(--ease-out) data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 supports-backdrop-filter:backdrop-blur-sm",
        className,
      )}
      {...props}
    />
  );
}

function Dialog({
  className,
  children,
  showCloseButton = true,
  isDismissable = true,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  ...props
}: Omit<DialogPrimitive.Root.Props, "children"> &
  Pick<React.ComponentProps<"div">, "aria-label" | "aria-labelledby" | "aria-describedby"> & {
    /** Extra classes for the panel itself (`Dialog.Popup`). */
    className?: string;
    children: React.ReactNode;
    showCloseButton?: boolean;
    /** `false` blocks dismissal by outside press (Escape still closes). */
    isDismissable?: boolean;
  }) {
  // Animation hooks: Base UI's `data-starting-style` is cleared one frame after
  // mount (and is never emitted at all for a Root that mounts already-open, as
  // ours do), so tw-animate-css keyframe animations must hang off `data-open` /
  // `data-closed` instead — those track the whole open/close lifetime, and
  // Base UI waits for `getAnimations()` before unmounting.
  //
  // aria props are only spread when defined: Base UI generates
  // aria-labelledby/-describedby from `Dialog.Title`/`Dialog.Description`, and
  // its prop merge assigns unconditionally — an explicit `undefined` would
  // erase the generated id and leave the dialog without an accessible name.
  //
  // `isDismissable={false}` only blocks outside presses — Escape always closes
  // a modal dialog in Base UI (use AlertDialog for a truly forced choice).
  const { t } = useI18n();
  const ariaProps = {
    ...(ariaLabel === undefined ? null : { "aria-label": ariaLabel }),
    ...(ariaLabelledBy === undefined ? null : { "aria-labelledby": ariaLabelledBy }),
    ...(ariaDescribedBy === undefined ? null : { "aria-describedby": ariaDescribedBy }),
  };
  return (
    <DialogPrimitive.Root disablePointerDismissal={!isDismissable} {...props}>
      <DialogPrimitive.Portal>
        <DialogOverlay />
        <DialogPrimitive.Popup
          data-slot="dialog-content"
          className={cn(
            "fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-6 overflow-y-auto overscroll-contain rounded-[min(var(--radius-4xl),24px)] bg-popover p-6 text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/5 duration-(--duration-fast) ease-(--ease-out) outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 sm:max-w-md dark:ring-foreground/10",
            className,
          )}
          {...ariaProps}
        >
          {children}
          {showCloseButton && (
            <DialogClose
              variant="ghost"
              className="absolute top-4 right-4 bg-secondary"
              size="icon-sm"
            >
              <IconX />
              <span className="sr-only">{t.common.close}</span>
            </DialogClose>
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div data-slot="dialog-header" className={cn("flex flex-col gap-1.5 pr-8", className)} {...props} />
  );
}

function DialogTitle({
  className,
  ...props
}: Omit<DialogPrimitive.Title.Props, "className"> & { className?: string }) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("font-heading text-base leading-none font-medium", className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: Omit<DialogPrimitive.Description.Props, "className"> & { className?: string }) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogCloseLink,
  DialogDescription,
  DialogHeader,
  DialogOverlay,
  DialogTitle,
};
