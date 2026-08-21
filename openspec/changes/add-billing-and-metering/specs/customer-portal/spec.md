## MODIFIED Requirements

### Requirement: Read-only customer view of traced share links

A customer SHALL see a dashboard listing their own `source` links, each with the `gp_share` links traced to it (traceability to an owned source is the sole visibility rule), plus billing entries for their own source links (source title, item counts, latest issued quote amount, derived payment state — no source URLs or admin-facing detail). Customers MUST NOT be able to edit or delete any link, MUST NOT see other customers' links or billing data, and MUST NOT see admin-facing billing detail. (Source titles are admin free text and are thereby visible to the owning customer.)

#### Scenario: Customer sees their links and billing entries

- **WHEN** a customer logs in and opens their dashboard
- **THEN** they see only their own sources with their traced `gp_share` links, plus billing entries for their own sources (title, counts, latest issued quote amount, derived payment state)

#### Scenario: No cross-customer visibility

- **WHEN** a customer queries the links or billing API
- **THEN** results contain no links or billing data of other customers and no source URLs

#### Scenario: Write attempts rejected

- **WHEN** a customer calls any link update/delete or billing mutation API
- **THEN** the system returns 403

### Requirement: Opening links

Each `gp_share` link in the customer dashboard SHALL open the Google Photos share URL in a new browser tab. The system MUST NOT proxy, download, or render media itself. This applies to `gp_share` links only; billing entries are informational and not navigable.

#### Scenario: Open link

- **WHEN** a customer clicks a `gp_share` link on their dashboard
- **THEN** the browser opens the stored https URL in a new tab
