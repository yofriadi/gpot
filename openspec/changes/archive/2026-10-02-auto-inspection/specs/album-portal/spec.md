# Album Portal

## ADDED Requirements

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
