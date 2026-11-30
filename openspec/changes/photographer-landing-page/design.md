## Context

`gpot` currently renders a minimal 74-line stub at `src/app/routes/index.tsx` using `staticData: { prerender: true }`. The backend infrastructure already implements fine-grained, byte-based and resolution-based rate cards (clean-room 4-tier photo bucket model and video duration multipliers with byte ceilings, documented in `docs/pricing-reference.md`), Cloudflare D1/KV storage, and Google Photos shared link management.

The business is shifting focus to B2B photography clients (wedding photographers, sports event coordinators, portrait studios, and high-volume media creators). The landing page must speak directly to these commercial users, explain the economics (one-time fee vs. unending Google One / Dropbox / gallery subscriptions), highlight Google Photos client deliverables, and address the current operational model: media ingestion is manually verified by the operator, requiring transparent, trust-building confidentiality and privacy guarantees. The visual presentation must embody Google's Material 3 / Material You Expressive design language, matching the app's existing theme tokens.

## Goals / Non-Goals

**Goals:**

- Deliver a comprehensive, high-converting B2B landing page at `/` tailored for sports, wedding, and event photographers.
- Maintain build-time SSR prerendering (`staticData: { prerender: true }`) with zero runtime data-fetching latency or layout shift.
- Implement Material 3 / Material You Expressive design standards: expressive container radii (`rounded-2xl`, `rounded-3xl`, `rounded-full`), tonal surfaces (`bg-card`, `bg-secondary-container`, `bg-tertiary-container`), and dual typography (Figtree headings, Inter sans body).
- Provide a clear, honest privacy and confidentiality section detailing the current human-verified workflow and data retention guarantees.
- Illustrate the 4-tier photo rate card and video pricing with real break-even metrics against recurring Google One subscriptions.
- Include a responsive FAQ accordion and clear conversion paths to `/login` and sample album inspection.

**Non-Goals:**

- Creating a self-service customer registration flow (user onboarding remains admin-seeded / invited via email code login).
- Building an interactive quote generator requiring Google Drive OAuth on the public page (quoting occurs after folder submission).
- Altering existing authenticated routes (`/dashboard`, `/albums/$id`, `/admin`).

## Decisions

### Decision 1: Single Prerendered Route with Dedicated Section Components

- **Approach**: Keep the entire landing page within `src/app/routes/index.tsx` (or split into focused subcomponents in `src/app/components/landing/` if line count exceeds maintainable bounds) while preserving `staticData: { prerender: true }`.
- **Alternatives Considered**:
  - _External CMS or separate Astro / Next.js static marketing site_: Introduces separate repository, extra deployment complexity, and domain routing splits.
  - _Dynamic server-rendered page_: Unnecessary overhead and slower time-to-first-byte (TTFB); the marketing content and rate card baseline are static.
- **Rationale**: Keeping the landing page in TanStack Start keeps the codebase unified, uses the same Vite/Tailwind v4 pipeline, benefits from instant Cloudflare Workers edge caching, and preserves full theme token parity.

### Decision 2: Material 3 Expressive Visual Language

- **Approach**: Use Google’s M3 Expressive design tokens already configured in `src/app/index.css`:
  - **Surfaces**: Distinct tonal tiers (`bg-background`, `bg-card`, `bg-secondary-container/40`, `bg-tertiary-container/30`).
  - **Shapes**: Expressive M3 radii (`rounded-2xl`, `rounded-3xl`, and pill buttons `rounded-full`).
  - **Typography**: Figtree Variable for headings (`font-heading tracking-tight`) and Inter Variable for UI/body text (`font-sans`).
  - **Color Highlights**: Warm Google-Photos seed palette accents (`text-primary`, `bg-primary`, and status container tones).
- **Alternatives Considered**:
  - _Generic Tailwind SaaS template (dark zinc cards with bright blue gradients)_: Clashes with the existing M3 customer portal (`AlbumListPage.tsx`) and loses the Google Photos aesthetic alignment.
- **Rationale**: M3 Expressive creates immediate visual harmony with Google Photos (the target platform where deliverables live) and establishes an authentic, polished brand identity.

### Decision 3: Honest Privacy & Manual Operations Framing

- **Approach**: Explicitly frame the current manual ingestion as "White-Glove, Human-Verified Migration" rather than attempting to disguise it as an automated black box. Highlight that the operator personally oversees integrity checks, guarantees zero permanent secondary storage, applies strict confidentiality (client shoot NDA-compliant), and cleans staging immediately.
- **Alternatives Considered**:
  - _Not mentioning manual handling_: Risky; if users discover human intervention later, trust is broken.
  - _Framing manual handling as a limitation_: Undervalues the benefit; for high-stakes events like weddings or athletic championships, having an expert verify that no RAW or 4K video is corrupted during transfer is a strong premium selling point.
- **Rationale**: Transparency breeds confidence among professional studios who guard client trust above all else.

### Decision 4: Accessible FAQ via Native `<details>` / `<summary>` or Lightweight React State

- **Approach**: Use native HTML5 `<details>` and `<summary>` styled with M3 container tokens and smooth marker transitions, or a lightweight stateful accordion with full keyboard navigation and ARIA attributes.
- **Alternatives Considered**:
  - _Heavy external accordion package_: Violates the minimalism ladder; native HTML or 15 lines of React easily fulfills the requirement without dependencies.
- **Rationale**: Guarantees zero JavaScript payload overhead, perfect search-engine indexability, and platform-native accessibility.

### Decision 5: Dynamic Rotating Hero Headline ("event galleries" / "wedding moments" / "game-day shots")

- **Approach**: Implement a lightweight stateful or CSS-driven word cycler inside an M3 expressive pill container (`bg-secondary-container text-on-secondary-container rounded-full px-3 py-1 inline-flex`). Static build-time prerender defaults to "event galleries" ensuring zero layout shift or hydration mismatch. When `prefers-reduced-motion` is active, the animation is suppressed and displays the default deliverable without rotation.
- **Alternatives Considered**:
  - _Static single noun (e.g. "event photos")_: Fails to immediately capture the specific dual appeal for wedding photographers vs. sports organizers.
  - _Heavy external typing/ticker library_: Violates the minimalism ladder; a 10-line `useEffect` interval with a smooth CSS cross-fade accomplishes this with zero external bundles.
- **Rationale**: Delivers an engaging, premium first impression that speaks directly to wedding, sports, and commercial event photographers within the first viewport.

## Risks / Trade-offs

- **[Risk] Privacy disclosure could deter hyper-sensitive clients** → _Mitigation_: Frame human oversight around data integrity, white-glove event handling, zero data retention, and strict confidentiality agreements.
- **[Risk] Prerendered rate card drifting if rates change** → _Mitigation_: Rate card figures on the landing page reference the canonical v4 rates documented in `docs/pricing-reference.md`. If a rate card revision occurs, the static page rebuilds with the deploy.
- **[Risk] Landscape notch overlap on mobile** → _Mitigation_: Respect existing design decision D7 (`viewport-fit=cover` with `pb-[env(safe-area-inset-bottom)]` and responsive `px-4 sm:px-6 md:px-8` horizontal gutters).

## Migration Plan

1. Develop the landing page sections adhering to the M3 Expressive design tokens.
2. Verify typechecking (`pnpm run typecheck`), linting (`pnpm run lint`), and formatting (`pnpm run format`).
3. Run existing tests (`pnpm test`) to confirm no regressions on workerd runtime or prerender pipelines.
4. Deploy via `pnpm run deploy` (automatically prerenders `/` at build time).

## Open Questions

- _None_: The target audience (wedding, sports, event photographers), operational model (human-assisted migration with strict privacy), and design system (M3 Expressive) are clearly defined.
