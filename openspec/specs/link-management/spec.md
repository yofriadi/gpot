# Purpose

Management and tracking of source backup links and Google Photos share links.

## Requirements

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

### Requirement: Source link status pipeline

Source links SHALL have statuses `backing_up`, `backed_up`, and `cancelled` — the `new` status no longer exists: sources start at `backing_up` the moment they are shared. ANY transition into `backing_up` (the only such transition after creation is a reopen from `cancelled`) SHALL require the source to be `billing_ok` (per the `billing` capability), enforced as a single conditional UPDATE on the source row (zero rows changed = billing rejection with a clear error). All other transitions SHALL be free. Statuses apply only to `source` links; `gp_share` links carry no status. The default admin link list SHALL show `cancelled` sources alongside active ones (cancelled sources retire in-place in the list), and SHALL flag sources blocked at the billing gate and sources with `billing_unsettled` set. Creating a `gp_share` link traced to a source SHALL automatically advance that source from `backing_up` to `backed_up` (idempotently — adding another share to an already-backed-up source changes nothing, and a cancelled source is never resurrected by a share), audited as a status change. Status transitions MUST be audit-logged.

#### Scenario: Submission starts backing up

- **WHEN** a customer (or the admin on their behalf) shares a source link
- **THEN** it is stored with status `backing_up` — there is no `new` status

#### Scenario: Share link completes the backup

- **WHEN** the admin creates a `gp_share` link for a source at status `backing_up`
- **THEN** the source automatically becomes `backed_up` and the status change is audited

#### Scenario: Share link never resurrects or duplicates

- **WHEN** the admin creates a `gp_share` link for a source that is already `backed_up`, or that is `cancelled`
- **THEN** the source's status is unchanged and no status-change audit entry is written

#### Scenario: Advance status manually

- **WHEN** the admin sets a billing-ok source link from `backing_up` to `backed_up`, then to `cancelled` and back
- **THEN** each transition is persisted and visible in the link list

#### Scenario: Billing gate blocks advance

- **WHEN** the admin attempts to reopen a source link that is not `billing_ok` from `cancelled` into `backing_up`
- **THEN** the system rejects the transition with a clear billing error

#### Scenario: Cancel and reopen

- **WHEN** the admin moves a source link to `cancelled` and later attempts to reopen it to `backing_up`
- **THEN** the reopen clears `billing_ok`, sets `billing_unsettled`, and the transition is rejected until a new quote is paid

#### Scenario: Cancelled sources visible by default

- **WHEN** the admin opens the default link list
- **THEN** links with status `cancelled` are shown alongside active ones, and sources blocked at the billing gate or with `billing_unsettled` set are visibly flagged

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

### Requirement: Audit of link events

The system SHALL write append-only audit log entries for link create, edit, and status change (including the automatic `backing_up` → `backed_up` advance caused by creating a share link), recording the acting admin (or the customer for their own source submissions), action, target link, and timestamp. There are no delete events because links are never deleted, and no assign/unassign events because assignment no longer exists.

#### Scenario: Link events recorded

- **WHEN** the admin creates or edits a link or changes a source link's status — or a customer submits a source link
- **THEN** an audit entry with actor, action, target, and timestamp exists and is visible in the admin audit listing
