# UI Components (Delta Spec)

Moves the bottom sheet from `Dialog` primitives to Base UI `Drawer` primitives, and adds three requirements the motion work depends on: a single motion token foundation, the draggable sheet's behavior, and the mobile platform baseline.

## MODIFIED Requirements

### Requirement: Accessible dialogs

Dialogs SHALL be built on Base UI (`Dialog.Root`/`Portal`/`Backdrop`/`Popup`) and SHALL provide correct accessibility behavior: focus is trapped within the dialog while open, pressing Escape or clicking outside the dialog closes it, the dialog exposes `role="dialog"`, and focus returns to the previously-focused element on close (the app's dialogs are conditionally mounted without a trigger). Modality is conveyed by `aria-hidden` on outside content plus focus guards and a document scroll lock; Base UI does not emit `aria-modal`. `aria-labelledby`/`aria-describedby` are generated from `Dialog.Title`/`Dialog.Description`; an explicit value passed to the dialog wrapper overrides the generated id on the `role="dialog"` element, and the wrapper SHALL omit undefined aria props rather than pass them through, because Base UI's prop merge assigns unconditionally and an explicit `undefined` would erase the generated id and leave the dialog without an accessible name. A dialog rendered inside another dialog's subtree SHALL keep its own scrim: `Dialog.Backdrop` is skipped for nested roots unless `forceRender` is set, and outside-press dismissal only fires on the dialog's own backdrop element. Dialogs SHALL remain controlled via an open-state prop (`open`) and an `onOpenChange` callback. The close control SHALL use an icon from the preset's icon library (Tabler) rather than a text character.

The bottom sheet is no longer a restyled `Dialog`: it is built on Base UI `Drawer` primitives and is specified by the "Draggable bottom sheet" requirement below. It retains every accessibility behavior listed in this requirement — focus trap, Escape and outside-press dismissal, `role="dialog"`, focus restore, `aria-hidden` on outside content with focus guards and a document scroll lock, the omit-undefined-aria-props rule, controlled `open`/`onOpenChange` — with swipe-down added as a further dismissal route reported through `onOpenChange` with reason `swipe`.

#### Scenario: Escape closes dialog

- **WHEN** a dialog is open and the user presses Escape
- **THEN** the dialog closes via `onOpenChange(false)` and focus returns to the previously-focused element

#### Scenario: Focus is trapped

- **WHEN** a dialog is open and the user tabs repeatedly
- **THEN** focus cycles within the dialog and does not move to background content

#### Scenario: Bottom sheet keeps dialog accessibility

- **WHEN** the bottom sheet is open and the user presses Escape, taps the scrim, or swipes the sheet down
- **THEN** the sheet closes through the same `onOpenChange(false)` path in all three cases, focus returns to the element that opened it, and background content was inert while the sheet was open

## ADDED Requirements

### Requirement: Motion foundation tokens

The app SHALL define exactly one set of motion tokens in `src/app/index.css`, registered in the existing `@theme` block so they resolve to Tailwind utilities: an `--ease-out`, an `--ease-in-out`, and an `--ease-drawer` curve, plus a duration scale covering micro-feedback, overlays, press feedback, sheet movement and page transitions. Every animation and transition in `src/app` SHALL take both its easing and its duration from these tokens: no literal `cubic-bezier()` values outside the token definitions, no bare duration literals such as `duration-200`, no reliance on `tw-animate-css`'s default `ease`, and no reliance on Tailwind's own `--default-transition-duration` / `--default-transition-timing-function` for a `transition-*` utility that declares neither. An explicit `duration-0` that suppresses a transition while a direct-manipulation gesture is active is not a duration choice and is permitted. The retained `animate-pulse` utility is the sole off-scale exception, at both of its call sites — the backup status loop (`AlbumDetailPage`) and the loading-state illustration (`state-view.tsx`): its 2s duration and curve come from Tailwind's default theme rather than these tokens, and the reduced-motion policy suppresses it outright rather than shortening it. The status loop is kept because it is the only signal that a backup is still in progress; the loading illustration is kept because it is a pre-existing affordance whose state is already carried by text and `role="status"`. No component SHALL use `transition-all`; transitioned properties SHALL be named. UI motion SHALL stay at or under 500ms, with press feedback between 100ms and 160ms.

The app SHALL honor `prefers-reduced-motion: reduce` through a single policy at the token/base layer: transform-based movement (slides, scales, container transforms) is replaced by short opacity cross-fades or removed, while color and opacity changes that aid comprehension are kept. Direct-manipulation input (dragging the sheet) remains enabled under reduced motion; only its release animation is shortened.

#### Scenario: Tokens generate utilities

- **WHEN** a component uses an easing utility backed by `--ease-drawer`, or a duration from the scale
- **THEN** it resolves through the `@theme` registration in `src/app/index.css` with no literal curve or duration in the component

#### Scenario: No transition-all remains

- **WHEN** the shared component set is searched for `transition-all`
- **THEN** there are no matches, and each component names the properties it transitions

#### Scenario: Reduced motion degrades instead of disappearing

- **WHEN** the OS has "Reduce motion" enabled and the user opens the bottom sheet or navigates between album list and detail
- **THEN** no large translate or scale animation plays, feedback is still visible as an opacity change, and the sheet can still be dragged to dismiss

### Requirement: Draggable bottom sheet

The bottom sheet component SHALL be built on Base UI `Drawer` primitives (`Root`, `Portal`, `Backdrop`, `Viewport`, `Popup`, `Content`) and SHALL support swipe-to-dismiss in the down direction. The `Viewport` SHALL be the fixed positioning container that anchors the sheet to the bottom edge; the `Popup` SHALL carry both the drag transform and the sheet's own scrolling. While dragging, the sheet SHALL track the pointer without lag or easing, and the backdrop opacity SHALL decrease in proportion to the drag. On release, the sheet SHALL close when the gesture's distance or velocity passes the dismissal threshold and SHALL otherwise return to its open position. The dismissal duration SHALL be constant across close paths, so that the backdrop fades out in step with the sheet: Base UI exposes the release-velocity scalar (`--drawer-swipe-strength`) on the `Popup` only and pins it to `1` on the `Backdrop`, and the two are siblings, so no stylesheet can velocity-scale both. Scaling one and not the other desynchronises the scrim, which is the worse defect — a flick therefore does NOT settle faster than a slow drag.

The sheet SHALL keep its existing consumer API: controlled `open`, an `onOpenChange` callback, `aria-label`/`aria-labelledby`/`aria-describedby`, an `isDismissable` flag, and `children`. It SHALL present the M3 treatment already specified — rounded top corners, a centered drag-handle pill, a dimmed scrim — and SHALL pad its bottom by at least `env(safe-area-inset-bottom)`. The handle SHALL be a real drag affordance rather than decoration.

The component SHALL itself place `Drawer.VirtualKeyboardProvider` between `Root` and `Portal`, so that it is an ancestor of the `Viewport` that consumes it, and consumers SHALL NOT have to supply it; a provider mounted inside the popup has no effect. The component MUST NOT add a runtime dependency, and MUST NOT use `Drawer.Provider`, `Drawer.Indent`, or `Drawer.IndentBackground` (the app-shell push-back effect is out of scope).

#### Scenario: Drag down dismisses

- **WHEN** the sheet is open and the user drags it down past the dismissal threshold, or flicks it down quickly
- **THEN** the sheet follows the finger during the drag, then animates out through `onOpenChange(false)`, and the backdrop fades out in step

#### Scenario: Short drag returns

- **WHEN** the user drags the sheet a short distance down and releases slowly
- **THEN** the sheet returns to its open position instead of closing, and no `onOpenChange` fires

#### Scenario: Backdrop tracks the drag

- **WHEN** the sheet is dragged partway down
- **THEN** the backdrop is partially transparent in proportion to the drag distance, not held at its open opacity until release

#### Scenario: Scrolling inside the sheet does not dismiss it

- **WHEN** the sheet's content is scrollable, is not at the top, and the user swipes down inside it
- **THEN** the content scrolls and the sheet does not move; once the content reaches its top, a further downward swipe drags the sheet

#### Scenario: Keyboard keeps the focused field visible

- **WHEN** a form field inside the sheet is focused on a phone and the software keyboard opens
- **THEN** the field remains visible and reachable, and the sheet does not jump or clip its bottom padding

#### Scenario: Long content scrolls without losing the bottom anchor

- **WHEN** sheet content exceeds the sheet's maximum height
- **THEN** the content scrolls inside the sheet, the sheet stays anchored to the bottom edge, and dragging down from a scrolled-to-top position still drags the sheet

### Requirement: Mobile platform baseline

The app SHALL configure the platform layer that determines whether it reads as an installed app: the viewport meta SHALL include `viewport-fit=cover` and `interactive-widget=resizes-content`; the document head SHALL declare `color-scheme` and a `theme-color` whose value follows the active color scheme — as a single element, because the router's head pipeline dedupes meta tags by `name` and silently drops a second `theme-color`; the base layer SHALL set `-webkit-tap-highlight-color: transparent`, `-webkit-text-size-adjust: 100%`, `overscroll-behavior-y: none` on the document — the vertical axis only, because the two-axis shorthand would also suppress the browser's own horizontal swipe-back gesture, which the album-portal spec requires to keep working — and `touch-action: manipulation` on interactive elements; and controls (not body text) SHALL be `user-select: none`. Because `viewport-fit=cover` is document-level while only the album portal manages its own insets, every other page SHALL compensate with a bottom safe-area padding so its content is not pushed under the home indicator.

Layouts with bottom-fixed UI SHALL use dynamic viewport units (`dvh`) rather than `vh`, and bottom-docked elements SHALL offset by `env(safe-area-inset-bottom)` so they clear the home indicator. Zoom SHALL NOT be disabled (`user-scalable=no` / `maximum-scale=1` are forbidden); input font size SHALL remain at least 16px on coarse pointers instead. Touch detection SHALL use capability media queries, never user-agent sniffing.

#### Scenario: Browser chrome matches the surface

- **WHEN** the customer opens the app with the OS in light mode and then in dark mode
- **THEN** the browser chrome takes the corresponding surface color, and exactly one `theme-color` element is present in the document head

#### Scenario: Safe-area insets resolve

- **WHEN** the app runs on a phone with a notch or home indicator
- **THEN** `env(safe-area-inset-*)` returns non-zero values and the sheet's bottom padding and the FAB's bottom offset clear the indicator

#### Scenario: No tap flash or tap delay

- **WHEN** the user taps a card, button, or the FAB
- **THEN** no browser tap highlight paints over the element and the press response is immediate, with feedback coming from the component's own `:active` state

#### Scenario: Pull-to-refresh does not interrupt the app

- **WHEN** the user scrolls past the top of the album list, or drags the open sheet
- **THEN** the browser's pull-to-refresh does not trigger and the document behind an inner scroller does not move

#### Scenario: Bottom-docked UI tracks the visible viewport

- **WHEN** the browser chrome collapses or expands while the album list is open
- **THEN** the FAB and the page's bottom padding stay clear of the browser chrome instead of being overlapped by it
