"use client";

import * as React from "react";
import { Drawer } from "@base-ui/react/drawer";

import { useI18n } from "../../i18n";
import { cn } from "@/lib/utils";

/**
 * M3 modal bottom sheet (ui-components spec, "Draggable bottom sheet"), built on
 * Base UI's `Drawer` primitives so swipe-to-dismiss is real: the sheet tracks
 * the finger 1:1 through `--drawer-swipe-movement-y`, the scrim fades in
 * proportion to `--drawer-swipe-progress`, and the release duration is a
 * constant `--duration-sheet` on every close path so the scrim and the sheet
 * stay in step. Velocity scaling is deliberately not used — see the Backdrop
 * note below for why it is not available here.
 *
 * Anatomy follows Base UI's own bottom-sheet example
 * (`@base-ui/react/docs/react/components/drawer.md`):
 *
 *   Root > VirtualKeyboardProvider > Portal > (Backdrop, Viewport > Popup > Content)
 *
 * The split of responsibilities is the opposite of the intuitive one: `Viewport`
 * is the *positioning* container that anchors the sheet to the bottom edge,
 * while `Popup` carries both the drag transform and the sheet's own scrolling.
 * Putting the scroll on the Viewport instead breaks the bottom anchor and the
 * height cap.
 *
 * Entrance, drag and release are CSS *transitions*, not tw-animate-css
 * keyframes: keyframes restart from zero and fight an in-progress drag, whereas
 * a transition retargets from the current computed value — which is what makes
 * letting go mid-drag settle instead of jumping.
 *
 * Deliberately NOT used: `Drawer.Provider` / `Drawer.Indent` /
 * `Drawer.IndentBackground`. They drive the "app pushes back" effect, require
 * wrapping the app shell, and break `position: fixed` descendants — the FAB.
 */
export function BottomSheet({
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  children,
  isDismissable = true,
  showCloseButton = true,
  swipeDirection = "down",
  ...props
}: Omit<Drawer.Root.Props, "children"> &
  Pick<React.ComponentProps<"div">, "aria-label" | "aria-labelledby" | "aria-describedby"> & {
    /** Extra classes for the sheet panel itself (`Drawer.Popup`). */
    className?: string;
    children: React.ReactNode;
    /** `false` blocks dismissal by outside press (Escape still closes). */
    isDismissable?: boolean;
    /**
     * Renders a screen-reader-only `Drawer.Close` inside the sheet. Base UI
     * requires one for modal popups: touch screen readers have no Escape key
     * and a scrim tap is not discoverable by swipe. It is also the sheet's only
     * non-gesture close affordance. Default `true`.
     */
    showCloseButton?: boolean;
  }) {
  const { t } = useI18n();
  const popupRef = React.useRef<HTMLDivElement>(null);
  // aria props are only spread when defined — see dialog.tsx: Base UI's prop
  // merge assigns unconditionally, so an explicit `undefined` would erase the
  // ids it generates from `Drawer.Title` and leave the sheet without an
  // accessible name.
  const ariaProps = {
    ...(ariaLabel === undefined ? null : { "aria-label": ariaLabel }),
    ...(ariaLabelledBy === undefined ? null : { "aria-labelledby": ariaLabelledBy }),
    ...(ariaDescribedBy === undefined ? null : { "aria-describedby": ariaDescribedBy }),
  };
  return (
    <Drawer.Root
      // `"down"` is Drawer's documented default; set explicitly as
      // self-documentation, not because it is load-bearing.
      swipeDirection={swipeDirection}
      disablePointerDismissal={!isDismissable}
      {...props}
    >
      {/* Between Root and Portal on purpose. The only consumer of
          `DrawerVirtualKeyboardContext` is `Drawer.Viewport`
          (DrawerViewport.mjs:103/:717/:744/:749) and React context flows
          downward, so a provider mounted inside the popup is dead code.
          Exposed unconditionally — harmless for a sheet with no fields — so
          consumers never have to supply it. It publishes
          `--drawer-keyboard-inset` on the Viewport, which inherits down into
          the Popup. If the footer buttons ever end up below the fold with the
          keyboard open, offset the footer slot by
          `var(--drawer-keyboard-inset, 0px)` — always with the `0px` fallback,
          since the variable is only set while the keyboard is aligned. */}
      <Drawer.VirtualKeyboardProvider>
        <Drawer.Portal>
          {/* `forceRender` is NOT in Base UI's own example, and dropping it
              would cost a nested sheet both its scrim and its outside-press
              dismissal: `DrawerBackdrop.mjs:48` gates on `forceRender || !nested`.

              Scrim-tap dismissal survives the full-screen Viewport sitting on
              top of this Backdrop. `useDialogRoot.mjs` accepts an outside press
              when the target IS the backdrop, or when the target *contains* the
              popup — and the Viewport does, so tapping the empty area above the
              sheet still dismisses. Taps inside the Popup do neither. */}
          <Drawer.Backdrop
            data-slot="bottom-sheet-overlay"
            // Base UI's example omits `forceRender`; see the note above.
            forceRender
            // One `--backdrop-opacity` rather than the example's light/dark
            // pair: this app's scrim is 50% black in both schemes, so a `dark:`
            // copy with the same value would be dead code.
            className="[--backdrop-opacity:0.5] fixed inset-0 isolate z-50 bg-black opacity-[calc(var(--backdrop-opacity)*(1-var(--drawer-swipe-progress)))] transition-opacity duration-(--duration-sheet) ease-(--ease-drawer) data-swiping:duration-0 data-starting-style:opacity-0 data-ending-style:opacity-0"
            // ^ Notes on that string, in order:
            //   The zero-length `data-swiping` transition keeps the scrim
            //     glued to the finger instead of easing behind it.
            //   The two `opacity-0` states are load-bearing: without them an
            //     Escape or scrim close holds the scrim at full opacity through
            //     the sheet's whole slide-out and then drops it instantly,
            //     regressing the fade the Dialog version had.
            //   `--drawer-swipe-progress` does reach this element — the Viewport
            //     sets it imperatively during a swipe (DrawerViewport.mjs:159).
            //   WHY THERE IS NO VELOCITY-SCALED EXIT DURATION HERE, NOR ON THE
            //   POPUP. Base UI scales the Popup's dismissal by release velocity
            //   through `--drawer-swipe-strength` (`DrawerPopup.mjs:336`, floor
            //   `MIN_SWIPE_RELEASE_SCALAR = 0.1`, so a hard flick can exit in
            //   ~45ms) — but it pins that same variable to `'1'` in an inline
            //   style on the Backdrop (`DrawerBackdrop.mjs:45`). The two are
            //   siblings, custom properties inherit downward only, and an inline
            //   style cannot be overridden from a class, so no CSS here can read
            //   the Popup's scalar. Copying the calc would be inert; pinning a
            //   short duration instead is worse than it looks, because
            //   `data-swipe-dismiss` is stamped on BOTH release paths
            //   (`DrawerViewport.mjs:318-345`) — a fast flick AND a slow drag
            //   past the threshold — and on the slow path `resolveSwipeRelease`
            //   returns `null` (`:187-189`), so the Popup exits over the full
            //   `--duration-sheet`. A short scrim would vanish ~350ms before the
            //   sheet finished leaving: precisely the desync the spec forbids
            //   ("the backdrop fades out in step"). Both elements therefore use
            //   the constant `--duration-sheet` on every close path and are
            //   always in step. The cost is that a flick no longer settles
            //   faster than a slow drag; `--ease-drawer` is fast-out-slow-in, so
            //   a constant 450ms still reads as prompt. Recorded in design D1
            //   and in the ui-components delta.
            //   The sub-threshold RETURN path could never be velocity-scaled
            //   anyway: `clearSwipeRelease` (`:133-137`) nulls the scalar and
            //   strips `data-ending-style` before the snap-back runs.
          />
          {/* Positioning container only: `items-end` is what anchors the sheet
              to the bottom edge, so the scroll container must stay on the Popup. */}
          <Drawer.Viewport
            data-slot="bottom-sheet-viewport"
            className="fixed inset-0 z-50 flex items-end justify-center"
          >
            <Drawer.Popup
              ref={popupRef}
              data-slot="bottom-sheet"
              // Focus the sheet itself, never its first field — otherwise the
              // URL field is focused on open and pops the software keyboard
              // over it. `popupRef` is also `DrawerPopup`'s own default
              // (`DrawerPopup.mjs:276`); kept explicit so the behavior survives
              // a change to that default.
              initialFocus={popupRef}
              className={cn(
                "max-h-[85dvh] w-full overflow-y-auto overscroll-contain rounded-t-[28px] bg-popover pt-2 pb-[max(2rem,env(safe-area-inset-bottom))] text-sm text-popover-foreground shadow-2xl outline-none focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover touch-auto [transform:translateY(var(--drawer-swipe-movement-y,0px))] transition-transform duration-(--duration-sheet) ease-(--ease-drawer) data-swiping:select-none data-starting-style:[transform:translateY(100%)] data-ending-style:[transform:translateY(100%)]",
                className,
              )}
              // ^ `data-starting-style:[transform:translateY(100%)]` is a real
              //   off-screen entrance, replacing the old 96px slide. There is
              //   deliberately NO `data-ending-style` duration override: see the
              //   Backdrop note above for why the exit is a constant
              //   `--duration-sheet` on every close path.
              //   `touch-auto` is a documented no-op rather than a mechanism —
              //   `touch-action: auto` is the property's initial value, this is a
              //   `div[role="dialog"]` so the base layer's `touch-action:
              //   manipulation` rule does not reach it, and Base UI only sets
              //   `touch-action` inline on `Drawer.SwipeArea`, which this
              //   component deliberately does not use. It is written down so that
              //   nobody "fixes" it to `none`, which WOULD break the gesture:
              //   Base UI drives the drag itself and needs the browser to keep
              //   delivering pointer moves.
              //   No zero-length swiping transition on the popup: Base UI sets
              //   `transition: none` inline while swiping, which beats any class,
              //   and its own example omits it here.
              {...ariaProps}
            >
              {/* Drag handle. A direct child of Popup and a SIBLING of
                  `Drawer.Content`, as in Base UI's own example: inside Content
                  it would be excluded from mouse-swipe initiation (Content
                  stamps `data-drawer-content`, which the Viewport's
                  `onPointerDown` returns early for — DrawerViewport.mjs:666
                  with `isDrawerContentTarget` at :770) and a mouse user could
                 not drag it at all. The whole popup is draggable, so this is a
                 hint rather than the only grip; the `after:` overlay widens the
                 hit area to the 44px minimum.

                 KNOWN TRADEOFF: the pill sits 8px above `Drawer.Content` (the
                 Popup's `pt-2` plus `mb-2` here), so a 44px overlay centred on
                 it bleeds about 12px down into Content. `DrawerViewport`
                 resolves the pointer target with `getElementAtPoint`, finds the
                 handle rather than `[data-drawer-content]`, and starts a MOUSE
                 drag there — so that top band (the heading's upper half) is not
                 mouse-selectable, unlike the rest of the sheet. Containing the
                 overlay fully would need ~20px of chrome above and below a 4px
                 pill, a visible design change bought with a band of heading
                 text. The touch target wins; recorded so the choice reads as
                 deliberate rather than as an oversight. */}
              <div
                aria-hidden="true"
                data-slot="bottom-sheet-handle"
                className="relative mx-auto mb-2 h-1 w-9 rounded-full bg-muted-foreground/40 after:absolute after:top-1/2 after:left-1/2 after:size-11 after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']"
              />
              {/* Children go inside `Drawer.Content`, not directly in `Popup`.
                  Content stamps `data-drawer-content`, which excludes this
                  subtree from *mouse*-swipe initiation — so selecting the
                  pasted URL with a mouse selects text instead of dragging the
                  sheet. Touch is unaffected: the same handler returns early for
                  `pointerType === 'touch'` and touch dragging is handled
                  separately. Consumers whose fields need long-press selection
                  / system paste menus (the submit form) opt their subtree out
                  of touch swipe with `data-base-ui-swipe-ignore` — see
                  `SubmitSheet`; the drag handle stays the swipe target. */}
              <Drawer.Content data-slot="bottom-sheet-content">
                {showCloseButton && (
                  // Base UI requires a Close inside a modal popup so touch
                  // screen readers can escape it: there is no Escape key on a
                  // phone and a scrim tap is not discoverable by swipe.
                  // tabIndex={-1} keeps it out of the tab order (a keyboard user
                  // would otherwise land on an invisible stop) while leaving it
                  // reachable by screen-reader navigation.
                  <Drawer.Close data-slot="bottom-sheet-close" tabIndex={-1} className="sr-only">
                    {t.common.close}
                  </Drawer.Close>
                )}
                {children}
              </Drawer.Content>
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.VirtualKeyboardProvider>
    </Drawer.Root>
  );
}
