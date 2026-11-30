## Why

The current root route (`/`) is a generic placeholder with minimal consumer-oriented copy ("A small, personal service: you share a photo or video folder with us..."). The business is repositioning to target commercial and event photography businesses—such as wedding photographers, sports photography studios, marathon/event organizers, and high-volume media creators.

These businesses generate tens to hundreds of gigabytes per client event, face compounding monthly costs from cloud storage subscriptions (Google One, Dropbox, specialized gallery hosting), and need a simple, one-time payment way to deliver high-resolution, AI-searchable galleries to their clients without consuming the client's or studio's primary Google Drive storage. Furthermore, because media ingestion is currently handled manually by the operator before full automation in the future, the landing page must build trust through honest, explicit privacy and confidentiality disclosures, presented with an expressive Material 3 / Material You aesthetic aligned with the product's design tokens.

- **Subtractive Premise Filter:** Can this change be accomplished by removing dead code or relaxing an existing constraint rather than adding new abstractions? Yes; this change replaces the previous generic consumer landing page stub in `src/app/routes/index.tsx` rather than adding new routes, packages, or backend APIs, adhering to the 7-Rung Minimalism Ladder by utilizing existing Tailwind tokens, Base UI components, and static SSR.

## What Changes

- **Replace the root landing page (`/`)**: Transform `src/app/routes/index.tsx` from a minimal 3-card personal backup stub into a high-converting B2B landing page tailored for photographers and event studios.
- **Hero & Value Proposition**: Introduce targeted messaging with an expressive rotating headline ("The best way to share your [event galleries / wedding moments / game-day shots]"), focusing on one-time job fees vs. recurring cloud storage subscriptions, zero client storage impact, and client delivery through Google Photos shared albums.
- **Interactive Breakdown & Break-Even Comparison**: Showcase gpot's transparent 4-tier photo rate card (≤4MP, 4–14MP, 14–36MP, >36MP) and video duration pricing, illustrating how studios break even within 7–14 months compared to ongoing Google One plans.
- **Operator Privacy & Confidentiality Guarantee**: Clearly communicate that current backups are manually verified and transferred by the operator, backed by a strict zero-retention staging policy and confidentiality commitment.
- **Client Delivery & Feature Highlights**: Highlight the features clients gain when viewing deliverables in Google Photos (facial recognition, natural language search, cross-device apps, 4K streaming).
- **Material 3 / Material You Expressive Design**: Implement the landing page with M3 Expressive visual patterns (tonal surfaces, rounded-2xl/3xl container cards, pill buttons, responsive safe-area handling, Figtree/Inter typography).
- **FAQ & Call to Action**: Add an objection-handling FAQ addressing client quota, delivery workflow, RAW/high-res support, privacy, and payment, paired with clear CTAs linking to login/dashboard and an interactive example album.

## Capabilities

### New Capabilities

- `photographer-landing-page`: Public-facing landing page on route `/` tailored for photography businesses (wedding, sports, event), featuring M3 Expressive design, transparent pricing economics vs Google One, honest operator privacy disclosures, and client delivery benefits.

### Modified Capabilities

<!-- Existing capabilities whose REQUIREMENTS are changing (not just implementation). None: customer-portal, album-portal, and billing APIs are untouched. -->

## Impact

- **Affected code**: `src/app/routes/index.tsx` (overhauled into the comprehensive landing page component with modular sections).
- **APIs**: None (the landing page is prerendered static SSR at build time; existing auth, links, and billing endpoints remain unchanged).
- **Dependencies**: No new npm packages; uses existing Base UI, Tailwind CSS v4, Lucide/SVG icons, and `@theme` tokens.
- **Systems**: Prerendered build bundle on Cloudflare Workers.
