## Why

The app's entire UI is built on a single hand-rolled primitive module (`src/app/components/ui.tsx`: `Button`, `Dialog`, `Field`, `inputClass`, `Badge`, `ErrorText`). These primitives are visually and behaviorally inconsistent, lack accessibility guarantees (the `Dialog` is a plain positioned `<div>` with no focus trap, no Escape-to-close, no `aria` wiring), and must be re-styled by hand every time a screen is added or changed. Adopting shadcn/ui gives us accessible, composable, theme-token-driven components on top of accessible headless primitives (React Aria Components), so the admin and customer screens get a coherent design system and correct keyboard/screen-reader behavior without inventing it ourselves.

## What Changes

- **Rework the manual attempt's foundation**: the working tree holds an uncommitted Radix-based attempt whose screens are the behavior baseline (post-`simplify-share-links`). Snapshot it with a first commit, then delete the hand-authored foundation (`ui/*`, `cn()` util, `components.json`, hand-added CSS tokens) and uninstall the Radix deps. Nothing is restored from the git index — it predates `simplify-share-links`.
- **Install the shadcn/ui foundation via the shadcn CLI with a design-system preset**: run `pnpm dlx shadcn@latest init --preset b1Hxdo0a80 --base aria --template start --pointer`. The CLI initializes the existing TanStack Start app (fallback: plain `init` without `--template` — not `shadcn apply`, which cannot select the aria base; see design), installs the styling stack (React Aria Components, `class-variance-authority`, `clsx`, `tailwind-merge`, `@tabler/icons-react` per the preset's icon library, the `shadcn` utility-css package), writes `components.json`, creates the `cn()` util, verifies/adjusts the already-present `@/*` alias, and applies the preset's theme tokens (neutral palette, Inter/Figtree fonts, radius) to the existing Tailwind v4 CSS. Buttons get pointer cursors (`--pointer`).
- **Standardize the package manager on pnpm**: the shadcn CLI flow runs via `pnpm dlx`; `package-lock.json` is replaced by `pnpm-lock.yaml` and docs switch to `pnpm` commands.
- **Introduce shadcn/ui components** under `src/app/components/ui/` via `pnpm dlx shadcn@latest add`, from the React Aria registry (`--base aria`): `button`, `dialog`, `input` (the aria registry may name it `text-field`), `label`, `badge`, `checkbox`, plus a native `select` and form-field helpers, matching the full set of primitives currently in use.
- **Bring all four screens under the shared components** — the screens currently consume the hand-authored Radix-attempt components (`@/components/ui/*`); swap them in place to the CLI-installed React Aria components, preserving current (post-`simplify-share-links`) behavior: dialog open/close, form fields, error text, badges, selects, checkbox, and the two `asChild` link-buttons becoming real anchors carrying button variant styles. Includes replacing literal `slate-*` utilities with preset token utilities across the screens + landing + 404 pages.
- **Keep the legacy module gone**: `src/app/components/ui.tsx` was already deleted by the attempt; verify nothing references it (and that no assign/delete-era UI the applied specs forbid is reintroduced).
- **Behavior preservation**: the target is the **current app behavior** (including the attempt's Escape/outside-click dismissible dialogs) — a component-library swap with intentional, user-visible accessibility improvements over the legacy era (dialog overlay, focus management, pointer cursors). Visual styling moves to the design system encoded in preset `b1Hxdo0a80` (decoded: neutral theme, rhea style, Tabler icons, Inter/Figtree fonts), which is close to the existing look. **BREAKING** only for internal imports of the hand-authored attempt components.

## Capabilities

### New Capabilities

- `ui-components`: the design-system foundation for the app — shadcn/ui setup (theme tokens, `cn()` util, path aliases), the canonical set of reusable components (Button, Dialog, Input, Label, Badge, Checkbox, NativeSelect, form field/error helpers), their accessibility and styling contracts, and the requirement that all screens consume these shared components rather than ad-hoc primitives.

### Modified Capabilities

<!-- No existing behavioral spec changes: this swap preserves user-facing behavior. -->

- (none)

## Impact

- **Dependencies**: installed by the shadcn CLI during `init` — React Aria Components (`react-aria-components`), `class-variance-authority`, `clsx`, `tailwind-merge`, `@tabler/icons-react`, the `shadcn` utility-css package, plus the preset's fonts. No changes to the Worker/runtime backend, D1, KV, or API surface.
- **Code**: the hand-authored `src/app/components/ui/*` + `src/app/lib/utils.ts` are replaced by CLI-generated equivalents (plus hand-authored `NativeSelect`/field helpers); new `components.json` at repo root (written by `init`); `src/app/index.css` gains the preset's theme tokens; call sites in `AdminApp.tsx`, `DashboardPage.tsx`, `LoginPage.tsx`, `SignOutButton.tsx` adapted to the aria component APIs; `tsconfig.json`/Vite path alias for `@/*` verified.
- **Tooling**: repo switches from npm to pnpm (`package-lock.json` → `pnpm-lock.yaml`; docs use `pnpm run` scripts; new `pnpm-workspace.yaml` with `allowBuilds` replaces the `allowScripts` approvals pnpm ignores; `deploy` script updated).
- **Compatibility**: TanStack React Start renders these components on both server and client; all chosen shadcn components are client-safe React Aria wrappers compatible with React 19 and Tailwind v4.
- **Testing**: existing Vitest coverage is backend-focused; this change adds no new behavioral surface to test beyond a smoke check that screens render with the new components.
