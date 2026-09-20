# Tasks: Redesign Customer Album Portal

## 1. Data & API

- [x] 1.1 Drizzle migration renaming `links.note` → `links.description`: run `pnpm db:generate` then READ the generated SQL and confirm it is a single `ALTER TABLE links RENAME COLUMN note TO description` — if drizzle emits DROP+ADD (silent data loss), hand-author the rename SQL plus its snapshot/journal entry (a snapshot-less file makes the next generate emit a spurious migration); update `src/db/schema.ts`; apply locally (`pnpm db:migrate`)
- [x] 1.2 Rename the **link** `note` → `description` only: `schema.ts:41`, `LinkRow.note`, `LinkMutationResult.note`, `MySource.note` (`src/app/api.ts`), `parseNote` (`src/routes/links.ts:51-57`) and adjacent sites (`links.ts:259` admin list row select, `links.ts:317/345` create-path parse + insert values, `links.ts:326-327` gp_share-carries-no-note, `links.ts:441-447` PATCH diff + audit detail), `api.submitSource` payload type (`api.ts:331`), `src/routes/me.ts` note handling incl. the stale JSDoc at `me.ts:20-28` ("Cancelled sources are hidden from every customer feed" — contradicts the new behavior; update it), admin link-note labels/inputs in `AdminApp.tsx`. **Exclude**: `payments.note` / `PaymentRow.note` / `recordPayment` / `src/routes/billing.ts` / admin `PaymentDialog` (QRIS reference, unrelated), and `test/upgrade.test.ts:32` `LEGACY_LINKS_DDL` (deliberate legacy fixture)
- [x] 1.3 Server-side album status derivation composing `links.status` + share presence with the exported `deriveBillingState` (`src/billing/quotes.ts:1453`): `cancelled` ← status; `completed` ← share exists AND `paid`; `awaiting_payment` ← `unpaid` OR `awaiting_updated_quote`; `backing_up` ← otherwise. Do NOT reuse `customerBillingEntries` (it excludes cancelled at `quotes.ts:1472`; cancelled albums must keep price data)
- [x] 1.4 Reshape `GET /api/me/sources` into album DTO: `id, title (primary share ?? source), description, createdAt, status (derived per 1.3), shareLinks (ALL traced shares for non-cancelled albums; primary = latest id; EMPTY [] for cancelled albums — cancellation revokes share visibility, replacing the me.ts:42 filter's side-effect guarantee), stats {photoCount, videoCount, amountIdr}, breakdown (parseItemBreakdown of the same quote)`. Title = `source.title` ALWAYS (share titles default to the share URL, `links.ts:334-338` — never surface them). Stats/breakdown from the **latest non-void issued quote** (so awaiting-payment albums show price); null when no issued quote (UI then omits stats entirely). Remove the cancelled filter (`me.ts:42`); order `createdAt DESC`
- [x] 1.5 Update `POST /api/me/sources`: accept `description`; return the same album DTO as GET (derived status, `stats: null`, `shareLinks: []`) so the list can prepend it — request/response stay symmetric; keep session-derived owner and validation
- [ ] 1.6 Update API tests: invert `test/api.test.ts:672-693` (cancelled absent → cancelled present with status + price data + `shareLinks: []`), update `test/api.test.ts:636` (`note:` → `description:`), derived-status matrix incl. backed-up-but-not-quoted, latest-issued-quote selection (unpaid quote still yields stats/breakdown), legacy-quote breakdown fallback, POST response shape (album DTO)

## 2. Theme

- [x] 2.1 Fetch material-shadcn registry output for a warm seed; record chosen seed hex in a comment in `src/app/index.css` (verified: payload is `cssVars.light/dark` colors only — no `--radius`, no container tokens)
- [x] 2.2 Replace ONLY the color custom properties in `:root` / `.dark`; preserve `--radius`, `@theme inline` derivations, `@layer base`, and keyframes; REPLACE the class-based `@custom-variant dark (&:is(.dark *))` with a media-query variant (`@media (prefers-color-scheme: dark)`) — nothing applies a `.dark` class, so system dark mode otherwise never activates
- [x] 2.3 Add tertiary/secondary/error container + on-container tokens for status surfaces — generated from the same seed via material-shadcn `generateTheme` (devDependency, build-time only) or hand-picked; add matching `--color-*` entries in the `@theme inline` block so `bg-tertiary-container`/`text-on-tertiary-container` etc. utilities exist (bare custom properties generate no Tailwind v4 utilities); record values next to the seed comment
- [x] 2.4 Verify existing shadcn primitives render correctly under the new tokens on `/admin` and `/login`; confirm dark mode follows system

## 3. M3 Components

- [x] 3.1 `GroupedCardList`: position-aware corner radii (first `rounded-t-[28px]`, last `rounded-b-[28px]`, middle minimal, single fully rounded) applied at render + status surface variant prop (neutral / tertiary / secondary / error-muted, each with readable on-color)
- [x] 3.2 `Fab`: M3 large squircle FAB (`rounded-[24px]`, plus icon, tertiary container), docked bottom-right of the scroll container — revised per user feedback: 72dp, `rounded-[22px]`
- [x] 3.3 `BottomSheet`: shadcn Dialog (react-aria) restyled as M3 modal bottom sheet (slide-up, `rounded-t-[28px]`, drag-handle pill, scrim) containing the submission form (Google Drive folder link / Album title / Description + submit)
- [x] 3.4 Scroll region: styled fixed-height `overflow-y-auto` container for the detail breakdown — NO radix `scroll-area` package (react-aria-only repo, zero new runtime deps)
- [x] 3.5 `StickyMonthHeader` + month grouping helper (`createdAt` → localized month-year, newest first)
- [x] 3.6 Empty/loading/error state components with simple inline SVG illustration

## 4. Album List Page (replaces /dashboard)

- [x] 4.1 Rebuild `/dashboard` as the album list: ~25% top headroom, "Your Shared Album" title, month sections anchored at the most recent album, sticky month headers
- [x] 4.2 `AlbumCard`: title (= source.title, never the share URL), multi-line description, footer row (left `N photo(s) · N video(s) · Rp amount` singular/plural, from latest non-void issued quote; stats omitted entirely when no issued quote; right status label), status surface color, whole card links to `/albums/$id` (never directly to GPhotos). Label map: `backing_up`→"Backing up", `awaiting_payment`→"Awaiting payment", `completed`→"Backed up", `cancelled`→"Cancelled"
- [x] 4.3 FAB wired to open the bottom sheet; sheet submit → `POST /api/me/sources` with `description`, close on success, inline errors on failure, new album appears in list
- [x] 4.4 Empty/loading/error states wired into the list page
- [x] 4.5 Remove old dashboard UI and orphans: billing section, inline form, status badges, raw URLs, header sign-out; delete `src/app/billing-refresh.ts`, `src/app/components/LoadingBar.tsx`, `api.myBilling` + `CustomerBillingEntry`, `test/billing-refresh.test.ts`; remove `--animate-loading-slide` (dead after LoadingBar deletion — do this AFTER the 2.2 theme swap which preserves keyframes); keep `/api/me/billing` endpoint + `customerBillingEntries` + their server tests as deliberate staged cleanup (dead code with no client after this change; a later change removes them)

## 5. Album Detail Page (/albums/$id)

- [x] 5.1 New file route `/albums/$id` with customer auth via the existing `beforeLoad` `{ me }` pattern (NO TanStack loader — server-side relative fetch has no base URL and no session cookie per `src/app/server-auth.ts:6-11`; `loader:` appears nowhere in `src/app`); component fetches `api.mySources()` client-side and selects `Number(params.id)` — non-numeric, unknown, or foreign id → not-found view without leaking existence
- [x] 5.2 Full-bleed top area (~38% height): deterministic M3-toned SVG illustration derived from album id
- [x] 5.3 Date row (`createdAt` month-year left, total `Rp amount` right — latest issued quote amount when one exists), title, multi-line description
- [x] 5.4 Price breakdown in the 3.4 scroll region: per-tier photo/video counts + charges from the frozen v2 item breakdown (byte brackets when present; NO fixed-fee/items/bytes split); breakdown states keyed off `breakdown?.v`: v2 → tiers + charges; v1 → tier counts + "per-item charges were not recorded" caption; null → quote-total counts + caption; no issued quote → not-quoted-yet state only
- [x] 5.5 Status-as-action button (filled M3, centered, pill): share delivered + billing settled → "Open in Google Photos" (primary share URL); payment due (`unpaid`/`awaiting_updated_quote`) → "Pay"; cancelled → disabled "Cancelled" (no share URLs exposed — 1.4 suppression); no share yet → "Backing up…" non-link progress; share delivered but no quote issued yet (not-quoted-yet only) → still "Open in Google Photos"
- [x] 5.6 Resolve Open Question #1 (Pay button destination: WhatsApp/admin contact vs instructions dialog vs disabled+tooltip) with the user before wiring; implement agreed behavior — resolved: Pay renders the owed state but performs no action in v1 (deliberate no-op per user decision; destination is backlog)
- [x] 5.7 Wire loading / error / not-found states on the detail route

## 6. Validation & Polish

- [ ] 6.1 Manual mobile-viewport pass (visual-only spec scenarios are verified HERE, not in automated tests): ~25% headroom, ~38% image area, grouped radii vs sticky headers, bottom-sheet behavior, only-breakdown-scrolls, dark mode
- [ ] 6.2 Full test suite + typecheck + build; verify Workers bundle has no new runtime dependencies (no radix)
- [ ] 6.3 Deploy: apply D1 migration to production (`pnpm db:migrate:remote`) immediately before deploy (brief old-worker/new-schema window is accepted); confirm rollback path (reverse rename + redeploy)
