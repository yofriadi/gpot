# Link Management (Delta Spec)

Terminology rename (`note` → `description`) for source links, and the customer-presentation rule for multiple traced share links. The data model is unchanged.

## MODIFIED Requirements

### Requirement: Two registered link types

The system SHALL store links of exactly two types: `source` (a Drive or other folder link a customer shared for backup) and `gp_share` (a Google Photos share link created by the admin). Every link MUST store a URL and a title; an optional description is allowed on `source` links (`gp_share` links carry no description; their title is optional and defaults to the URL — a share link is just its link). URLs MUST be valid absolute `https://` URLs. The **source link is the source of truth** for a backup: the admin link list is a list of source links (the backup pipeline), and `gp_share` links exist as the backed-up outcomes traced to a source — they are created from a source, not as standalone entries.

#### Scenario: Add source link on a customer's behalf

- **WHEN** the admin adds a `source` link (Drive folder URL, title, optional description) and selects the owning customer
- **THEN** the link is stored with initial status `backing_up` and appears in the link list

#### Scenario: Add GP share link from a source

- **WHEN** the admin adds a `gp_share` link from an existing source with only a valid https URL
- **THEN** the link is stored traced to that source (title = URL when no title is given) and appears among the source's backed-up links

#### Scenario: Invalid URL rejected

- **WHEN** the admin submits a link whose URL is not a valid absolute https URL
- **THEN** the system rejects the entry with a validation error

### Requirement: Source-to-share traceability

Every `gp_share` link SHALL reference the `source` link it backs up; multiple share links MAY reference the same source. The reference is set when the share link is created from a source and MUST NOT be changed afterward (a wrong share link is superseded by creating a new one). A source view SHALL show all its share links — as bare GP links (clickable URLs), without any per-share management UI. In customer-facing presentation (see `album-portal`), all traced share links remain visible on a non-cancelled album, and the latest share link (the superseding one) SHALL be treated as the album's primary share URL for card and detail-page actions; a cancelled album exposes no share links to the customer.

#### Scenario: Link share to source

- **WHEN** the admin creates a `gp_share` link from a source link
- **THEN** the association is stored and shown with both links

#### Scenario: Backed-up source shows its share links

- **WHEN** the admin views a source link that has associated `gp_share` links
- **THEN** all associated share links' URLs are displayed as plain links

#### Scenario: Superseded share remains visible to the customer

- **WHEN** a wrong share link is superseded by creating a new one on the same source
- **THEN** both shares remain visible on the album, and the newest share is the primary URL used by card and detail actions

#### Scenario: Cancelled source revokes customer share visibility

- **WHEN** a source link is cancelled
- **THEN** its traced share links no longer appear in the customer's album data

### Requirement: Source-centric admin link listing and maintenance

The admin link list SHALL list source links (the backup pipeline) filtered by status and owning customer — with no type filter, since the source is the source of truth. Each source row SHALL carry its traced `gp_share` links as bare links (`id`, `title`, `url`). The admin SHALL be able to edit title, description, and URL on `source` links. Links remain append-only (no delete); retirement is status `cancelled`. For `source` links, URL edits with billing history are governed by the `billing` capability (URL edits permitted only before any quote exists).

#### Scenario: Filtered listing

- **WHEN** the admin filters the link list by status `backing_up` or by owning customer
- **THEN** only matching source links are returned

#### Scenario: Bare share links in the source row

- **WHEN** the admin views the link list
- **THEN** each source row shows its GP share links as plain URLs with no assign/edit controls

#### Scenario: No delete path

- **WHEN** the admin looks for a way to delete a link, or a delete request reaches the API
- **THEN** no such operation exists; the only retirement for a source is status `cancelled`

#### Scenario: Source URL edit follows billing protections

- **WHEN** the admin edits a `source` link's URL
- **THEN** the operation is validated against the billing capability's source URL edit policy and rejected when it forbids the edit
