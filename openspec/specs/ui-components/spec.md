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

Dialogs SHALL be built on Base UI (`Dialog.Root`/`Portal`/`Backdrop`/`Popup`, the bottom sheet being the same primitives restyled as a bottom-pinned panel) and SHALL provide correct accessibility behavior: focus is trapped within the dialog while open, pressing Escape or clicking outside the dialog closes it, the dialog exposes `role="dialog"`, and focus returns to the previously-focused element on close (the app's dialogs are conditionally mounted without a trigger). Modality is conveyed by `aria-hidden` on outside content plus focus guards and a document scroll lock; Base UI does not emit `aria-modal`. `aria-labelledby`/`aria-describedby` are generated from `Dialog.Title`/`Dialog.Description`; an explicit value passed to the dialog wrapper overrides the generated id on the `role="dialog"` element, and the wrapper SHALL omit undefined aria props rather than pass them through, because Base UI's prop merge assigns unconditionally and an explicit `undefined` would erase the generated id and leave the dialog without an accessible name. A dialog rendered inside another dialog's subtree SHALL keep its own scrim: `Dialog.Backdrop` is skipped for nested roots unless `forceRender` is set, and outside-press dismissal only fires on the dialog's own backdrop element. Dialogs SHALL remain controlled via an open-state prop (`open`) and an `onOpenChange` callback. The close control SHALL use an icon from the preset's icon library (Tabler) rather than a text character.

#### Scenario: Escape closes dialog

- **WHEN** a dialog is open and the user presses Escape
- **THEN** the dialog closes via `onOpenChange(false)` and focus returns to the previously-focused element

#### Scenario: Focus is trapped

- **WHEN** a dialog is open and the user tabs repeatedly
- **THEN** focus cycles within the dialog and does not move to background content

### Requirement: Screens consume shared components only

All screens — `AdminApp.tsx`, `DashboardPage.tsx`, `LoginPage.tsx`, and `SignOutButton.tsx` — SHALL consume the shared components from `src/app/components/ui/` rather than ad-hoc or legacy primitives, and SHALL preserve their current (post-`simplify-share-links`) user-facing behavior — including not reintroducing assign/delete-era UI the applied link-management spec forbids. The legacy module `src/app/components/ui.tsx` SHALL remain absent.

#### Scenario: No legacy imports remain

- **WHEN** the migration is complete
- **THEN** `src/app/components/ui.tsx` no longer exists and no import specifier resolves to that legacy file (imports from the new `src/app/components/ui/` directory, such as `./ui/button`, are expected and fine)

#### Scenario: Behavior preserved across migration

- **WHEN** an admin or customer uses the migrated screens
- **THEN** all existing workflows (sign-in, link management, dialogs, forms, badges, error display) behave as before the migration — with one deliberate exception: cancelled sources are now always visible in the admin link list (the "Show cancelled" filter was removed; see the "Cancelled sources always visible" scenario above). This divergence from the applied `link-management` spec is recorded here and will be reconciled in a follow-up spec change.
