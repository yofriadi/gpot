# Album Portal (Delta Spec — New Capability)

Album-centric, mobile-first Material Design 3 customer experience: grouped album card list, FAB + bottom-sheet submission, and a deep-linkable album detail route. Succeeds `customer-portal` for the customer-facing UI; where the two conflict, this spec takes precedence.

## ADDED Requirements

### Requirement: Album card list layout

The customer album page SHALL be a mobile-first Material Design 3 list whose primary scroll content begins approximately 25% from the top of the viewport (one-handed reachability pattern). The page SHALL present a large title "Your Shared Album" above the list. The page SHALL NOT render a month filter control, a separate billing section, an inline submission form, status badges, loading bars, raw album URLs, or a header-bar sign-out control.

#### Scenario: First paint on a phone viewport

- **WHEN** a customer with albums opens the album page on a mobile viewport
- **THEN** the first album card begins at roughly one quarter of the viewport height, the page title reads "Your Shared Album", and no filter control, billing section, or inline form is present

### Requirement: Month sections anchored at most recent album

Albums SHALL be grouped into month sections derived from each album's `createdAt`, ordered newest-first, each with a sticky month header (e.g. "February 2026") that remains visible while its section scrolls. The default view SHALL anchor at the most recently created album (top of the list); the user scrolls down to reach older months. There SHALL be no month picker or "jump to" UI.

#### Scenario: Default anchor

- **WHEN** a customer opens the album page
- **THEN** the topmost visible album is their most recently created album and its month header is shown

#### Scenario: Sticky month header

- **WHEN** the customer scrolls through a month section containing multiple albums
- **THEN** that month's label stays pinned at the top of the list until the next month section takes its place

### Requirement: Album card content and grouped corners

Each card SHALL represent one album (one submitted source link with its traced GPhotos share links; the latest share link is the primary). A card displays: the album title — always the source link's title (share-link titles default to their own URL and MUST NOT surface as album titles) — a multi-line description, and a footer row with left-aligned stats and a right-aligned status label. Stats come from the latest non-void issued quote: `N photo(s) · N video(s) · Rp amount` (singular for 1, plural otherwise, IDR formatting); when no issued quote exists the card footer omits stats entirely (no counts, no price). Cards in a month section SHALL form one M3 group (a small gap separates the cards; the shared radii pattern keeps them reading as a group): the first card has large rounded top corners, the last card large rounded bottom corners, middle cards minimal radius, and a lone card is fully rounded. Tapping a card SHALL navigate to that album's detail route and MUST NOT open the Google Photos URL directly.

#### Scenario: Footer stats and pluralization

- **WHEN** an album whose latest issued quote has 1 photo and 2 videos priced at Rp 28.000 renders
- **THEN** its footer reads "1 photo · 2 videos · Rp 28.000" on the left with the status label right-aligned

#### Scenario: Awaiting-payment album still shows price

- **WHEN** an album has an issued unpaid quote
- **THEN** its card footer shows the quoted counts and amount even though no payment has been made

#### Scenario: No quote yet omits stats

- **WHEN** an album has no issued quote
- **THEN** its card footer shows no photo/video counts and no price

#### Scenario: Grouped corner radii

- **WHEN** a month section renders three albums
- **THEN** the first card has large rounded top corners only, the last card large rounded bottom corners only, and the middle card minimal corner radius

#### Scenario: Lone card fully rounded

- **WHEN** a month section contains exactly one album
- **THEN** its card has all four corners large-rounded

#### Scenario: Delivered album keeps its submitted title

- **WHEN** an album has a delivered share link (whose stored title defaults to the share URL)
- **THEN** the card and detail page render the source link's submitted title, never the share URL

#### Scenario: Card navigates to detail

- **WHEN** a customer taps an album card
- **THEN** the app navigates to that album's detail route without opening any external URL

### Requirement: Status signaling via M3 surface color

Card surface color SHALL signal album status using M3 tonal roles: neutral surface for completed (share delivered and paid), tertiary container for awaiting payment, secondary container for backing up, and a muted error-toned surface for cancelled. Albums of every status SHALL appear in the same list, including cancelled albums. A cancelled album SHALL NOT expose its traced share links (cancellation revokes access; see "Cancelled album hides share links"). Status color MUST be accompanied by the text status label in the card footer (color is never the sole indicator).

#### Scenario: Awaiting payment card stands out

- **WHEN** an album awaiting payment renders in the list
- **THEN** its card uses the tertiary-container surface and its footer status reads as awaiting payment

#### Scenario: Cancelled album visible and muted

- **WHEN** an album has been cancelled
- **THEN** it remains in the customer's list with the muted/cancelled surface and a "cancelled" status label

#### Scenario: Cancelled album hides share links

- **WHEN** an album has been cancelled
- **THEN** its traced share links do not appear in the customer's album data and no Google Photos URL is reachable from the card or detail page

### Requirement: FAB and bottom-sheet submission

The album list page SHALL present an M3 floating action button (72dp, squircle shape, plus icon) docked at the bottom-right. Activating it SHALL open a modal M3 bottom sheet (rounded top corners, drag handle, dimmed scrim) containing exactly three labeled outlined fields — "Google Drive folder link", "Album title", "Description" — and one submit button. Submitting SHALL create the submission with the session customer as owner (never from the request body), close the sheet on success, and surface validation errors inline on failure.

#### Scenario: Open sheet and submit

- **WHEN** the customer taps the FAB, fills a valid https folder URL and title, and submits
- **THEN** the submission is stored for the session customer, the sheet closes, and the new album appears in the list

#### Scenario: Validation error stays in sheet

- **WHEN** the customer submits with an invalid URL or empty title
- **THEN** the sheet stays open with the error shown inline and no submission is created

### Requirement: Album detail route

Each album SHALL have a deep-linkable route (`/albums/$id`) so a customer can share or bookmark an individual album view. The route SHALL fetch the customer's albums and select by id; a non-numeric id, an unknown id, or an album owned by another customer SHALL render not-found without revealing existence or content. The route SHALL render: a full-bleed top image area (approximately 38% of the view height) containing a deterministic M3-toned SVG illustration derived from the album; a date row with the album's `createdAt` month-year on the left and the total price (latest non-void issued quote amount, when one exists) on the right; the album title; the multi-line description; a price breakdown section; and a single status-as-action button. No dedicated back/close control is required.

#### Scenario: Deep link to an album

- **WHEN** a customer opens `/albums/123` for their own album
- **THEN** the detail page renders the illustration, date-and-price row, title, description, price breakdown, and the status-appropriate action button

#### Scenario: Malformed or unknown id renders not-found

- **WHEN** a customer opens `/albums/abc` or an id not among their albums
- **THEN** the app renders its not-found view

#### Scenario: No cross-customer detail access

- **WHEN** a customer opens a detail route for an album owned by another customer
- **THEN** the system renders not-found and does not reveal the album's existence or content

### Requirement: Status-as-action button on detail page

The detail page SHALL render exactly one primary action button (filled M3, centered, pill-shaped) whose label and behavior encode the album status instead of a separate status text. Button behavior keys off share presence, billing settlement, and cancellation: "Open in Google Photos" when a share link is delivered and billing is settled (opens the primary share URL); "Pay" when payment is due (an issued quote is unpaid, or the latest quote is stale or paid-but-unsettled) — regardless of whether the share is delivered; a disabled "Cancelled" button for a cancelled album (cancelled albums expose no share URLs); a non-link progress state (e.g. "Backing up…") while no share link is delivered. The sole exception: when a share link is delivered but no quote has been issued yet (not-quoted-yet), the button SHALL still open Google Photos — billing is not yet in play, and access to the delivered album is not blocked.

#### Scenario: Completed album opens Google Photos

- **WHEN** a customer views a completed album's detail page and taps the action button
- **THEN** the primary share URL opens

#### Scenario: Awaiting payment shows Pay

- **WHEN** a customer views an album with an unpaid issued quote
- **THEN** the action button reads "Pay"

#### Scenario: Awaiting updated quote shows Pay

- **WHEN** a customer views an album whose latest non-void quote is stale, or paid while billing is unsettled
- **THEN** the action button reads "Pay"

#### Scenario: Delivered but not quoted still opens

- **WHEN** an album's share link is delivered but no quote has been issued
- **THEN** the action button opens the share URL in Google Photos

#### Scenario: Cancelled album action disabled

- **WHEN** a customer views a cancelled album
- **THEN** the action button reads "Cancelled" and is disabled

#### Scenario: Backing-up album has no external link

- **WHEN** a customer views an album with no delivered share link
- **THEN** the action button presents a progress state and does not navigate anywhere

### Requirement: Album price breakdown

The detail page SHALL include a price breakdown section sourced from the latest non-void issued quote's frozen item breakdown (the same data the admin panel renders): per-tier photo and video counts with their charges, plus byte-bracket detail when present. The flat fixed-fee/items/bytes component split SHALL NOT be shown. The breakdown section SHALL be an independently scrollable region so that only this section scrolls and the rest of the page fits on one screen. Breakdown display distinguishes three states: v2 item breakdown → tier counts with charges; v1 breakdown → tier counts with a caption that per-item charges were not recorded; no breakdown (legacy pre-freeze rows) → counts from the quote totals with the same caption. When no issued quote exists, the section SHALL show only a not-quoted-yet state (no counts, no charges).

#### Scenario: Breakdown shows tiers

- **WHEN** a customer views an album whose latest issued quote has a v2 item breakdown
- **THEN** the breakdown lists photo tiers, video tiers with minutes, and their charges, without any fixed-fee component line

#### Scenario: Only breakdown scrolls

- **WHEN** the breakdown content exceeds the available space
- **THEN** only the breakdown region scrolls while the image, header, title, description, and action button remain in place

#### Scenario: Legacy quote honesty

- **WHEN** the album's latest issued quote predates frozen item breakdowns
- **THEN** the section shows available counts with a caption that per-item charges were not recorded

### Requirement: Album portal empty, loading, and error states

The album list and detail pages SHALL render lightweight loading and error states. The album list SHALL render a simple inline SVG illustration with a single line of copy when the customer has no albums. The detail route SHALL render not-found for malformed, unknown, or foreign album ids.

#### Scenario: Brand-new customer

- **WHEN** a customer with no albums opens the album page
- **THEN** an SVG illustration and one line of empty-state copy render in place of the card list

#### Scenario: Detail fetch failure

- **WHEN** the album data fetch fails on the detail route
- **THEN** an error state renders instead of a blank or partial page
