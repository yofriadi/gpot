# Purpose

Design-system foundation and canonical shared components built on Base UI and Tailwind CSS tokens.

## Requirements

### Requirement: shadcn/ui foundation

The app SHALL provide a shadcn/ui foundation installed by the shadcn CLI using the design-system preset `b1Hxdo0a80`. `components.json` SHALL declare the aria component base regardless of the invocation path taken. The prescribed invocation is `pnpm dlx shadcn@latest init --preset b1Hxdo0a80 --base aria --template start --pointer`; `--template start` MAY be omitted if it conflicts with the existing app's layout, provided the following outcomes hold: a `components.json` configuration declaring the aria base; a `cn()` class-merge utility (combining `clsx` and `tailwind-merge`) at `src/app/lib/utils.ts`; an `@/*` path alias resolving to `src/app/*` configured in both `tsconfig.json` and the Vite config; and the preset's theme tokens (colors, fonts, radius) defined as CSS variables in the existing Tailwind v4 stylesheet (`src/app/index.css`) registered via `@theme`. Buttons SHALL render with a pointer cursor (`--pointer`).

#### Scenario: `cn()` merges and dedupes classes

- **WHEN** `cn()` is called with conditional and conflicting Tailwind classes
- **THEN** falsy values are dropped and conflicting utilities are resolved by `tailwind-merge` (last one wins)

#### Scenario: Path alias resolves for typecheck and build

- **WHEN** a module imports from `@/components/ui/button` or `@/lib/utils`
- **THEN** both `tsc --noEmit` and `vite build` resolve the import without error

#### Scenario: Theme tokens available as utilities

- **WHEN** a component uses token utilities such as `bg-primary`, `text-destructive`, or `border-border`
- **THEN** the utilities resolve to the preset `b1Hxdo0a80` theme CSS variables defined in `src/app/index.css`

### Requirement: Canonical shared component set

The app SHALL provide a canonical set of reusable components under `src/app/components/ui/` covering every primitive currently in use: `button`, `dialog`, `input`, `label`, `badge`, and a native `select`, plus a form-field/error convention (re-created as `Field`/`FieldError`/`NativeSelect`, superseding both the attempt's hand-authored versions and the legacy-era `Field`/`inputClass`/`ErrorText`). Each component SHALL be a thin wrapper around a Base UI primitive (where one exists — `label` is a plain `<label>` and `NativeSelect` a plain `<select>`, neither of which needs one) styled with `class-variance-authority` variants and composed via `cn()`, and SHALL accept a consumer `className` that merges with its own classes.

#### Scenario: Button variants and sizes

- **WHEN** a `Button` is rendered with a `variant` (`default`, `destructive`, `outline`, `ghost`) and/or `size`
- **THEN** the corresponding CVA styles are applied and `disabled` state renders with reduced opacity

#### Scenario: Link styled as a button behaves as a real link

- **WHEN** a link (a plain `<a href="...">` or router `Link`) carries the button's variant styles
- **THEN** the button styles are applied to the anchor so middle-click, open-in-new-tab, and keyboard navigation behave as a real link

#### Scenario: Input replaces the shared class string

- **WHEN** a screen renders an `Input`
- **THEN** the input receives the canonical styling from the component (no shared `inputClass` string is used)

#### Scenario: Label associated with control

- **WHEN** a `Label` is rendered with `htmlFor` matching a control's `id`
- **THEN** activating the label focuses the associated control

#### Scenario: Field and error convention

- **WHEN** a form field renders its label, control, and an error message
- **THEN** the error is shown in destructive styling, is associated with the control via `aria-describedby` (the `Field` helper exposes the error id and invalid state to its control via context; the error element keeps its `role="alert"` announcement), and renders nothing when the error is empty

#### Scenario: Badge limited to non-destructive variants

- **WHEN** a `Badge` is rendered
- **THEN** it uses one of the `default`, `secondary`, or `outline` variants; no `destructive` Badge variant exists

#### Scenario: Selects consume shared components

- **WHEN** the admin screens render the filter selects
- **THEN** they use the shared `NativeSelect` component — no raw `<select>` with ad-hoc classes remains. (The "Show cancelled" checkbox is gone entirely — see the next scenario.)

#### Scenario: Cancelled sources always visible (deliberate divergence from the applied link-management spec)

- **WHEN** the admin opens the default link list
- **THEN** links with status `cancelled` ARE shown alongside active ones — cancelled sources retire in-place rather than being hidden unless explicitly filtered. This intentionally diverges from the applied `link-management` spec's "Cancelled hidden by default" scenario; that spec will be updated in a follow-up change.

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

### Requirement: Screens consume shared components only

All screens — `AdminApp.tsx`, the album list page (successor to `DashboardPage.tsx`), the album detail page, `LoginPage.tsx`, and `SignOutButton.tsx` — SHALL consume the shared components from `src/app/components/ui/` rather than ad-hoc primitives or legacy modules (the new M3 wrapper components built on those primitives — GroupedCardList, FAB, BottomSheet — are part of the shared set), and SHALL preserve their current user-facing behavior — including not reintroducing assign/delete-era UI the applied link-management spec forbids — with one deliberate exception recorded in the `album-portal` and `customer-portal` deltas: the customer dashboard is replaced by the album-centric album list and detail pages (including removal of the header-bar customer sign-out, whose placement is deferred; accepted v1 regression: customers have no sign-out control). The legacy module `src/app/components/ui.tsx` SHALL remain absent.

#### Scenario: No legacy imports remain

- **WHEN** the migration is complete
- **THEN** `src/app/components/ui.tsx` no longer exists and no import specifier resolves to that legacy file (imports from the new `src/app/components/ui/` directory, such as `./ui/button`, are expected and fine)

#### Scenario: New customer screens use shared components

- **WHEN** the album list and album detail screens render
- **THEN** they compose the shared `src/app/components/ui/` primitives (and the M3 wrappers built on them) rather than ad-hoc primitives

### Requirement: Material Design 3 theme tokens

The app SHALL define its theme color tokens from the material-shadcn static registry output (build-time OKLCH CSS variables for light and `.dark` palettes) applied in `src/app/index.css`, layered over the existing shadcn token structure without adding runtime JavaScript. The seed color SHALL be a warm Google-Photos-flavored tone (not the M3 default purple). Dark mode SHALL follow the system preference via a `prefers-color-scheme` media-query dark variant (pure CSS, zero runtime JS — the repo's class-based `.dark` variant is replaced since nothing applies the class); no manual toggle is provided. The M3 theme MUST keep the existing shadcn token names (`--background`, `--primary`, `--card`, `--muted`, etc.) so all installed shadcn primitives adopt the palette without component changes.

#### Scenario: Tokens swap without component changes

- **WHEN** the material-shadcn registry CSS replaces the token definitions in `src/app/index.css`
- **THEN** existing shadcn primitives (button, dialog, badge, input) render in the M3 palette with zero component-level edits

#### Scenario: Dark mode follows system

- **WHEN** the user's OS is set to dark mode
- **THEN** the `.dark` token palette applies automatically without any in-app toggle

### Requirement: M3 grouped card list

The component set SHALL include a grouped card list in which cards within a group form a contiguous stack with M3 adaptive corner radii: first card large-rounded top corners, last card large-rounded bottom corners, middle cards minimal radius, and a single-card group fully rounded. The group SHALL support a status surface variant per card mapped to M3 tonal roles (neutral surface, tertiary container, secondary container, muted error-toned surface).

#### Scenario: Radii adapt to position

- **WHEN** a group renders one, two, or more cards
- **THEN** corner radii follow the first/last/middle/single rule without consumer-side conditional classes

#### Scenario: Status surface variants

- **WHEN** a card is rendered with a status surface variant
- **THEN** its background uses the corresponding M3 tonal role while text remains readable (appropriate on-color)

### Requirement: M3 FAB and modal bottom sheet

The component set SHALL include a floating action button (72dp, squircle shape, centered icon) for bottom-right docked primary actions, and a modal bottom sheet component (rounded top corners, centered drag handle, dimmed scrim) built on the Base UI primitives the repo already wraps, suitable for containing the album submission form. The sheet's gesture behavior — swipe-to-dismiss, 1:1 drag tracking, backdrop fade, and the split between the positioning container and the scroller — is specified by the "Draggable bottom sheet" requirement in the `add-fluid-mobile-motion` change (Base UI `Drawer`), which supersedes the `Dialog`-based restyling described here.

#### Scenario: FAB opens the sheet

- **WHEN** a consumer renders the FAB and it is activated
- **THEN** the bottom sheet opens with scrim, drag handle, and rounded top corners, and focus moves into the sheet

### Requirement: Independently scrollable region for constrained layouts

The component set SHALL provide an independently scrollable region (a styled fixed-height `overflow-y-auto` container) for content that must scroll within a fixed-height page (used by the album detail price breakdown). The implementation MUST NOT add a runtime component-library dependency (the repo is react-aria-only; the radix-based shadcn `scroll-area` package is deliberately not installed).

#### Scenario: Independent scroll region

- **WHEN** content inside the scroll region exceeds its constrained height
- **THEN** the region scrolls internally while surrounding layout stays fixed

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
