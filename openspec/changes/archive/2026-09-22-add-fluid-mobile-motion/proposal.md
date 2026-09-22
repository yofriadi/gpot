# Proposal: Add Fluid Mobile Motion

## Why

The customer album portal now *looks* like a Material 3 mobile app but still *behaves* like a web page. Four concrete gaps, all verified in the working tree:

- **The bottom sheet cannot be dragged.** `src/app/components/ui/bottom-sheet.tsx` is a Base UI `Dialog` restyled as a bottom panel; the handle pill at `:94-98` is decorative, and dismissal is only via scrim, Escape, or the Cancel button. Its entrance is a 96px slide (`slide-in-from-bottom-24`) with tw-animate-css's default `ease` — not a sheet arriving from off-screen.
- **Navigating between list and detail is a hard cut.** Tapping an album card swaps the page instantly. There is no continuity between the card the user touched and the page that appears, and no distinction between going forward and going back.
- **The platform layer is unconfigured for a phone.** `src/app/routes/__root.tsx:20` sets `width=device-width, initial-scale=1` with no `viewport-fit=cover`, so every `env(safe-area-inset-*)` in the app resolves to `0px` today — including the sheet's own `pb-[max(2rem,env(safe-area-inset-bottom))]` (`bottom-sheet.tsx:72`). There is no `theme-color`, no `-webkit-tap-highlight-color`, no `overscroll-behavior`, no `touch-action: manipulation`, and the list page uses `min-h-screen`/`pt-[15vh]` (`AlbumListPage.tsx:113,117`) where a bottom-docked FAB needs dynamic viewport units.
- **Nothing respects `prefers-reduced-motion`.** The string appears nowhere in `src/app`.

None of this needs a new dependency. `@base-ui/react@1.8.0` (already installed) ships a stable `Drawer` with swipe-to-dismiss, velocity-aware snap skipping, and CSS variables for drag progress; `@tanstack/router-core@1.171.26` (already installed, transitive) already calls `document.startViewTransition` with feature detection and transition-type support.

## What Changes

- **Mobile platform baseline** (viewport meta, safe areas, tap highlight, overscroll, `touch-action`, dynamic viewport units, `theme-color`/`color-scheme`) applied in `src/app/routes/__root.tsx` and `src/app/index.css` `@layer base`.
- **Motion foundation tokens** in `src/app/index.css` `@theme`: `--ease-out`, `--ease-in-out`, `--ease-drawer`, and a duration scale — one system that every animation in the app consumes. `transition-all` (forbidden by the motion standard: name the properties) is removed from all four sites that use it (`button.tsx:10`, `fab.tsx:34`, `text-field.tsx:85`, `badge.tsx:6`). A single `prefers-reduced-motion` policy ships with the tokens.
- **The bottom sheet becomes a real sheet**: rebuilt on Base UI `Drawer` (`Root`/`Portal`/`Backdrop`/`Viewport`/`Popup`/`Content`) with `swipeDirection="down"`, drag tracked 1:1 through `--drawer-swipe-movement-y`, backdrop opacity tracking `--drawer-swipe-progress`, a constant `--duration-sheet` release on every close path so the scrim and the sheet stay in step, and `Drawer.VirtualKeyboardProvider` placed inside the component (between `Root` and `Portal`, so it is an ancestor of the `Viewport` that consumes it) so the software keyboard does not cover the focused field. The consumer API (`open`, `onOpenChange`, `aria-label`, children) is unchanged, so `AlbumListPage.tsx:194` needs no edit at all.
- **Album list ↔ detail transitions** using the native View Transitions API driven by TanStack Router (`defaultViewTransition` with a `types` function), animating elements that already exist:
  - the tapped card's surface expands into the detail page's full-bleed hero area (Material "container transform"),
  - the album title — the same string rendered in both places — flies and scales from the card into the detail `h1` (shared element),
  - direction-aware: forward and back are distinct, and browser/system back is animated because `defaultViewTransition` also covers `POP` navigations.
- **Album data is available synchronously on navigation, in both directions.** A shared client-side album cache means the detail route renders its real content in the same commit as the navigation instead of a `LoadingState`, and the list does the same when the user comes back. This is a prerequisite, not a nicety: a view transition snapshots the new DOM, so a spinner is what would animate — and on back navigation a spinner means there is no card left to pair with the returning hero.
- **Album cards get press feedback** (`:active` at 100–160ms with `--ease-out`), replacing the browser's tap flash as the only response to a touch.

## Non-Goals

Deliberately excluded, by explicit decision:

- **No new runtime dependencies.** `vaul` is rejected: its last release (1.1.2) is from 2024-12-14, the repo's last push is 2025-10-03 with 164 open issues, and its sole dependency is `@radix-ui/react-dialog` — which the applied `ui-components` spec forbids. No animation library (`motion`) is added either; the gesture physics come from Base UI `Drawer` and the page transitions from the browser.
- **No React upgrade.** React stays at 19.2.8. `react@19.3.0` exports a stable `<ViewTransition>` component, but the router-driven native API covers this use case and avoids an 11-day-old React release as a dependency. The two coordinators are mutually exclusive (React interrupts any ViewTransition it did not start), so only the router path is enabled.
- **No new artwork on album cards.** The transition animates what already exists (card surface, title text). No thumbnail of the detail illustration is added to the card.
- **No back affordance on the detail page.** The `album-portal` spec requires no dedicated back/close control and none is added; browser and system back remain the way out, and now animate.
- **No drawer indent / push-back effect.** `Drawer.Provider`, `Drawer.Indent`, and `Drawer.IndentBackground` are deliberately not used: they require wrapping the app shell and break `position: fixed` descendants (the FAB).
- **Out of scope:** `/admin`, `/login`, the landing page, real album photography, and any change to album data or API shape.

## Capabilities

### Modified Capabilities

- `ui-components`: the bottom sheet moves from `Dialog` primitives to `Drawer` primitives (updating "Accessible dialogs"); three new requirements cover the motion token foundation, the draggable sheet's behavior, and the mobile platform baseline.
- `album-portal`: two new requirements — the list ↔ detail transition and card press feedback, plus the client-side cache that makes them possible. `album-portal` is introduced by the pending `redesign-customer-album-portal` change (not yet archived), so this change stacks on it: all requirements here are ADDED, none modify that change's text.

## Impact

- **Frontend**: `src/app/routes/__root.tsx` (meta tags, not-found inset), `src/app/index.css` (motion tokens, base layer, view-transition rules, the single reduced-motion policy, and the Tailwind source allowlist), `src/app/components/ui/bottom-sheet.tsx` (rewritten on `Drawer`), `src/app/components/ui/button.tsx`, `badge.tsx`, `fab.tsx`, `text-field.tsx`, `input.tsx`, `native-select.tsx`, `dialog.tsx` (named transition properties, token durations and easings, coarse-pointer input font size, safe-area offsets), `src/app/pages/AlbumListPage.tsx` (card press state and one-shot entrance, view-transition names, cache read/write), `src/app/pages/AlbumDetailPage.tsx` (view-transition names, cache read/write, the stale-cache state matrix, press-feedback consistency, safe-area insets on its fallback frames), `src/app/router.tsx` (`defaultViewTransition` with a direction function, and `scrollRestoration: true` so back navigation returns to the list at its previous offset), plus two new modules: `src/app/albums-cache.ts` and `src/app/view-transition.ts`.
- **Touched only to compensate for decisions that are document-global**, not because these surfaces are in scope: `src/app/routes/index.tsx`, `src/app/routes/dashboard.tsx`, `src/app/routes/albums.$id.tsx`, `src/app/routes/login.tsx`, `src/app/pages/LoginPage.tsx`, `src/app/pages/AdminApp.tsx` — bottom safe-area padding (`viewport-fit=cover` is a document-level meta, so it applies to every route while only the album portal consumes insets), `clearAlbums()` at the three session boundaries, and `data-slot` on two button-styled anchors so the controls-only selection rule treats them the same as their album-portal analogues. `README.md` records the motion system in its Stack section.
- **Dependencies**: none added. `@base-ui/react/drawer` and `@tanstack/react-router` are already installed; the Workers bundle check from `redesign-customer-album-portal` task 6.2 still passes.
- **API / DB / tests**: unchanged. No endpoint, schema, or migration is touched; existing vitest suites (all server-side) are unaffected.
- **Verification**: motion and gesture behavior cannot be validated in jsdom or in a desktop device emulator. The acceptance path is a real phone over LAN against `pnpm dev`, in both color schemes, with and without `prefers-reduced-motion`, plus a browser without View Transition support to confirm the instant-swap fallback.
- **Prerequisite ordering**: the uncommitted Base UI migration in the working tree must be committed first — this change builds on `Dialog`→`Base UI` naming (`open`/`onOpenChange`, the `data-*` animation hooks) and on the album list/detail pages as they exist after `redesign-customer-album-portal`. Line references throughout this change are as of that working tree, which is still moving; where one has drifted, re-locate by element or attribute name.
- **One edit to the pending change**: `redesign-customer-album-portal/specs/ui-components/spec.md` still describes the bottom sheet as "built on the existing shadcn Dialog / react-aria primitives", which the Base UI migration already made false and which this change supersedes with `Drawer`. Left alone, archiving both would put two contradictory requirements for the same component into the canonical `ui-components` spec. That delta is amended while the change is still unarchived and editable (task 1.3).
