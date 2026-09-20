# Billing (Delta Spec)

The standalone customer billing-entries feed is superseded by album-centric presentation in the new `album-portal` capability. The derived payment state model is preserved and reused; its surface moves onto the album card and detail page.

## MODIFIED Requirements

### Requirement: Customer billing visibility

Customers SHALL be able to view, for their own sources only: item counts, the latest issued quote's amount, and a derived payment state — `not quoted yet` (no non-void quote issued), `unpaid` (an active issued quote exists), `awaiting updated quote` (latest non-void quote is stale, or is paid while `billing_unsettled` is set), or `paid` (latest non-void quote paid, no unsettled flag). This information SHALL be surfaced album-centrically — on the album card (footer stats and status) and the album detail page (total price, item breakdown, status-as-action button) per the `album-portal` capability — rather than as a standalone billing-entries feed; no separate billing section is presented in the customer UI. Counts and amounts are the latest issued quote's frozen values, so displayed counts always match the displayed price. For customer presentation, `unpaid` and `awaiting updated quote` both surface as "awaiting payment"; the underlying four-state model is unchanged. Customers MUST NOT have any billing mutation capability.

#### Scenario: Customer sees their quote on the album

- **WHEN** a customer views an album with an issued quote
- **THEN** the quote's frozen item counts and amount are displayed on the card and detail page, for their own albums only

#### Scenario: Stale quote shows awaiting state

- **WHEN** a customer views an album whose latest non-void quote is stale
- **THEN** the album surfaces as awaiting payment rather than settled

#### Scenario: Customer cannot mutate billing

- **WHEN** a customer calls any billing mutation endpoint
- **THEN** the system returns 403
