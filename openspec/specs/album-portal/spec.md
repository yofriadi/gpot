# Purpose

Album-centric, mobile-first Material Design 3 customer experience: grouped album card list, FAB + bottom-sheet submission, and a deep-linkable album detail route. Succeeds `customer-portal` for the customer-facing UI; where the two conflict, this spec takes precedence.
## Requirements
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

The album list page SHALL present an M3 floating action button (72dp, squircle shape, plus icon) docked at the bottom-right. Activating it SHALL open a modal M3 bottom sheet (rounded top corners, drag handle, dimmed scrim) containing a concise supported-file notice (listing supported image/RAW and video extensions and noting that system/non-media files are ignored), exactly three labeled outlined fields — "Google Drive folder link", "Album title", "Description" — and one submit button. Submitting SHALL create the submission with the session customer as owner (never from the request body), close the sheet on success, and surface validation errors inline on failure.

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

The album list and detail pages SHALL render lightweight loading and error states. When the customer has no albums, the album list SHALL render a no-albums empty state composed of: a decorative SVG illustration generated by the same seeded-illustration module as the detail-page hero (deterministic and M3-toned; the empty state uses a fixed seed, unlike the hero's per-album seed), a short line of empty-state copy inviting the customer to back up their first folder, and — only when an example album URL is configured — a "See an example" button rendered below the illustration and copy. When no example album URL is configured, the empty state SHALL render without the example button. The example button SHALL open a modal confirmation dialog before navigating anywhere. The dialog SHALL warn the customer that if they join the example album with their Google account, their account (name and profile photo) will be visible in the joined album, and SHALL present a confirm action and a cancel action. Confirming SHALL open the example Google Photos album in a new browser tab and close the dialog; cancelling SHALL dismiss the dialog without navigating. The example album URL SHALL come from a single owner-configured value (a shared config constant set up beforehand by the owner), not from customer input. The detail route SHALL render not-found for malformed, unknown, or foreign album ids.

#### Scenario: Brand-new customer

- **WHEN** a customer with no albums opens the album page
- **THEN** a seeded SVG illustration and one line of empty-state copy render in place of the card list

#### Scenario: Customer with no albums, example configured

- **WHEN** a customer with no albums opens the album page and an example album URL is configured
- **THEN** a seeded SVG illustration, one line of empty-state copy, and a "See an example" button render in place of the card list

#### Scenario: Customer with no albums, no example configured

- **WHEN** a customer with no albums opens the album page and no example album URL is configured
- **THEN** the illustration and copy render without the "See an example" button

#### Scenario: Example button opens the privacy warning

- **WHEN** the customer taps "See an example" in the empty state
- **THEN** a modal dialog opens explaining that joining the example album with their Google account makes their account name and profile photo visible in the joined album, and no navigation has occurred yet

#### Scenario: Confirming continues to the example album

- **WHEN** the customer confirms in the privacy-warning dialog
- **THEN** the owner-configured example Google Photos album opens in a new browser tab and the dialog closes

#### Scenario: Cancelling keeps the customer on the page

- **WHEN** the customer cancels or dismisses the privacy-warning dialog
- **THEN** the dialog closes, the customer stays on the album page, and no external navigation occurs

#### Scenario: Detail fetch failure

- **WHEN** the album data fetch fails on the detail route
- **THEN** an error state renders instead of a blank or partial page

### Requirement: Album list and detail transition continuously

Navigating between the album list and an album's detail route SHALL animate as a continuous transformation rather than an instant swap, using the native View Transitions API driven by the router. Two element pairs SHALL carry the transition, using elements that already exist on both screens — no artwork is added to the album cards:

- the tapped card's surface SHALL expand into the detail page's full-bleed top area (container transform),
- the album title, rendered on both the card and the detail page, SHALL move and scale from its card position into the detail heading (shared element).

Transition names SHALL be unique per album so that exactly one element in the document claims each name. Remaining content SHALL cross-fade and slide with direction taken from the navigation: where the browser supports view transition types, forward (list to detail) and back (detail to list) SHALL be visually distinct and SHALL use the same path in opposite directions; where it does not, the transition SHALL still run with a single direction-independent animation. Browser and system back — the back button, the iOS edge swipe, the Android back gesture — SHALL receive the same back-direction transition.

The transition SHALL NOT be attempted when there is no previous state to transition from: a cold load, a hard reload, or a deep link to `/albums/$id` renders the detail page directly. Where the browser does not support the View Transitions API, navigation SHALL proceed immediately with no animation and no error. The floating action button and any other fixed chrome SHALL NOT be captured as part of the transition.

#### Scenario: Tapping a card expands into the detail page

- **WHEN** a customer taps an album card in the list
- **THEN** the card surface grows into the detail page's top area while the album title moves from its position on the card into the detail heading, and the rest of the list fades out as the detail content fades in

#### Scenario: Back reverses the same path

- **WHEN** the customer leaves the detail page using the browser back button, the iOS edge swipe, or the Android back gesture
- **THEN** the detail page contracts back into the card's position in the list and the list is restored at its previous scroll offset

#### Scenario: Deep link renders without a transition

- **WHEN** a customer opens `/albums/$id` directly, or reloads the detail page
- **THEN** the detail page renders normally — through its loading state if the album data is not yet available — with no transition attempted

#### Scenario: Unsupported browser navigates normally

- **WHEN** the customer navigates between list and detail in a browser that does not expose `document.startViewTransition`
- **THEN** navigation completes instantly, both pages are fully functional, and nothing throws

#### Scenario: Reduced motion keeps continuity without movement

- **WHEN** the OS has "Reduce motion" enabled and the customer navigates between list and detail
- **THEN** the change between pages is a short cross-fade rather than a container transform or slide, and navigation still completes

### Requirement: Album cards respond to touch

An album card SHALL give immediate feedback on press, using its own `:active` state with a named-property transition of 100–160ms on the motion tokens, so the response begins when the finger lands rather than when it lifts. The card SHALL NOT depend on the browser's default tap highlight, which the platform baseline removes. Press feedback SHALL be a subtle scale or surface change and SHALL NOT move the card out of its position in the group, since cards in a month section form one contiguous stack.

#### Scenario: Card responds on touch-down

- **WHEN** a customer presses and holds an album card without lifting
- **THEN** the card shows its pressed state immediately, and releases the state when the touch ends or moves away

#### Scenario: Press feedback preserves the group

- **WHEN** a card in the middle of a month group is pressed
- **THEN** the neighboring cards and the sticky month header do not shift, and the group's corner-radius pattern is unchanged

### Requirement: Album data is available synchronously on navigation

The customer's album data SHALL be cached client-side so that navigating between the album list and a detail route renders real content in the same commit as the navigation, rather than a loading state — in **both** directions. The cache SHALL be read as the initial state of the album list and of the detail route, so that returning to the list restores its cards immediately instead of showing a loading state to the returning transition; and it SHALL be written on every successful album-list load, on background revalidation, and when a new submission is added. Both routes SHALL still revalidate so a stale cache is corrected without a visible loading state.

The cache SHALL be written only outside render — in effects, event handlers, or client-only route guards — so that a server render and a fresh client render both observe the same empty initial state.

A cold load with an empty cache — a hard reload or a deep link — SHALL fall back to the existing loading state and error handling, including the not-found view for a non-numeric, unknown, or foreign-owned id, without revealing whether the album exists. A **non-empty** cache that does not contain the requested id SHALL also render the loading state until the first revalidation resolves, and only then fall through to the not-found view. The cache SHALL be cleared at session boundaries — on redirect to login and on successful sign-in — so one customer never sees another's cached albums. The cache SHALL NOT change the API surface, the album DTO, or the ownership rules: it holds only what `GET /api/me/sources` already returned for the session customer.

#### Scenario: Detail renders immediately from the list

- **WHEN** a customer taps a card for an album the list has already loaded
- **THEN** the detail page's title, illustration, price, and breakdown are present in the first paint of the new route with no loading state in between

#### Scenario: Stale cache is corrected quietly

- **WHEN** the cached album data differs from what a background revalidation returns
- **THEN** the detail page updates to the fresh data without flashing a loading state and without a second transition

#### Scenario: Back navigation restores the list immediately

- **WHEN** a customer leaves the detail page using any back affordance
- **THEN** the album list renders its cards in the first paint of the restored route — no loading state — at its previous scroll offset, so the returning transition has a card to pair with

#### Scenario: Unknown id in a stale cache

- **WHEN** a customer opens `/albums/$id` for an id that is absent from a non-empty cache
- **THEN** the loading state renders until revalidation resolves, and only a confirmed-absent, unknown, or foreign-owned id then renders the not-found view

#### Scenario: Cache does not cross customers

- **WHEN** a session ends and a different customer signs in within the same page lifetime
- **THEN** the previous customer's cached albums are cleared before the new list renders, and no cached title, price, or status from the prior session is displayed

#### Scenario: Cold load still handles every state

- **WHEN** a customer opens `/albums/$id` with an empty cache and the fetch fails, or the id is unknown or belongs to another customer
- **THEN** the error state with retry, or the not-found view, renders exactly as before this change

### Requirement: Album feed revalidates while a quotation can still land

The album list and album detail routes SHALL revalidate the album feed in the background while at least one album has status `backing_up`, so that a quotation issued by the submission- or share-triggered first-pass kick becomes visible without a manual reload or navigation. Revalidation SHALL pause while the page is hidden and SHALL revalidate exactly once when the page becomes visible or the window regains focus — returning to a tab fires both a visibility change and a window focus event, and those SHALL be de-duplicated into a single request. Because `backing_up` is also the status of an album whose inspection failed and which does not resolve on its own, polling SHALL back off from its initial fast interval to a slower heartbeat after a fixed window measured from the start of the in-flight episode — NOT from the last visibility transition, which would restart the fast window on every tab switch — and SHALL stop entirely once no album is `backing_up`. Polling SHALL also back off and then stop after repeated revalidation failures, because a silent revalidation shows the customer nothing and would otherwise continue indefinitely against an expired session or an unreachable worker.

A background revalidation SHALL be silent. It MUST NOT set the error state, MUST NOT reset a confirmed not-found to the loading state, and MUST NOT replace rendered content because one revalidation failed. A *successful* revalidation SHALL clear an error left by an earlier failure, the fresh list being authoritative. A background revalidation whose response predates a local mutation — a submission that completed while the request was in flight — SHALL be discarded rather than applied, so it cannot remove the newly created album from the list or from the client cache. Together these preserve "Album data is available synchronously on navigation": no visible loading state over rendered content, no replayed card entrance animation, and the cache write that requirement already mandates on background revalidation.

Revalidation MUST NOT change the API surface, the album DTO, the status derivation, or the ownership rules.

#### Scenario: Price appears without a reload

- **WHEN** a customer submits a folder and the kick quotes it while they are still on the album list or its detail route
- **THEN** the album moves from `backing_up` to `awaiting_payment` with its price on the next revalidation, with no reload, no navigation, and no visible loading state

#### Scenario: A submission is not erased by an in-flight poll

- **WHEN** a background revalidation is already in flight and the customer submits a new folder, so that response was built before the new album existed
- **THEN** the response is discarded, the new album remains on the list and in the client cache, and its entrance animation plays exactly once

#### Scenario: Polling stops once nothing is in flight

- **WHEN** every album on the feed is `awaiting_payment`, `completed`, or `cancelled`
- **THEN** no timer is running, and the feed revalidates only on mount, on navigation, and when the page becomes visible or the window regains focus

#### Scenario: Tab switching does not restart the fast interval

- **WHEN** an album stays `backing_up` because its inspection failed and no admin has retried it, and the customer switches away and back more often than the fast window lasts
- **THEN** revalidation still backs off to the heartbeat once the window measured from the start of that in-flight episode has elapsed, and runs not at all while the page is hidden

#### Scenario: A failed poll leaves rendered content alone

- **WHEN** a background revalidation fails while albums are already rendered
- **THEN** the rendered content stays as it was — no error state replaces it and no not-found is asserted — and polling continues at a backed-off interval, stopping after repeated failures

#### Scenario: A later success clears a stale error

- **WHEN** an initial load failed and a subsequent background revalidation succeeds
- **THEN** the error state is cleared and the route renders what the fresh list supports, including the not-found view for an id that list provably lacks

