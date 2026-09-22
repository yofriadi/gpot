# Design: Redesign Customer Album Portal

## Context

The customer dashboard today (`src/app/pages/DashboardPage.tsx`) is source-centric and desktop-styled: header bar + sign-out, inline submission form, a link list with status badges/raw URLs/loading bars, and a separate billing section fed by `GET /api/me/sources` + `GET /api/me/billing`. The redesign (user-supplied wireframes: homepage list, FAB bottom sheet, album detail — not committed to the repo; pinned numbers inlined below) replaces it with a mobile-first M3 album experience.

Key facts established during exploration:

- **No new DB columns needed.** `links` carries `createdAt`, `note`, `status`, `customerId`, `sourceLinkId`; `quotes` carries `photoCount`, `videoCount`, `amountIdr`, `itemBreakdownJson` (frozen v2 tier breakdown, same data admin renders via `parseItemBreakdown` / `FrozenQuoteDetail`).
- **A billing state model already exists** and must be composed with, not reinvented: `deriveBillingState(latestNonVoidQuote, billingUnsettled)` in `src/billing/quotes.ts:1453` → `not_quoted_yet | unpaid | awaiting_updated_quote | paid`, computed over the **latest non-void issued quote** (`status != 'void' AND issued_at IS NOT NULL ORDER BY issued_at DESC`).
- **Existing seams:** customer data comes from `src/routes/me.ts` (`GET/POST /api/me/sources` — cancelled filtered out at `me.ts:42`, `GET /api/me/billing`); DTOs live in `src/app/api.ts` (`MySource { id, url, title, note, status, createdAt, shareLinks }`, `ShareLinkRef { id, title, url }`).
- **UI primitives present:** shadcn button, dialog, input, label, badge, checkbox, field, native-select (`src/app/components/ui/`) — all react-aria-based, zero radix packages; Tailwind v4 tokens in `src/app/index.css`.
- **Routes:** TanStack Router file routes (`/`, `/login`, `/dashboard`, `/admin`); `/dashboard` `beforeLoad` returns only `{ me }` and redirects admins→`/admin`, anonymous→`/login`. **Data is fetched client-side in `useEffect` — there is no existing loader data to share across routes.**
- **Deployment:** Cloudflare Workers + D1 free tier; zero new runtime dependencies allowed.

## Goals / Non-Goals

**Goals:**

- Album-centric list (card per source link), month-grouped with sticky headers, default anchor at the most recent album, M3 grouped-card corners, M3 surface color per status (all statuses incl. cancelled in one list).
- M3 large FAB → modal bottom sheet submission form (URL / title / description).
- Album detail route `/albums/$id` (deep-linkable): SVG illustration top area, date+price row, title+description, independently scrollable price breakdown from the frozen quote item breakdown, status-as-action button.
- material-shadcn static theme (warm seed) layered on shadcn tokens; dark mode follows system.
- Rename `note` → `description` end-to-end (DB column, API DTOs, UI, admin) — **link note only; payments `note` (QRIS reference) untouched**.
- Empty/loading/error states with simple inline SVG.

**Non-Goals (backlog):**

- Real album photos in the detail image area (GPhotos/Drive images aren't Worker-fetchable without leaking access).
- Sign-out / identity placement, back affordance on detail page, month picker, billing-history view, dark-mode toggle.
- Admin UI redesign (only terminology sync for the rename).
- Payment flow behind the "Pay" button (v1: presence/label only — destination per Open Questions).

## Decisions

### D1. Album-centric API: reshape `/api/me/sources`, don't add endpoints

`GET /api/me/sources` is re-shaped into an album DTO (its only consumer is the replaced dashboard):

```ts
interface Album {
  id: number;                  // source link id (stable, used in /albums/$id)
  title: string;               // source.title ALWAYS — share titles default to the
                               // share URL itself (links.ts:334-338; admin never sets
                               // one), so ?? would render goo.gl URLs as album titles
  description: string | null;  // renamed from note (source.description)
  createdAt: string;           // source.createdAt (grouping key)
  status: "backing_up" | "awaiting_payment" | "completed" | "cancelled"; // derived, D2
  shareLinks: ShareLinkRef[];  // ALL traced shares; primary = latest (max id);
                               // EMPTY for cancelled albums (share suppression, D2)
  stats: { photoCount: number; videoCount: number; amountIdr: number } | null;
  breakdown: QuoteItemBreakdown | null; // parsed frozen itemBreakdownJson of the same quote
}
```

The POST `/api/me/sources` response returns this same album DTO (fresh submission: derived `backing_up`, `stats: null`, `shareLinks: []`) so the list can prepend it — request and response shapes stay symmetric and `status` never means two things on one endpoint. `MySource` is renamed to `Album` in `src/app/api.ts`. The source `url` field is deliberately dropped from the customer payload (it was only rendered raw on the old dashboard; the album no longer exposes which Drive folder it came from — accepted identification trade-off).

```ts
```

- **Stats/breakdown source: the latest non-void issued quote** — the same selection rule the billing spec uses ("the latest issued quote's amount"; `src/billing/quotes.ts` query at `customerBillingEntries`), so an *awaiting payment* album still shows price, counts, and breakdown. When **no issued quote exists** (`not_quoted_yet`), `stats`/`breakdown` are `null` and the UI omits stats entirely — card footer shows no counts and no price, breakdown section shows only the not-quoted-yet state. (Alternative — a live-ledger count query for the un-quoted case — rejected: contradicts frozen-counts-match-price, adds a query for an edge case.) When the latest issued quote is **paid**, counts/amount are its frozen values either way — the distinction only matters pre-payment. The derivation also selects `links.billingUnsettled` and the latest non-void quote's `status` (inputs to `deriveBillingState`).
- **Counts come from the frozen quote** (`quotes.photoCount`/`videoCount`), not the live ledger — a deliberate semantic change: displayed counts then always match the frozen price. (The old billing-entries feed computed live ledger sums; this is better aligned and cheaper.)
- **Cancelled sources now included** in the `me.ts` query (the `me.ts:42` filter moves from SQL to presentation). Note: `customerBillingEntries` has its own `status != 'cancelled'` exclusion — that helper is **not** reused here, so cancelled albums keep their price data.
- **All traced share links stay in the DTO for non-cancelled albums** (`shareLinks: ShareLinkRef[]`, as today — no visibility regression). The album's *primary* share URL is the latest share (max id — superseded shares are replaced by newer ones per link-management). Card action and detail button use the primary; the detail page may list others.
- **Cancelled albums emit `shareLinks: []`** — cancellation is the only revocation lever (links are append-only, no delete), and the prior spec guaranteed "a `gp_share` link whose source is cancelled MUST NOT appear in any customer feed" (enforced today as a side effect of the `me.ts:42` filter that this change removes). Emitting empty shares preserves that guarantee; the cancelled card/detail shows the disabled "Cancelled" button with nothing to open. Deliberate decision: cancelled = revoked, not just relabeled.
- **The detail route fetches client-side, like every existing page.** No loader: TanStack Start loaders execute on the server during SSR, where a relative `fetch("/api/me/sources")` has no base URL and carries no session cookie (repo rule, stated in `src/app/server-auth.ts:6-11` and `start.ts` — in-process resolution or client fetch, never relative fetch; `loader:` appears nowhere in `src/app`). `/albums/$id` uses the same `beforeLoad` `{ me }` pattern as `dashboard.tsx` and fetches `api.mySources()` in the component, selecting `Number(params.id)` (non-numeric or absent → not-found view; root `notFoundComponent` exists for thrown `notFound()` in `beforeLoad`, but selection failure renders the same view inline). A per-id endpoint only if the list ever paginates.
- **Alternative considered:** client-side derivation from `mySources` + `myBilling` — rejected; two round trips, and status derivation belongs server-side where billing rules live.

### D2. Status derivation: compose source status with `deriveBillingState`

One server-side function maps `(links.status, shareLinks.length, deriveBillingState(...))` → the four album statuses:

```
cancelled           ← links.status = 'cancelled'
completed           ← share exists AND billing state = 'paid'
awaiting_payment    ← billing state ∈ {'unpaid', 'awaiting_updated_quote'}
                      (an issued quote is owed / a stale-or-unsettled quote needs re-issue)
backing_up          ← otherwise (includes: backed_up but not quoted yet —
                      the share IS delivered, see below)
```

- **Reuse the exported `deriveBillingState`** rather than reimplementing — single source of truth with the billing capability.
- **`awaiting_updated_quote` folds into `awaiting_payment`** for the customer UI (label "Awaiting payment", action "Pay") — from the customer's seat both mean "money side not settled". This is a presentation-level simplification; the billing spec's four-state model remains intact underneath, and the billing delta records the mapping.
- **Delivered-but-not-quoted edge** (`backed_up` + share link exists + `not_quoted_yet`): status shows `backing_up` BUT the share URL is present, so the detail button may still open Google Photos — the button keys off share presence + settled billing, not the label alone. Spec'd in the album-portal button requirement.
- **Alternative considered:** expose five customer-facing states — rejected; the customer can't act on the unpaid/awaiting-updated distinction.

### D3. `note` → `description`: full rename, link note only

Drizzle column rename `links.note` → `links.description`. **Guard:** drizzle-kit may emit `DROP COLUMN note` + `ADD COLUMN description` (treating `description` as new) instead of `RENAME COLUMN` — valid SQLite that applies cleanly and silently destroys every customer description. No `RENAME COLUMN` exists in any of the 13 prior migrations, so there is no repo precedent; the generated SQL MUST be read and confirmed to be a single `ALTER TABLE links RENAME COLUMN note TO description` before applying (or hand-author it **plus its snapshot/journal entry** — a snapshot-less file makes the next `db:generate` emit a spurious migration). Rename sweep scope: `schema.ts:41`, `LinkRow.note`, `LinkMutationResult.note`, `MySource.note`, `api.submitSource` payload type (`api.ts:331`), `parseNote` (`src/routes/links.ts:51-57`) and its adjacent sites (`links.ts:326-327` gp_share-carries-no-note, `links.ts:441-447` PATCH diff + audit detail), `me.ts` note handling, `AdminApp.tsx` link-note labels/inputs.

**Explicitly excluded:** `payments.note` (QRIS transfer reference — `PaymentRow.note`, `recordPayment`, `src/routes/billing.ts`, admin `PaymentDialog`, billing spec) and `test/upgrade.test.ts:32` `LEGACY_LINKS_DDL` (a deliberate pre-migration fixture). No compatibility shims — single deployment, migration and code ship together.

### D4. Theme: static material-shadcn registry CSS, warm seed, color tokens only

Fetch the registry JSON (`https://material-shadcn.vercel.app/r/<seed>`) — verified: the payload is only `cssVars.light`/`cssVars.dark` color values, no `--radius`, no container tokens, no activation mechanism. In `src/app/index.css` replace **only the color custom properties** in `:root`/`.dark`, preserving `--radius` (and its `@theme inline` derivations), `@layer base`, and the loading keyframes (removed later by task 4.5 — D8). Seed: warm yellow/amber (Google-Photos family; wireframes use cream `#fff9e9` background, yellow `#efe68b` FAB); record the seed hex in a CSS comment.

**Dark mode activation:** the repo's `@custom-variant dark (&:is(.dark *));` is class-based and nothing applies a `.dark` class (no `prefers-color-scheme` anywhere in `src/`). To honor "dark mode follows system" with zero runtime JS, **replace the custom variant with a media-query one** (`@custom-variant dark { @media (prefers-color-scheme: dark) { … } }`) — pure build-time CSS, no class toggler needed.

**Container tokens** (needed for status surfaces + on-colors) are not in the registry's shadcn token set: generate them from the same seed with material-shadcn's `generateTheme` as a **devDependency** (build-time only), or hand-pick from the docs palette — record the values next to the seed comment, and add matching `--color-*` entries in `@theme inline` (bare custom properties generate no Tailwind v4 utilities). Fonts unchanged (Inter/Figtree).

**Legacy breakdown tiers:** the detail UI distinguishes three breakdown states keyed off `breakdown?.v`: `v:2` → tier counts + charges; `v:1` → tier counts + caption (v1 WAS frozen — counts/byte brackets exist, per-video rounding/charges don't; same caption admin uses at `billing.tsx:116-118`); `null` (pre-add-automatic-quotation rows) → counts from `stats` + caption. This mirrors `parseItemBreakdown` (`pricing.ts:345`).

- **Alternative considered:** `npm i material-shadcn` runtime Theme provider — rejected; runtime palette generation per client, overkill for a fixed brand.

### D5. M3 components as thin custom wrappers on shadcn/react-aria — no radix

- **GroupedCardList**: container applies position-based radius classes at render (`rounded-t-[28px]` first / `rounded-b-[28px]` last / `rounded-sm` middle / all-4 single) — not `:first-child` CSS (fragile across sticky headers). 28px from the wireframes, matching M3 large shape. Cards are separated by a small gap (4px) — *revision (user feedback): zero-gap "contiguous" stacking read as merged; the shared radii pattern keeps the group readable with the gap. The first card's bottom corners and the last card's top corners use the middle-card radius (`rounded-sm`) so every edge facing a gap is softened alike.*
- **Status surfaces**: card variant → M3 tonal roles with on-colors: `bg-card text-card-foreground` (completed), tertiary-container + on-tertiary-container (awaiting payment), secondary-container + on-secondary-container (backing up), error-container-muted + muted fg (cancelled).
- **FAB**: bottom-right of the scroll container, 72dp FAB (`rounded-[22px]`, 32dp icon), plus icon, tertiary-container color per the GDrive reference. *Revision (user feedback, real device): 96dp (wireframe) read oversized, 56dp (M3 medium) read undersized — settled at 72dp.*
- **Bottom sheet**: shadcn Dialog (react-aria) restyled — slide-up bottom-pinned panel, `rounded-t-[28px]`, drag-handle pill, scrim `bg-black/50`. Existing fields relabeled; posts to `POST /api/me/sources` with `description`.
- **Scroll region**: fixed-height `overflow-y-auto` container — **not** shadcn `scroll-area` (radix runtime dep; repo is react-aria-only and the spec scenario only requires internal scrolling).
- **Sticky month headers**: `position: sticky` labels per month group outside the card group, surface background.

### D6. Default anchor = newest album; no pagination v1

API returns all of a customer's albums `createdAt DESC`; client groups by localized month-year, newest at top. Scroll-down = back in time. One customer's album count is small (manual pipeline) — no pagination/virtualization.

### D7. Status labels and the frozen label map

DTO enum → card footer label (right-aligned): `backing_up` → "Backing up" · `awaiting_payment` → "Awaiting payment" · `completed` → "Backed up" · `cancelled` → "Cancelled". Detail button: completed → "Open in Google Photos"; awaiting_payment → "Pay"; cancelled → disabled "Cancelled" (no share URLs exist for cancelled albums — D1 suppression); backing_up → "Backing up…" non-link progress — except the narrow D2 delivered-but-not-quoted edge (`backed_up` + share exists + `not_quoted_yet`), where the delivered share URL renders "Open in Google Photos". Tests assert the label strings, not enum names. Known mislabel accepted for v1: the not-quoted-yet edge labels a delivered album "Backing up" (the share IS openable via the button).

### D8. Orphaned customer modules

Removing `DashboardPage` orphans: `src/app/billing-refresh.ts`, `src/app/components/LoadingBar.tsx`, `api.myBilling` + `CustomerBillingEntry` (DTO), and `test/billing-refresh.test.ts`. **Delete the three client modules and their test.** `/api/me/billing` + `customerBillingEntries` + their server test remain as deliberate staged cleanup (a later change removes them; this delta already removes their spec basis — accepted: they become dead code at archive). `--animate-loading-slide` is removed with `LoadingBar` (its only consumer) — task 2.2's "preserve keyframes" applies to the theme swap, task 4.5 removes the keyframes after; ordering matters.

**Customer sign-out: accepted v1 regression.** `SignOutButton` survives (admin uses it), but customers get no sign-out control on any route in v1 ("later" per user). Recorded here and in proposal Non-Goals so the regression is deliberate, not an oversight.

## Risks / Trade-offs

- **[Schema permits N shares per source; presentation wants 1 primary]** → DTO keeps all shares for non-cancelled albums (no visibility regression); "primary = latest id" is presentation-only. A future write-time 1:1 constraint is backlog.
- **[Cancelled albums previously guaranteed share suppression]** → Preserved: cancelled albums emit `shareLinks: []` (D1/D2), keeping "a `gp_share` link whose source is cancelled MUST NOT appear in any customer feed" true even though the `me.ts:42` filter that enforced it as a side effect is removed.
- **[Awaiting-payment/backing-up albums have no share yet]** → title/description fall back to the source row; `shareLinks` empty; button shows non-link state. Explicit in DTO mapping.
- **[Legacy quotes (v1/no breakdown) can't show per-tier charges]** → Spec'd honesty caption; counts-only display.
- **[Derived status drift between list and admin]** → Single server-side derivation composing the exported `deriveBillingState`.
- **[Column rename window on D1]** → Old worker querying `links.note` against the renamed column 500s briefly (both orders break briefly). Acceptable for a single-admin deployment; apply migration immediately before deploy, keep window small.
- **[Sticky headers + grouped radii interaction]** → Group container owns radii (D5), headers outside the card group; verified in the mobile pass.
- **[Removing the billing feed loses payment history]** → Accepted; billing-history view is backlog.
- **[Frozen counts ≠ live ledger after post-payment content changes]** → Intended (D1): displayed counts always match the frozen price; `awaiting_updated_quote` signals re-issue pending.

## Migration Plan

1. **Migration**: drizzle migration renaming `links.note` → `links.description` (with snapshot/journal); local, then `pnpm db:migrate:remote` immediately before deploy.
2. **Backend**: reshape `/api/me/sources` (album DTO, composed status, cancelled included, latest-issued-quote join + `parseItemBreakdown`); POST accepts `description`; link-note rename in `links.ts`/admin DTOs (payments note excluded).
3. **Theme**: swap color tokens only in `index.css` (D4); add container tokens.
4. **Frontend**: replace `DashboardPage` with album list; add `/albums/$id`; FAB/bottom-sheet/grouped-card components; delete D8 orphans; customer UI stops calling `/api/me/billing`.
5. **Tests**: update API tests — including inverting `test/api.test.ts:672-693` (cancelled absent → cancelled present with status) and `test/api.test.ts:636` (`note:` → `description:`) — plus derived-status matrix and breakdown parsing. Manual visual pass per task 6.1 (no component-test tooling in repo; not adding any).
6. **Rollback**: redeploy previous version + reverse rename migration.

## Open Questions

1. **"Pay" button destination** — no customer payment flow exists (payments are admin-recorded). **RESOLVED (task 5.6):** per user decision, the Pay button renders the owed state but performs no action in v1 — it stays a deliberate no-op (no contact link, dialog, or tooltip); a destination remains backlog.
2. **Exact seed hex + container token values** — picked at implementation from the generated palette (D4); recorded in `index.css`.
3. **Empty-state copy and illustration composition** — simple SVG + one line; finalized in implementation.
4. **`/dashboard` vs `/` for the album list** — assumed to replace `/dashboard` (existing auth-guarded customer route); `/` stays the public landing.
