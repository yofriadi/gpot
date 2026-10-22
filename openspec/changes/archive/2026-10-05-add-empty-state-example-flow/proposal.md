# Proposal: add-empty-state-example-flow

## Why

A customer with no albums currently sees only a small generic illustration and one line of copy ("No albums yet. Tap + to back up your first folder."). They have no way to see what a finished backup actually looks like before submitting a folder. Sending them straight to an example Google Photos album without warning would also be a privacy surprise: joining a shared Google Photos album with their Google account exposes their account name/photo to the album owner and other members.

## What Changes

- Replace the album list's plain empty state with a richer no-albums empty state: a seeded SVG blob illustration in the same visual style as the album detail page hero, a short line of copy, and a "See an example" button below it. The button appears only when an example album URL is configured; otherwise the empty state renders without it.
- The "See an example" button opens a modal dialog (instead of navigating immediately) that warns the customer: if they join the example album with their Google account, their account (name and profile photo) will be visible in the joined album.
- The dialog offers a confirm action that continues to the example Google Photos album (opens externally, new tab) and a cancel action that dismisses without navigating.
- The example album URL is an owner-configured value (single build-time config constant), set up beforehand by the owner — not customer input and not hardcoded in multiple places.
- The new empty state is a dedicated component (`AlbumListEmptyState.tsx`); the now-unused `EmptyState` export is removed from the shared `state-view.tsx` (its only consumer is this call site).

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `album-portal`: the "Album portal empty, loading, and error states" requirement changes — the no-albums empty state gains a detail-style illustration, a conditional example button, and a privacy-warning confirmation dialog before opening the external example album.

## Impact

- **Code**: `src/app/pages/AlbumListPage.tsx` (empty-state branch), new `src/app/components/AlbumListEmptyState.tsx`, new `src/app/lib/illustration.ts` (seeded-illustration helpers extracted from `AlbumDetailPage.tsx`), new `src/app/lib/config.ts` (example URL constant), `src/app/components/ui/state-view.tsx` (**removes the unused `EmptyState` export**), shared `src/app/components/ui/dialog.tsx` for the warning popup.
- **APIs / backend**: none — the example link is a static external URL; no new endpoints.
- **Dependencies**: none new.
- **Config**: one new build-time environment value `VITE_EXAMPLE_ALBUM_URL` (baked into the client bundle at `vite build`; not a `wrangler` runtime secret).
