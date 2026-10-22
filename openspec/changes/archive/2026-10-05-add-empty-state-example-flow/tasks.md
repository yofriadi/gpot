# Tasks: add-empty-state-example-flow

## 1. Shared illustration helper

- [x] 1.1 Create `src/app/lib/illustration.ts`: move `seededRandom`, `ILLUSTRATION_BACKGROUNDS`, and `ILLUSTRATION_SHAPES` out of `AlbumDetailPage.tsx` and export them
- [x] 1.2 Update `AlbumDetailPage.tsx` to import from `lib/illustration.ts` (no visual or view-transition behavior change; verify no unused imports remain)

## 2. Config for example URL

- [x] 2.1 Create `src/app/lib/config.ts` exporting `EXAMPLE_ALBUM_URL` read from `import.meta.env.VITE_EXAMPLE_ALBUM_URL` (trimmed; empty string when unset), plus an `ImportMetaEnv` declaration (in the config module or an `env.d.ts`: `readonly VITE_EXAMPLE_ALBUM_URL?: string`) so the key typechecks
- [x] 2.2 Document `VITE_EXAMPLE_ALBUM_URL` in the README: it is a **build-time** Vite value baked into the client bundle during `vite build` — it must be exported in the deploy build environment, is NOT settable via `wrangler secret put`, and rotating it requires a rebuild+redeploy

## 3. No-albums empty state component

- [x] 3.1 Create `src/app/components/AlbumListEmptyState.tsx`: seeded blob illustration via `lib/illustration.ts` (fixed seed `0x9e3779b9`, background `ILLUSTRATION_BACKGROUNDS[0]`, decorative `aria-hidden`, modest size — not full-bleed, no `view-transition-name`), copy "No albums yet. Back up your first folder to get started.", and a "See an example" `Button` rendered only when `EXAMPLE_ALBUM_URL` is non-blank
- [x] 3.2 Wire the privacy-warning flow with the shared `Dialog`: `DialogHeader` + `DialogTitle` "Open example album?", `DialogDescription` (for `aria-describedby`) with body "This opens an example album in Google Photos. If you join it with your Google account, your account name and profile photo will be visible in the joined album."; confirm is `DialogCloseLink` — the shared wrapper added to `ui/dialog.tsx` per design D4 (`DialogPrimitive.Close nativeButton={false}` composed with a plain `buttonVariants` anchor, NOT rendered through the shared `Button` — its `useButton` defaults `nativeButton: true` with no way to pass `false`); the click opens the new tab AND closes the dialog in one gesture; cancel is a `DialogClose` "Cancel" button that dismisses without navigating

## 4. Integrate into album list

- [x] 4.1 Replace the `<EmptyState message="No albums yet…" />` branch in `AlbumListPage.tsx` with the new `AlbumListEmptyState`
- [x] 4.2 Remove the now-unused `EmptyState` export (and its `IllustrationEmpty`, if unused) from `src/app/components/ui/state-view.tsx` — verified: `AlbumListPage` is its only consumer; keep `StateView`, `LoadingState`, and `ErrorState` intact

## 5. Verification

- [x] 5.1 Manual pointer flow: customer with no albums sees illustration + copy + button (env var set); tapping the button opens the dialog; confirm opens the example album in a new tab and closes the dialog; cancel, scrim click, and Esc each close it with no navigation
- [x] 5.2 Manual keyboard/a11y flow: Tab reaches the example button, Enter opens the dialog, focus is trapped inside it, the confirm link activates with **Enter** (Space only suppresses scroll — expected for the `role="button"` anchor, see design D4), and Esc closes with focus restored to the trigger
- [x] 5.3 Manual check: with `VITE_EXAMPLE_ALBUM_URL` unset, the empty state renders illustration + copy without the button
- [x] 5.4 Run `pnpm typecheck`, `pnpm lint`, and `pnpm test` — note the repo's test suite is API-only (no UI tests), so 5.1–5.3 are the UI gates; typecheck must confirm the `state-view.tsx` export removal broke no imports
- [x] 5.5 Run `openspec validate add-empty-state-example-flow --strict` to confirm the delta spec applies cleanly
