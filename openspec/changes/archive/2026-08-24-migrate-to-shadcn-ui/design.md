## Context

The app's UI was built on a single hand-rolled primitive module, `src/app/components/ui.tsx` (`Button`, `Dialog`, `Field`, `inputClass`, `Badge`, `ErrorText`), since replaced by an uncommitted **manual Radix-based attempt** that lives in the working tree: shadcn-style components under `src/app/components/ui/*`, consumed by all four screens (`AdminApp.tsx`, `DashboardPage.tsx`, `LoginPage.tsx`, `SignOutButton.tsx`). **Repo-state note:** the behavior-preservation target is the **current worktree** — post-`simplify-share-links` (archived change; applied specs forbid assign/delete) and TanStack-Start-routed. The git **index predates `simplify-share-links`** (it still carries assign/delete-era UI) and is **not** a restore source. Tasks §1 reworks the attempt's foundation in place. The stack is **TanStack React Start** (SSR + client) on **Cloudflare Workers**, **React 19**, **Tailwind CSS v4** (via `@tailwindcss/vite`), and TypeScript. The existing look is slate-based with `rounded-lg`/`rounded-xl` surfaces.

The current primitives have real shortcomings that motivate the swap:

- `Dialog` is a plain fixed-position `<div>`: no focus trap, no Escape-to-close, no outside-click dismissal, no `role="dialog"`/`aria-modal`, no focus return. Keyboard and screen-reader behavior is incorrect.
- Styling is hand-assembled string concatenation with no variant system and no shared theme tokens — every new screen re-derives the same Tailwind strings.
- There is no icon set; the dialog close button is a literal `✕` character.

The proposal (see `proposal.md`) adopts **shadcn/ui** — copy-in components styled with Tailwind and driven by CSS-variable theme tokens, merged via `cn()` — installed and configured by the **shadcn CLI** with a design-system preset: `pnpm dlx shadcn@latest init --preset b1Hxdo0a80 --base aria --template start --pointer`. `--base aria` builds the components on **React Aria Components**, `--template start` targets TanStack Start, and `--pointer` enables pointer cursors on buttons. The preset decodes (`shadcn preset decode b1Hxdo0a80`) to style `rhea`, neutral base/theme, **Tabler** icon library, Inter + Figtree fonts, default radius. This is a component-library swap with **no user-facing workflow changes**; the preset's neutral design system is chosen to stay visually close to the current slate-based UI.

## Goals / Non-Goals

**Goals:**

- Stand up the shadcn/ui foundation with the CLI preset command (`pnpm dlx shadcn@latest init --preset b1Hxdo0a80 --base aria --template start --pointer`): `components.json`, the `cn()` util (`clsx` + `tailwind-merge`), the `@/*` path alias, and the preset's theme tokens in the existing Tailwind v4 stylesheet.
- Provide a canonical component set under `src/app/components/ui/` — installed via `pnpm dlx shadcn@latest add` from the React Aria registry — covering everything currently used: `button`, `dialog`, `input`, `label`, `badge`, `checkbox`, a native `select`, and a form field/error convention (replacing `Field`, `inputClass`, `ErrorText`).
- Get accessible-by-default dialogs (focus trap, Escape, outside-click, `aria` wiring, focus return) "for free" via React Aria Components' `Modal`/`Dialog`.
- Swap all four screens from the hand-authored Radix-attempt components to the CLI-installed React Aria components in place, preserving current (post-`simplify-share-links`) behavior; links remain real anchors.
- Keep the visual result close to the existing look by using the design system encoded in preset `b1Hxdo0a80`, so the change reads as a cleanup, not a redesign.
- Keep the legacy `ui.tsx` module absent (the attempt already deleted it) and verify nothing references it.

**Non-Goals:**

- No redesign or rebranding — no new color palette, spacing system, or typography overhaul beyond what the preset `b1Hxdo0a80` design system applies by default.
- No new user-facing features, screens, or workflows; no changes to the Worker backend, D1, KV, routes, or API surface.
- No dark mode toggle in this change (theme tokens are structured to allow it later, but only the light theme is shipped).
- Not adopting the full shadcn catalog — only the components needed to replace current usage. Additional components are added on demand in future changes.
- No component-unit-test framework for the UI (existing tests are backend-focused); verification is a typecheck, lint, build, and a manual render smoke pass.
- The landing page (`src/app/routes/index.tsx`) and the `__root.tsx` `notFoundComponent` get no component migration — but they share the global stylesheet, so the preset's body colors/font/radius apply to them as an accepted side effect; both are included in the token sweep and the visual smoke check.

## Decisions

### D1. Adopt shadcn/ui as copy-in source installed by the CLI, not an npm component package

shadcn/ui components are generated into the repo (`src/app/components/ui/*`) by the shadcn CLI and owned by us, rather than imported from a versioned library.

**Why:** the components must be themeable to match the existing look and composable with TanStack Router's `Link`; owning the source avoids an abstraction/dependency layer and is the canonical shadcn model. It also keeps the bundle free of a monolithic UI package on the Workers runtime.

**Alternative considered:** a batteries-included library (MUI, Chakra, Mantine). Rejected — heavier runtime cost, theming to match the current slate UI is more work, and they bring their own styling engines that fight Tailwind v4.

**Alternative considered:** keep and incrementally improve the hand-rolled `ui.tsx`. Rejected — we'd be re-implementing headless-primitive accessibility (focus trap, aria) by hand, which is precisely the undifferentiated work this change eliminates.

### D2. Component primitives on React Aria Components (`--base aria`), styled with Tailwind v4 + CVA, merged by `cn()`

Each component is a thin wrapper: a React Aria Components primitive (behavior/accessibility) + `class-variance-authority` variants (styling) + `cn()` (`clsx` + `tailwind-merge`) for safe class composition.

**Why:** this is the shadcn architecture and gives accessible behavior (dialog focus management, label association, keyboard interaction) with a typed variant API (`variant`, `size`). `cn()` ensures consumer-supplied `className` overrides merge correctly with Tailwind v4. The React Aria base is selected explicitly by the init command (`--base aria`).

**Dependencies added (by the CLI):** `react-aria-components` (Dialog, Button, TextField/Label primitives), `class-variance-authority`, `clsx`, `tailwind-merge`, `@tabler/icons-react` (the preset's icon library, replacing the `✕` literal), the `shadcn` package (provides `shadcn/tailwind.css`; `shadcn eject` can inline it later), plus the preset's fonts (Inter/Figtree).

### D3. Preserve the link-button pattern by applying button variant styles to links

The current tree renders two link-buttons via Radix's `asChild` (`AdminApp.tsx` "Open in Google Photos"-style share links, `DashboardPage.tsx`) and five `<DialogClose asChild>` close controls. React Aria's `Button` has **no `asChild`/`Slot` mechanism**, so the convention is: a link-like action renders a plain `<a>`/TanStack `Link` carrying the button's exported variant classes (CVA), and dialog close controls become plain buttons calling `onOpenChange(false)`.

**Why:** keeps semantic links and existing navigation behavior. The two link-buttons keep their button styling as anchors with variant classes (no visual downgrade), and the special-cased legacy `ButtonProps | LinkButtonProps` union stays deleted.

### D4. Map legacy primitives to shadcn components one-to-one; replace `Field`/`inputClass`/`ErrorText` with a form-field convention

Mapping (current attempt-era usage → new aria components):

- `Button` (`default`/`outline`/`ghost` already shadcn names) → `ui/button.tsx` from the aria registry; no variant renames needed.
- `Dialog`/`DialogContent`/`DialogHeader`/`DialogTitle` (already controlled `open`/`onOpenChange`) → `ui/dialog.tsx` on React Aria `ModalOverlay`/`Modal`/`Dialog`; adapt prop names to the wrapper (`isOpen`).
- `<DialogClose asChild>` ×5 → plain buttons calling `onOpenChange(false)` (React Aria has no `DialogClose`).
- `<Button asChild><a/></Button>` ×2 → real `<a>` carrying the button's variant classes (D3).
- `Field`/`FieldError`/`NativeSelect` (imports used across screens) → hand-authored `ui/field.tsx` re-creation with aria-compatible wiring; the field helper owns `aria-invalid` and `aria-describedby`→error-id wiring, and label association stays plain HTML (`Label htmlFor` + control `id`).
- `Input`/`Label`/`Badge` → aria registry components (Badge: variants `default`/`secondary`/`outline` only — no `destructive`, user decision).
- Raw `<input type="checkbox">` (`AdminApp` "Show cancelled") → `ui/checkbox.tsx` (via `shadcn add` if the aria registry provides it, else hand-authored on the React Aria `Checkbox` primitive). **Note:** the component ships into the shared set, but its only call site was removed — see D9 (the "Show cancelled" filter is gone; cancelled sources are always listed).

**Why:** the current screens' component surface is small and fully enumerated above, so a one-to-one mapping guarantees no call site is left without a target. Recreating `Field`/`FieldError`/`NativeSelect` as owned files keeps screen imports stable while moving their internals onto the preset's tokens.

### D5. Theme tokens applied by the preset into the existing Tailwind v4 stylesheet

`init` applies the preset's CSS-variable tokens (`--background`, `--foreground`, `--primary`, `--destructive`, `--border`, `--ring`, …, plus fonts and radius from preset `b1Hxdo0a80`) to `src/app/index.css` and registers them with Tailwind v4's `@theme` so utilities like `bg-primary` / `text-destructive` resolve; it also adds the `shadcn/tailwind.css` import for shared utilities. No palette is hand-authored. Decoded, the preset is a neutral gray family — visually close to the current slate look (confirmed in the smoke pass) — and introduces fonts (Inter body / Figtree headings) the app does not use today; how the fonts are delivered (bundled package vs CSS import) is determined by `init` and recorded in task 2.4.

**Why:** Tailwind v4 is already configured through `@tailwindcss/vite`; the preset + CLI path is the supported setup for v4 and keeps styling in one stylesheet. The preset's design system keeps the swap visually conservative. CSS variables keep a future dark mode cheap (Non-Goal now, but no rework later).

### D6. Path alias `@/*` → `src/app/*`, configured in both `tsconfig.json` and Vite

shadcn's `components.json` and generated imports use `@/components/ui` and `@/lib/utils`.

**Why:** the generated components import via the alias by default. The `--template start` path assumes TanStack Start conventions (Tailwind + `@/*` alias) and `init` writes matching aliases into `components.json`; we verify the alias resolves in `tsconfig.json` (for `tsc --noEmit` / editor) **and** `vite.config.ts` (for the bundler), adding it where missing. We map `@/` to `src/app/` so generated files land at `src/app/components/ui` and `src/app/lib/utils.ts`, matching the existing `src/app` layout.

### D7. Manual, file-by-file screen migration after CLI-driven setup

Run `init` with the preset, then `pnpm dlx shadcn@latest add` the needed components (button, dialog, input, label, badge, checkbox) plus the hand-authored `NativeSelect`, and migrate each consuming screen, rather than a big-bang rewrite.

**Why:** the consuming surface is exactly four files, so an explicit per-file migration with a final "no imports of the legacy module" check is low-risk. The tree is intentionally red from task 1.2 until §4 completes (screens import components §3 recreates), so the typecheck/lint/build/test gates run once at §5 — not per file.

### D8. Standardize the package manager on pnpm

The shadcn CLI flow runs via `pnpm dlx`, and the project commits to pnpm: `package-lock.json` is removed during the rework step, `pnpm-lock.yaml` becomes the only lockfile, and README/docs references switch from `npm run` to `pnpm` commands. pnpm v11 does not read the pre-existing `allowScripts` field (a convention pnpm ignores) and blocks unreviewed dependency build scripts by default (`strictDepBuilds`), so the rework migrates the `esbuild`/`workerd` approvals into `allowBuilds` in a new `pnpm-workspace.yaml`, updates the `deploy` script (which invokes `npm run build`), and removes the dead `allowScripts` key.

**Why:** mixing an npm lockfile with pnpm-driven CLI installs produces irreproducible dependency resolution. The preset init runs on pnpm anyway, so standardizing up front avoids mid-migration lockfile drift.

### D9. Always show cancelled sources in the admin link list (deliberate behavior change)

`AdminApp.tsx` hardcodes `includeCancelled = true` and the "Show cancelled" checkbox is removed: cancelled sources stay in the default list, retiring in-place (rendered with an outline/destructive badge, no cancel action once shares exist). This **intentionally diverges** from the applied `link-management` spec (and its in-flight modification in `add-billing-and-metering`), which specifies "The default admin link list SHALL exclude `cancelled` sources unless the filter explicitly includes them" with a "Cancelled hidden by default" scenario.

**Why:** with cancel-as-retire semantics, hiding retired sources hides real registry history — an admin scanning the pipeline sees every source ever shared, which matters now that cancellation (not deletion) is the correction path. A dedicated filter toggle for one status was redundant complexity; the status filter remains the way to narrow the view. The backend API keeps honoring `include_cancelled`/status filters unchanged, so this is purely a client-side presentation choice.

**Consequence:** the applied `link-management` spec must be updated in a follow-up change (requirement text + "Cancelled hidden by default" scenario) to match the shipped behavior; until then, this file is the recorded rationale. The customer-facing rule (cancelled sources never appear in customer feeds) is untouched.

## Risks / Trade-offs

- **[SSR/hydration mismatch on TanStack Start]** → The chosen components are client-safe React Aria wrappers; render them in client components and verify a production `vite build` + a render smoke pass. shadcn's React Aria base supports React 19 and SSR.
- **[Tailwind v4 vs. shadcn setup drift]** → The CLI's preset path generates Tailwind v4-native output (CSS variables + `@theme`, `shadcn/tailwind.css` import, no `tailwind.config.js`). Run `init`/`add` via `pnpm dlx shadcn@latest` so output matches the current registry format, and confirm `@tailwindcss/vite` picks up the tokens.
- **[Visual regression / looking "different"]** → Preset `b1Hxdo0a80` defines the target design system (colors, fonts, radius, pointer cursor); review the four screens side by side. Accept minor, intentional accessibility/styling improvements (focus rings, dialog overlay).
- **[New dependency weight on the Workers bundle]** → React Aria Components + CVA + Tabler icons are modest and tree-shakeable; only the components in use are bundled. Icons are imported individually from `@tabler/icons-react`.
- **[Alias misconfiguration breaking typecheck or build]** → Verify `@/*` in both `tsconfig.json` and Vite after `init`, then run typecheck, lint, and build as the gate.
- **[Behavioral drift in the dialog/controlled state]** → Dialogs remain controlled (`isOpen`/`onOpenChange`); map each existing `onClose` to `onOpenChange(false)` to preserve current open/close semantics.
- **[Lockfile churn during the npm→pnpm switch]** → Remove `package-lock.json`, commit `pnpm-lock.yaml`, migrate `allowScripts` → `allowBuilds` (D8), and gate the switch with `pnpm test` on the workerd runtime so esbuild/workerd build scripts are proven to run.
- **[`init --template start` on an existing app with a nonstandard layout]** → `--template start` scaffolds TanStack Start projects; this app predates that layout (`srcDirectory: "src/app"`, `src/routes` is the Hono API). After `init`, review `git status`: `vite.config.ts` untouched, nothing scaffolded into `src/routes/`. Fallback: plain `init --preset b1Hxdo0a80 --base aria --pointer` (drop only `--template`). Do **not** fall back to `shadcn apply` — it has no `--base` flag and preset codes don't encode the base, so it cannot guarantee the aria base (it resolves the base from `components.json`, or the Base UI default).
- **[Spec divergence: cancelled sources always visible]** → `AdminApp.tsx` intentionally diverges from the applied "Cancelled hidden by default" scenario (see D9). Recorded here as the deliberate decision; follow-up change updates the `link-management` spec. Backend filtering semantics are unchanged, so no API/test impact.
- **[Dialog dismissal discards form input]** → All five dialogs are forms; Escape/outside-click dismissal — the current Radix-default behavior, preserved by this change — can discard half-typed input on an accidental overlay click or keypress. **User decision: keep the current dismissal behavior** (no `isDismissable={false}`); the trade-off is accepted as status quo.
- **[Dialog focus return without a trigger]** → The app's dialogs are conditionally mounted and controlled (`isOpen`/`onOpenChange`, no `DialogTrigger`), so automatic focus return has no stable trigger to restore to — the previous Radix attempt needed hand-rolled `openerRef` handling. Verify focus returns to the previously-focused element in the smoke pass; if React Aria doesn't cover this pattern, carry equivalent handling in the aria dialog wrapper.

## Migration Plan

1. Rework the manual attempt's foundation **in place** (current worktree is the behavior baseline): snapshot everything with a first commit (`git add -A`; no `git stash` — the branch is unborn), delete the hand-authored `ui/*`, `cn()` util, `components.json`, and hand-added tokens in `index.css`, uninstall the Radix/styling deps, standardize on pnpm (`allowBuilds` in `pnpm-workspace.yaml` before install).
2. Run `pnpm dlx shadcn@latest init --preset b1Hxdo0a80 --base aria --template start --pointer`; verify `components.json` (base **aria**), the `@/*` alias (fix if needed), the preset tokens in `src/app/index.css`, and that `vite.config.ts`/`src/routes` are untouched (fallback: plain `init` without `--template`, not `apply`).
3. `pnpm dlx shadcn@latest add` — `button`, `dialog`, `input`, `label`, `badge`, `checkbox` into `src/app/components/ui/`; hand-author `ui/field.tsx` (`Field`/`FieldError`/`NativeSelect`) so screen imports resolve again.
4. Swap the four screens onto the aria components in place per D3/D4 (two `asChild` link-buttons → anchor + variant classes; five `DialogClose asChild` → `onOpenChange(false)` buttons; dialog prop names), then sweep literal `slate-*` utilities in the four screens + landing page + 404 page onto preset tokens.
5. Confirm `src/app/components/ui.tsx` remains absent and nothing references it.
6. Verify: typecheck, lint, build, `pnpm test`; manual render smoke of all screens incl. landing/404 visuals.

**Sequencing:** this change lands before any UI work from `add-billing-and-metering` (the §4 screen inventory is accurate as of today); `add-photo-backup-portal` was archived as `2026-08-21-add-photo-backup-portal`.

**Rollback:** the change is front-end only; the 1.1 snapshot commit preserves the pre-rework state, and reverting the migration commits restores it. No data or API migration is involved.

## Open Questions

None — resolved during planning:

- **Form helpers**: minimal `Field`/error convention — current forms are controlled `useState`, so `react-hook-form`/`zod` form wiring is **not** added in this change.
- **Badge variants** (user decision): keep `default`/`secondary`/`outline` only — no `destructive` variant. This is an intentional, recorded divergence from the registry output: the variant is removed from the generated file after `add` (acceptable under D1 since we own the source).
- **Package manager**: pnpm — `package-lock.json` is replaced by `pnpm-lock.yaml` (see D8).
- **Dialog dismissal** (user decision): keep the current Escape/outside-click dismissal on the five form dialogs; the form-data-loss trade-off is accepted (see Risks).
