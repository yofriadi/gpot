# Design: add-empty-state-example-flow

## Context

`AlbumListPage.tsx` renders `<EmptyState message="No albums yet. Tap + to back up your first folder." />` when the customer has no albums (`albums.length === 0` — note this also covers a long-time customer whose albums were all cancelled, so "no-albums state", not strictly "first-run"). `EmptyState` (in `src/app/components/ui/state-view.tsx`) is a generic photo-glyph illustration plus one line of copy; today `AlbumListPage` is its only consumer (`ErrorState`/`LoadingState` are the ones shared with the detail page). The album detail page (`AlbumDetailPage.tsx`) has a richer visual identity: `AlbumIllustration` renders a deterministic seeded SVG blob illustration in M3 container tones.

The owner wants customers with no albums to (a) see a friendlier, on-brand empty state, and (b) be able to preview a real example album. The example album is a shared Google Photos album: joining it with a Google account exposes the joiner's account name and profile photo to other members, so the customer must be warned before the external navigation. The shared `Dialog` component (`src/app/components/ui/dialog.tsx`, Base UI) already exists and is the canonical modal primitive per the `ui-components` spec ("Screens consume shared components only").

## Goals / Non-Goals

**Goals:**

- Richer no-albums empty state on the album list: detail-page-style seeded blob illustration + copy + "See an example" button.
- A modal privacy-warning dialog between the button tap and the external navigation, with explicit confirm and cancel.
- Example album URL configured in exactly one place, set by the owner before deploy.

**Non-Goals:**

- Refactoring the generic `StateView` primitive or its loading/error variants (untouched).
- Any backend/API work — the example link is static and external.
- Fetching real preview thumbnails or album metadata from Google Photos.
- Localizing the dialog copy beyond the app's existing English copy.

## Decisions

### D1: New local empty-state component; retire the `EmptyState` wrapper

Build the no-albums empty state as a dedicated component, `src/app/components/AlbumListEmptyState.tsx` (beside `SignOutButton.tsx`/`billing.tsx`, the existing convention for screen-specific components outside `ui/`). Verified fact: `EmptyState` has exactly one consumer — this change's own call site in `AlbumListPage.tsx`. After integration it would become dead exported code, so this change also removes the now-unused `EmptyState` export from `state-view.tsx` (keeping the shared `StateView` primitive, `LoadingState`, and `ErrorState`, which the detail page uses).

*Alternative considered:* keep `EmptyState` and pass the new content through its existing `action` slot (`StateView` already accepts `action?: React.ReactNode`, which `ErrorState` uses for its Retry button). Rejected — the new empty state differs in illustration (seeded blobs vs. the photo glyph), copy, and interactive behavior (dialog flow); stretching the generic wrapper to cover it obscures more than it reuses. Removing the dead wrapper keeps `state-view.tsx` honest; re-adding a generic empty state later is trivial.

### D2: Reuse the seeded-PRNG blob style, fixed seed

The illustration uses the same visual language as `AlbumIllustration` (mulberry32-seeded blob circles over an M3 container-tone background). Extract the shared pieces (`seededRandom`, `ILLUSTRATION_BACKGROUNDS`, `ILLUSTRATION_SHAPES`) into `src/app/lib/illustration.ts`, imported by both the detail page and the empty state, so the two stay visually consistent. With no album id available, the empty state uses a fixed seed: `seededRandom(0x9e3779b9)` with background `ILLUSTRATION_BACKGROUNDS[0]` (`fill-secondary-container`). The illustration is decorative (`aria-hidden`) and rendered at a modest size, not full-bleed — the detail page keeps its unique hero treatment and its view-transition naming is untouched (no shared-element pairing with the empty state, per the album-portal transition requirement which pairs only card↔hero elements).

*Alternative considered:* hardcode one static SVG. Rejected — the seeded style keeps the brand feel identical to the detail page and costs little once the helper is shared.

### D3: Shared `Dialog` for the privacy warning

Use the existing `Dialog` from `src/app/components/ui/dialog.tsx`: title, body copy stating that joining with a Google account makes the customer's account name and profile photo visible in the joined album, a confirm control, and a cancel `DialogClose`. This satisfies the `ui-components` rule that screens consume shared components and inherits focus trapping, scrim dismissal, Esc handling, and focus restore for free.

*Alternative considered:* `window.confirm` or a bottom sheet. Rejected — `window.confirm` is unstyled and hostile on mobile; the bottom sheet is the submission-form pattern, not a confirmation pattern.

### D4: Confirm is a real anchor composed into `Dialog.Close` via a new shared wrapper

The confirm control is a genuine link to the example URL (`target="_blank" rel="noopener noreferrer"` — not popup-blocked, inspectable, no referrer leak) that also closes the dialog. Because the `ui-components` spec requires screens to consume the shared `ui/` primitives rather than ad-hoc Base UI imports, add a small exported wrapper to `src/app/components/ui/dialog.tsx` — `DialogCloseLink` — that composes `DialogPrimitive.Close` with an anchor (analogous to the existing `DialogClose`, which composes it with the shared `Button`). Screens then import only `ui/dialog.tsx`. Pinned mechanism (verified against the vendored Base UI 1.8.0 source):

```tsx
// in ui/dialog.tsx, beside DialogClose
function DialogCloseLink({ className, ...props }: React.ComponentProps<"a">) {
  return (
    <DialogPrimitive.Close
      nativeButton={false}
      render={<a className={cn(buttonVariants(), className)} {...props} />}
    />
  );
}

// usage in AlbumListEmptyState:
<DialogCloseLink href={EXAMPLE_ALBUM_URL} target="_blank" rel="noopener noreferrer">
  Open example
</DialogCloseLink>
```

Constraints and trade-offs of this shape:

1. **`nativeButton={false}` is required.** Base UI's `Dialog.Close` defaults `nativeButton` to `true` and dev-mode-errors when the rendered element is not a native `<button>`. Trade-off (verified in `useButton`): with `nativeButton={false}`, Base UI merges `role="button"` onto the anchor, so assistive tech announces it as a button (matching its dialog-confirm *behavior*) while the element stays a real navigable anchor (href, new-tab dispatch). Consequences of the `role="button"` merge, both accepted:
   - **Enter, not Space, activates it.** Base UI's non-native path leaves Enter to native link activation and only suppresses Space's page-scroll; a screen-reader user pressing Space gets nothing. Acceptable: it behaves exactly like a link, which it is.
   - **The iOS long-press link menu is suppressed anyway.** The base-layer rule is `button, [role="button"], a[data-slot] { user-select: none; -webkit-touch-callout: none }` (`src/app/index.css`), so `role="button"` alone matches — this is true for ANY `Dialog.Close`-composed anchor, including one rendered through the shared `Button`. We accept callout suppression on a dialog-confirm control (it matches M3 press-feedback treatment of controls) rather than fighting the base layer with overrides.
2. **Do NOT render the anchor through the shared `Button` anyway.** Independent of the callout rule, `Button`'s own `useButton` defaults to `nativeButton: true`, so `<Button render={<a …>}>` would hit the same dev-mode error with no way to pass `nativeButton={false}` through its typed props. The dedicated `DialogCloseLink` wrapper is the honest extension point — same pattern as the existing `DialogClose`, and it satisfies the shared-components rule that a raw `@base-ui/react/dialog` import in the screen would violate.

Clicking it opens the new tab and dismisses the dialog in the same gesture (Base UI's close handler calls `setOpen(false)` without `preventDefault`, so native new-tab navigation proceeds).

### D5: Single build-time config constant for the example URL

Add one owner-configured value: a `VITE_EXAMPLE_ALBUM_URL` environment variable read once in a small config module (`src/app/lib/config.ts` exporting `EXAMPLE_ALBUM_URL`, trimmed; empty string when unset). If the trimmed value is blank, the empty state renders without the "See an example" button rather than linking nowhere. Since the repo has no `ImportMetaEnv` declaration (only `vite/client` types), add one in the config module or an `env.d.ts` (`readonly VITE_EXAMPLE_ALBUM_URL?: string`) so the key is typed and typo-safe.

**Operational caveat (must be documented):** this is a *build-time* value — Vite statically inlines it into the client bundle during `vite build`, so it must be exported in the environment that runs the deploy build. It is **not** settable via `wrangler secret put` (the repo's convention for Worker runtime secrets), and rotating it requires a rebuild+redeploy. There is no prior `VITE_*` usage in this repo, so the README note must state this explicitly to prevent the owner configuring it the `wrangler secret` way and seeing no button.

*Alternative considered:* hardcoded constant in the page file. Rejected — an owner-managed link that will change shouldn't live in component code; a build-time env var keeps it in one documented place. A runtime-served config endpoint was considered and rejected as overkill for one static URL.

### D6: Pin the copy

Empty-state copy: "No albums yet. Back up your first folder to get started." (The current "Tap + to back up your first folder." FAB hint is dropped — the FAB remains visible and self-explanatory, and the hint competed with the example button.) Dialog composition uses the shared parts so accessibility wiring is inherited: `DialogHeader` + `DialogTitle` "Open example album?", `DialogDescription` (wires `aria-describedby`) with body "This opens an example album in Google Photos. If you join it with your Google account, your account name and profile photo will be visible in the joined album.", confirm "Open example" (the D4 anchor), cancel `DialogClose` "Cancel".

## Risks / Trade-offs

- [Owner sets `VITE_EXAMPLE_ALBUM_URL` via `wrangler secret put` instead of at build time] → Button silently stays hidden; mitigated by the explicit README note (D5, task 2.2).
- [Owner forgets to set the URL entirely] → Button is hidden when unset; the empty state still works, just without the example link.
- [Customer expects the example to open in-app] → Trade-off accepted: Google Photos albums can't be embedded meaningfully; new tab + warning dialog is the safest, clearest path.
- [Removing `EmptyState` breaks a forgotten import] → Mitigated by repo-wide search (one consumer today) plus `pnpm typecheck`/`pnpm lint` gates in tasks.
- [Illustration drift between list and detail page over time] → Mitigated by D2's shared helper module; both consume the same palettes/PRNG.
- [Dialog copy understates the privacy exposure] → Copy pinned in D6 names exactly what becomes visible (account name and profile photo).
