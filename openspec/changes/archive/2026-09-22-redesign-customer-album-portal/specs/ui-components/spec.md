# UI Components (Delta Spec)

Adds the Material Design 3 theme layer and the M3 components the album portal needs, on top of the existing shadcn/ui foundation, and updates the screen-consumption requirement for the replaced customer dashboard.

## MODIFIED Requirements

### Requirement: Screens consume shared components only

All screens — `AdminApp.tsx`, the album list page (successor to `DashboardPage.tsx`), the album detail page, `LoginPage.tsx`, and `SignOutButton.tsx` — SHALL consume the shared components from `src/app/components/ui/` rather than ad-hoc primitives or legacy modules (the new M3 wrapper components built on those primitives — GroupedCardList, FAB, BottomSheet — are part of the shared set), and SHALL preserve their current user-facing behavior — including not reintroducing assign/delete-era UI the applied link-management spec forbids — with one deliberate exception recorded in the `album-portal` and `customer-portal` deltas: the customer dashboard is replaced by the album-centric album list and detail pages (including removal of the header-bar customer sign-out, whose placement is deferred; accepted v1 regression: customers have no sign-out control). The legacy module `src/app/components/ui.tsx` SHALL remain absent.

#### Scenario: No legacy imports remain

- **WHEN** the migration is complete
- **THEN** `src/app/components/ui.tsx` no longer exists and no import specifier resolves to that legacy file (imports from the new `src/app/components/ui/` directory, such as `./ui/button`, are expected and fine)

#### Scenario: New customer screens use shared components

- **WHEN** the album list and album detail screens render
- **THEN** they compose the shared `src/app/components/ui/` primitives (and the M3 wrappers built on them) rather than ad-hoc primitives

## ADDED Requirements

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
