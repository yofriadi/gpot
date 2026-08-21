## ADDED Requirements

### Requirement: Two registered link types

The system SHALL store links of exactly two types: `source` (a Drive or other link a customer shared with the admin for backup) and `gp_share` (a Google Photos share link created by the admin). Every link MUST store a URL and a title; an optional note is allowed. URLs MUST be valid absolute `https://` URLs.

#### Scenario: Add GP share link

- **WHEN** the admin adds a link of type `gp_share` with a title and a valid https URL
- **THEN** the link is stored and appears in the link list

#### Scenario: Add source link

- **WHEN** the admin adds a link of type `source` with a title and a valid https URL
- **THEN** the link is stored with initial status `new`

#### Scenario: Invalid URL rejected

- **WHEN** the admin submits a link whose URL is not a valid absolute https URL
- **THEN** the system rejects the entry with a validation error

### Requirement: Source link records the sharing customer

A `source` link SHALL record the customer who shared it (`customer_id`, required for `source` links). The admin SHALL be able to set it on creation or edit, and filter the link list by customer.

#### Scenario: Source created with customer

- **WHEN** the admin creates a source link and selects a customer
- **THEN** the link stores that customer and shows it in the link list

#### Scenario: Source without customer rejected

- **WHEN** the admin submits a source link without a customer
- **THEN** the system rejects the entry with a validation error

#### Scenario: Filter by customer

- **WHEN** the admin filters the link list by a customer
- **THEN** only links belonging to that customer (source ownership or gp_share assignment) are returned

### Requirement: Source link status pipeline

Source links SHALL have statuses `new`, `backing_up`, `backed_up`, and `cancelled`. The admin MAY move a source link freely between any statuses, including into and out of `cancelled`. Statuses apply only to `source` links; `gp_share` links carry no status. The default admin link list SHALL exclude `cancelled` sources unless the filter explicitly includes them. (Status transitions are ungated in this change; the follow-up change `add-billing-and-metering` gates entry into `backing_up` on payment.)

#### Scenario: Advance status

- **WHEN** the admin sets a source link from `new` to `backing_up`, then to `backed_up`
- **THEN** each transition is persisted and visible in the link list

#### Scenario: Cancel and reopen

- **WHEN** the admin moves a source link to `cancelled`, then later back to `new`
- **THEN** both transitions are allowed and persisted

#### Scenario: Cancelled hidden by default

- **WHEN** the admin opens the default link list
- **THEN** links with status `cancelled` are not shown unless explicitly filtered for

### Requirement: Source-to-share traceability

A `gp_share` link MAY reference the `source` link it backs up; multiple share links MAY reference the same source. The admin SHALL be able to set and clear this reference.

#### Scenario: Link share to source

- **WHEN** the admin creates or edits a `gp_share` link and selects a source link
- **THEN** the association is stored and shown with both links

#### Scenario: Backed-up source shows its share links

- **WHEN** the admin views a source link that has associated `gp_share` links
- **THEN** all associated share links' titles and URLs are displayed

### Requirement: Assign share links to customers

The admin SHALL be able to assign one or more `gp_share` links to a customer and to remove assignments. Only `gp_share` links MUST be assignable.

#### Scenario: Assign link

- **WHEN** the admin assigns a `gp_share` link to a customer
- **THEN** the link appears in that customer's portal

#### Scenario: Unassign link

- **WHEN** the admin removes an assignment
- **THEN** the link no longer appears in that customer's portal; the link itself remains in the registry

#### Scenario: Source link not assignable

- **WHEN** the admin attempts to assign a `source` link to a customer
- **THEN** the system rejects the operation

### Requirement: Admin link listing and maintenance

The admin SHALL be able to list all links filtered by type, status, and assigned customer; edit title, note, and URL; and delete links. Deleting a link MUST remove its assignments and clear any source references pointing to it.

#### Scenario: Filtered listing

- **WHEN** the admin filters the link list by type `source` and status `backing_up`
- **THEN** only matching links are returned

#### Scenario: Delete assigned link

- **WHEN** the admin deletes a `gp_share` link that is assigned to customers
- **THEN** the link and all its assignments are removed, and audit entries for the deletion exist

### Requirement: Audit of link events

The system SHALL write append-only audit log entries for link create, edit, status change, assign, unassign, and delete, recording the acting admin, action, target link (and customer for assignments), and timestamp.

#### Scenario: Link events recorded

- **WHEN** the admin creates or edits a link, changes a source link's status, assigns or unassigns a link, or deletes a link
- **THEN** an audit entry with actor, action, target, and timestamp exists and is visible in the admin audit listing
