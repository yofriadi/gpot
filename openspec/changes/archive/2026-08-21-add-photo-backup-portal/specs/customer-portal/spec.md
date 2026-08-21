## ADDED Requirements

### Requirement: Read-only customer view of assigned links

A customer SHALL see a dashboard listing exactly the `gp_share` links assigned to them, showing each link's title and URL. Customers MUST NOT be able to create, edit, delete, or assign any link, and MUST NOT see `source` links or links assigned to other customers.

#### Scenario: Customer sees their links

- **WHEN** a customer logs in and opens their dashboard
- **THEN** they see only their assigned `gp_share` links with title and URL

#### Scenario: No cross-customer visibility

- **WHEN** a customer queries the links API
- **THEN** results contain no links assigned to other customers and no `source` links

#### Scenario: Write attempts rejected

- **WHEN** a customer calls any link create/update/delete/assign API
- **THEN** the system returns 403

### Requirement: Opening links

Each link in the customer dashboard SHALL open the Google Photos share URL in a new browser tab. The system MUST NOT proxy, download, or render media itself.

#### Scenario: Open link

- **WHEN** a customer clicks a link on their dashboard
- **THEN** the browser opens the stored https URL in a new tab
