## ADDED Requirements

### Requirement: B2B Photography Value Proposition

The system SHALL display a public landing page at route `/` structured specifically for professional photography businesses (wedding photographers, sports photographers, event studios, and media creators). The landing page MUST articulate the core value proposition: permanent client deliverables in Google Photos without ongoing monthly cloud storage subscriptions, and without consuming the studio's or client's personal Google Drive/Photos quota. The hero section SHALL feature an expressive dynamic rotating headline cycling through target shoot deliverables: "The best way to share your [event galleries / wedding moments / game-day shots]".

#### Scenario: Studio visits landing page

- **WHEN** an unauthenticated visitor navigates to `/`
- **THEN** they see an above-the-fold hero section featuring a dynamic rotating headline cycling through event galleries, wedding moments, and game-day shots, positioning the service as a one-time payment backup and delivery solution for photography businesses, contrasting one-time job fees against recurring monthly cloud storage rent.

### Requirement: 3-Step Studio Workflow Presentation

The landing page SHALL detail the 3-step client delivery workflow from Google Drive ingestion to Google Photos shared album:

1. Studio shares a Google Drive folder link containing the event photos/videos.
2. The service inspects metadata, validates integrity, and provides a transparent quote.
3. The studio receives a dedicated Google Photos shared album link ready to deliver to clients.

#### Scenario: Visitor reviews workflow

- **WHEN** a visitor reads the "How It Works" section
- **THEN** they see three sequenced steps explaining how raw or exported event folders turn into delivered Google Photos albums without manual local uploading from their client devices.

### Requirement: Transparent Rate Card and Break-Even Economics

The landing page SHALL present the rate card derived from the pricing engine: the 4-tier photo model (photos at ≤4 MP / 4–14 MP / 14–36 MP / >36 MP), video per billable minute with the ×1 / ×1.5 / ×2 resolution multipliers and a per-video byte ceiling, and storage charged per GB across the 30 / 100 / 400 GB bracket boundaries. The page MUST include a break-even comparison showing that one-time backup costs break even against the cheapest covering Google One plan in roughly 12 to 14 months. Photo rates, video rates, and break-even figures MUST be derived from the real pricing engine (`pricePhoto`, `priceVideo`, `bytesChargeIdr`) and the real Google One table (`GOOGLE_ONE_TIERS`), not hardcoded.

#### Scenario: Photographer evaluates pricing

- **WHEN** a photographer inspects the pricing section
- **THEN** they see the photo, video and storage rates the portal actually charges, the byte-ceiling explanation for long low-bitrate clips, and a per-capacity comparison of one-time cost against the monthly Google One price with the break-even month.

### Requirement: Human-Assisted Privacy and Confidentiality Disclosure

The landing page SHALL explicitly disclose that in the current operational phase, ingestion, inspection, and album generation are manually overseen and verified by the service operator. The landing page MUST prominently state the operator's privacy commitments:

1. Operator access is strictly limited to inspecting file metadata, verifying transfer integrity, and organizing Google Photos albums.
2. Content is never reused, monetized, or shared with third parties.
3. Temporary local staging is deleted immediately following confirmed backup.
4. Strict confidentiality applies to all client shoots (e.g. private wedding shoots, family portraits, and commercial sports events).

#### Scenario: Photographer reviews privacy policy and confidentiality

- **WHEN** a visitor navigates to the privacy and security section
- **THEN** they read an honest, explicit statement that migration is currently human-verified, accompanied by clear guarantees that media is handled with professional confidentiality and purged from temporary staging upon delivery.

### Requirement: Client Delivery and Google Photos Experience Highlights

The landing page SHALL showcase the viewing and sharing benefits clients receive via Google Photos shared albums, including AI-driven search (people, pets, places, activities), facial recognition grouping for easy athlete/guest discovery, smooth 4K video streaming, and cross-device availability (iOS, Android, Web) with no mandatory software installation.

#### Scenario: Photographer reviews client deliverables

- **WHEN** a visitor views the client experience section
- **THEN** they see visual feature cards highlighting facial recognition, instant search, and seamless sharing from any device.

### Requirement: Material 3 / Material You Expressive Design System

The landing page SHALL adhere to Material Design 3 Expressive guidelines, utilizing the project's existing design tokens:

- Tonal color roles (`--card`, `--secondary-container`, `--tertiary-container`, `--muted`, `--primary`).
- Expressive container geometry (`rounded-2xl`, `rounded-3xl`, and pill-shaped controls `rounded-full`).
- Dual typography hierarchy (Figtree for expressive headings, Inter for high-legibility body text).
- Safe area compatibility (`env(safe-area-inset-bottom)`) and responsive layout scaling across mobile and desktop viewports.

#### Scenario: Visitor views page on mobile or desktop

- **WHEN** the page is rendered across different viewport sizes and orientations
- **THEN** cards, pills, buttons, and layouts adjust fluidly with M3 Expressive radii and tonal contrast, while respecting viewport safe-area insets.

### Requirement: Navigation, Sample Album, and Objection FAQ

The landing page SHALL provide intuitive navigation and conversion paths:

- Direct primary action linking to `/login` ("Sign in" / "Client Portal").
- Secondary action linking to a live sample Google Photos album behind a clear privacy notice (using `VITE_EXAMPLE_ALBUM_URL` with a secure fallback).
- An interactive FAQ section addressing common commercial objections: client quota impact, RAW/high-resolution format handling, delivery timelines, payment methods (QRIS / manual transfer), and future automated roadmap.

#### Scenario: Visitor clicks sample album

- **WHEN** a visitor clicks "View Sample Album"
- **THEN** they are directed to the designated sample Google Photos album to experience client delivery firsthand.

#### Scenario: Visitor expands FAQ item

- **WHEN** a visitor clicks on a question in the FAQ section
- **THEN** the corresponding answer expands to clarify that deliveries consume zero client quota and that photos remain accessible indefinitely without ongoing monthly fees.
