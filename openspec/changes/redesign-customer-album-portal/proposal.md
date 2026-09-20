# Proposal: Redesign Customer Album Portal

## Why

The current customer dashboard (`/dashboard`) is a desktop-style utility page: a header bar with sign-out, an inline "Back up a folder" form, a raw link list with status badges and URLs, and a separate billing section. It was designed around *sources* (Drive folders) rather than *albums* (what the customer actually receives), and it is not designed for the primary usage context: a phone, held in one hand.

The redesign re-centers the customer experience on albums with a mobile-first Material Design 3 (M3) interface modeled on Google Drive / Google Photos: a grouped card list reachable with one thumb, a floating action button (FAB) opening a bottom-sheet submission form, and a dedicated album detail page. This also consolidates billing visibility into the album itself (price on the card footer and detail page) instead of a detached billing section.

## What Changes

- **Replace the customer dashboard with an album list page** (mobile-first, M3):
  - Content starts ~25% from the top (Samsung One UI one-handed reachability pattern).
  - Albums grouped into month sections with sticky month headers (`February 2026`); the default view anchors on the most recently created album — the user scrolls down to go back in time. **No month filter control** (scrolling *is* the navigation).
  - Cards are grouped M3-style: first card large rounded top corners, last card large rounded bottom corners, middle cards minimal radius, single card fully rounded.
  - **Card = album (source link).** Each card represents one submitted source link; its delivered Google Photos share link(s) are the album's share URLs (primary = latest). Tapping a card navigates to its detail page (cards no longer link out to Google Photos directly).
  - Card content: title, multi-line description, and a footer row — left-aligned stats `1 photo · 2 videos · Rp 28.000` (proper singular/plural, from the latest non-void issued quote) and a right-aligned status label. When no quote is issued yet, the stats show counts only with no price.
  - **M3 surface color signals status**: neutral surface for backed-up+paid, tertiary container for awaiting payment, secondary container for backing up, muted/error-toned for cancelled. All statuses appear in the same list — **including cancelled** (supersedes the old "cancelled stays hidden" rule).
- **M3 large FAB (squircle, `+` icon, bottom-right)** opens a **modal bottom sheet** submission form with three outlined fields: *Google Drive folder link*, *Album title*, *Description* — and a single submit button. The field is **description**, renamed from `note` throughout (DB column, API, UI, admin) to match Google Photos vocabulary. The **payment** `note` field (QRIS transfer reference) is unrelated and untouched.
- **Album detail page** as a real route (`/albums/$id`, deep-linkable and individually shareable):
  - Full-bleed top image area (~38% height): a deterministic M3-toned SVG illustration per album in v1 (real album photos are not fetchable from a Worker; deferred).
  - Date (left) and total price (right) row — price from the latest non-void issued quote, when one exists. **No separate status text** — the action button *is* the status: `Open in Google Photos` when a share link is delivered and billing is settled; `Pay` when payment is due (unpaid or awaiting updated quote); a non-link progress state while backing up; `Cancelled` (disabled) for cancelled albums.
  - Title and multi-line description.
  - Price breakdown section — per-tier photo/video counts and charges from the frozen quote item breakdown, same data the admin panel shows — in an independently scrollable region so only this section scrolls and the page fits one screen. The flat `fixed fee`/`items`/`bytes` component split is **not** shown; the breakdown is itemized tiers only.
  - No back/close affordance in v1 (browser/app back suffices).
- **Theming**: keep shadcn/ui primitives as the base; layer the **material-shadcn** registry theme (static build-time OKLCH CSS variables — zero runtime JS, Cloudflare Workers free-tier safe) with a warm Google-Photos-flavored seed color. Dark mode follows system. M3-specific elements (grouped-card corners, FAB, bottom sheet, status surface colors) are custom on top.
- **Remove from the customer portal**: the separate billing section, the inline submission form, status badges + loading bars, raw URL display, and the header bar's sign-out placement (sign-out placement is deferred). The customer billing-entries feed is superseded by per-album price/breakdown/status; the derived payment state model is preserved (not quoted yet / unpaid / awaiting updated quote / paid) and surfaced album-centrically.
- **API**: `GET /api/me/sources` becomes album-centric — each entry carries title, description, `createdAt`, all traced share links (primary = latest), a derived album status composing source status with the existing billing state model, and the latest non-void issued quote's `photoCount`, `videoCount`, `amountIdr`, and frozen item breakdown. **No DB schema additions required** — all fields already exist on `links`/`quotes`; only the `note`→`description` rename touches a column.

## Capabilities

### New Capabilities

- `album-portal`: The album-centric customer experience — grouped month-section album card list with M3 status surfaces, FAB + bottom-sheet submission, and the album detail route with price breakdown and status-as-action button. This is the successor to `customer-portal` for the customer-facing UI.

### Modified Capabilities

- `customer-portal`: Submission terminology (`note` → `description`), album-centric presentation (card per source link with all traced share links), cancelled albums shown with cancelled status instead of hidden, removal of the separate billing section and inline form. Where requirements conflict, `album-portal` takes precedence for the customer UI.
- `billing`: "Customer billing visibility" — the standalone billing-entries feed is superseded by album-centric presentation; item counts and amounts now come from the latest non-void issued quote (frozen), and the four-state derived payment model maps onto album status/buttons. The 403 mutation rule is unchanged.
- `link-management`: Terminology (`note` → `description`) on "Two registered link types" and "Source-centric admin link listing"; "Source-to-share traceability" gains the customer-presentation rule that the latest share link is the album's primary share URL (data model still permits multiple shares; superseded shares remain visible in the album DTO).
- `ui-components`: Theme tokens switch to the material-shadcn M3 palette (static registry CSS, warm seed); additions of M3 components built on shadcn primitives — grouped card list, large FAB, modal bottom sheet, independently scrollable region; "Screens consume shared components only" updated for the replaced `DashboardPage` (album list/detail screens) and the deferred customer sign-out.

## Impact

- **Frontend**: `src/app/pages/DashboardPage.tsx` replaced; new routes/components for album list, album detail (`/albums/$id`), FAB, bottom sheet, grouped card stack; `src/app/index.css` color tokens replaced with material-shadcn output (non-color tokens preserved); empty/loading/error states with simple SVG illustration.
- **API**: `src/app/api.ts` DTOs re-shaped to album-centric (`note`→`description`, added `createdAt`, `shareLinks` (all traced shares), derived album `status`, quote counts/amount/breakdown); `src/routes/me.ts` customer query updated (include cancelled, quote join, compose `deriveBillingState`); `src/routes/links.ts` + admin DTOs rename the link `note` field only — **payments `note` excluded**; `test/upgrade.test.ts` legacy DDL fixture deliberately keeps `note`.
- **DB**: column rename `links.note` → `links.description` (drizzle migration + snapshot); no new columns or tables.
- **Admin**: terminology updates where the link `note` is displayed/edited; quote/billing logic unchanged.
- **Dependencies**: no new runtime dependencies. The detail-page scroll region is a styled `overflow-y-auto` container (the shadcn radix `scroll-area` package is deliberately **not** added — the repo is react-aria-only). Deleting `DashboardPage` orphans `src/app/billing-refresh.ts`, `LoadingBar`, and `api.myBilling` — removed/retained per design D8.
- **Out of scope (backlog)**: real album photos in the detail image area, sign-out/identity placement, month picker UI, back affordance on detail page, dedicated empty-month states, billing-history view, dark-mode toggle (system-follow only), customer-facing payment flow behind "Pay".
