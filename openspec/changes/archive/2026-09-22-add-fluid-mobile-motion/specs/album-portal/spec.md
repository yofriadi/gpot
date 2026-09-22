# Album Portal (Delta Spec)

Adds the motion layer to the album-centric customer experience: continuity between the album list and the album detail route, feedback on the card itself, and the data availability that makes both possible.

This capability is introduced by the pending `redesign-customer-album-portal` change, which is implemented but not yet archived. Every requirement here is therefore ADDED; none modifies that change's text, and this change stacks on it.

## ADDED Requirements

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
