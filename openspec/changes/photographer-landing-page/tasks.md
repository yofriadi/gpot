## 1. Landing Page Shell & Navigation

- [x] 1.1 Update `src/app/routes/index.tsx` header with Material 3 Expressive styling, brand mark, navigation anchors, and sign-in button linking to `/login`.
- [x] 1.2 Implement responsive container layout with safe-area bottom insets and M3 surface tokens (`bg-background`, `text-foreground`).

## 2. Hero & Value Proposition

- [x] 2.1 Author B2B-focused hero section with dynamic rotating headline ("The best way to share your [event galleries / wedding moments / game-day shots]") targeting wedding, sports, and event photography businesses. Extracted as `components/landing/RotatingHeadline.tsx`: prerender-safe first term, interval gated on `prefers-reduced-motion`, no live region.
- [x] 2.2 Add dual call-to-action buttons: primary "Open the portal" (to `/login`) and secondary "Explore a sample album" behind the same join-exposure warning the portal's empty state shows (`components/landing/SampleAlbumLink.tsx`).
- [x] 2.3 Build an M3 Expressive visual card mock-up displaying the Google Drive ingestion to Google Photos shared album transition, with seeded-illustration album tiles instead of remote images.

## 3. Workflow & Client Deliverables

- [x] 3.1 Implement the 3-step studio workflow section (Share Drive link, transparent quote & verification, deliver Google Photos album).
- [x] 3.2 Implement the Google Photos client experience showcase (facial recognition for guests/athletes, AI search, smooth 4K streaming, zero client quota usage).

## 4. Transparent Pricing & Economics

- [x] 4.1 Render the rate card derived from the pricing engine: clean-room 4-tier photo model (≤4 / 4–14 / 14–36 / >36 MP), video per billable minute at the ×1 / ×1.5 / ×2 resolution multipliers with the per-video byte ceiling, and progressive storage brackets at 30 / 100 / 400 GB in a continuous background container with internal dividers. Derived from `pricePhoto`, `priceVideo`, and `bytesChargeIdr`.
- [x] 4.2 Build the Google One break-even comparison, derived at module scope from `bytesChargeIdr` + `googleCostReference` + `breakevenMonths` so the published figures cannot drift from quote pricing (30 GB → 13 mo, 100 GB → 13 mo, 400 GB → 14 mo, 2 TB → 14 mo).

## 5. Human-Verified Privacy & Confidentiality

- [x] 5.1 Author the "A person runs your backup. Here is what that means." section with transparent disclosure of the operator verification workflow.
- [x] 5.2 Present the confidentiality commitments (seen only to be backed up, view-only Drive access, staging deleted after delivery, shoots confidential by default, NDA on request).

## 6. FAQ & Final Call-to-Action

- [x] 6.1 Implement an accessible, keyboard-friendly FAQ accordion (`<details>`/`<summary>`, no JS) addressing quota, file formats, delivery timing, who sees the photos, and payment.
- [x] 6.2 Implement the final call-to-action banner and clean M3 footer with portal links.

## 7. Verification & Quality Assurance

- [x] 7.1 Run typecheck (`pnpm run typecheck`) and linting (`pnpm run lint`); both clean.
- [x] 7.2 Verify rendered behaviour in headless Chrome at 430 / 834 / 1440 px: no horizontal overflow, no unstyled or invisible text, grids keep their column counts, the headline rotates, reduced motion stops the rotation, the sample-album dialog opens, and dark mode flips the palette.
- [x] 7.3 **Smoke Gate:** Run the full test suite (`pnpm test`): all tests pass, and `pnpm run build` prerenders `/` successfully.
  - **Deferred:** final pass

## Workflow follow-up

- Record that the page's hydration mismatch (`<Suspense fallback={null}>` vs the route element) predates this change — it reproduces on the original landing page — and is therefore not introduced or fixed here.
