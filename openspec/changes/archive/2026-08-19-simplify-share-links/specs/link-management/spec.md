## MODIFIED Requirements

### Requirement: Two registered link types

The system SHALL store links of exactly two types: `source` (a Drive or other folder link a customer shared for backup) and `gp_share` (a Google Photos share link created by the admin). Every link MUST store a URL and a title; an optional note is allowed on `source` links (`gp_share` links carry no note; their title is optional and defaults to the URL — a share link is just its link). URLs MUST be valid absolute `https://` URLs. The **source link is the source of truth** for a backup: the admin link list is a list of source links (the backup pipeline), and `gp_share` links exist as the backed-up outcomes traced to a source — they are created from a source, not as standalone entries.

#### Scenario: Add source link on a customer's behalf

- **WHEN** the admin adds a `source` link (Drive folder URL, title, optional note) and selects the owning customer
- **THEN** the link is stored with initial status `backing_up` and appears in the link list

#### Scenario: Add GP share link from a source

- **WHEN** the admin adds a `gp_share` link from an existing source with only a valid https URL
- **THEN** the link is stored traced to that source (title = URL when no title is given) and appears among the source's backed-up links

#### Scenario: Invalid URL rejected

- **WHEN** the admin submits a link whose URL is not a valid absolute https URL
- **THEN** the system rejects the entry with a validation error

### Requirement: Source link status pipeline

Source links SHALL have statuses `backing_up`, `backed_up`, and `cancelled` — the `new` status no longer exists: sources start at `backing_up` the moment they are shared. The admin MAY move a source link freely between any statuses, including into and out of `cancelled`. Statuses apply only to `source` links; `gp_share` links carry no status. The default admin link list SHALL exclude `cancelled` sources unless the filter explicitly includes them. **Creating a `gp_share` link traced to a source SHALL automatically advance that source from `backing_up` to `backed_up`** (idempotently — adding another share to an already-backed-up source changes nothing, and a cancelled source is never resurrected by a share), audited as a status change. (Status transitions are ungated in this change; the follow-up change `add-billing-and-metering` gates entry into `backing_up` on payment.)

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

- **WHEN** the admin sets a source link from `backing_up` to `backed_up`, then to `cancelled` and back
- **THEN** each transition is persisted and visible in the link list

#### Scenario: Cancelled hidden by default

- **WHEN** the admin opens the default link list
- **THEN** links with status `cancelled` are not shown unless explicitly filtered for

### Requirement: Source-to-share traceability

Every `gp_share` link SHALL reference the `source` link it backs up; multiple share links MAY reference the same source. The reference is set when the share link is created from a source and MUST NOT be changed afterward (a wrong share link is superseded by creating a new one). A source view SHALL show all its share links — as bare GP links (clickable URLs), without any per-share management UI.

#### Scenario: Link share to source

- **WHEN** the admin creates a `gp_share` link from a source link
- **THEN** the association is stored and shown with both links

#### Scenario: Backed-up source shows its share links

- **WHEN** the admin views a source link that has associated `gp_share` links
- **THEN** all associated share links' URLs are displayed as plain links

### Requirement: Source-centric admin link listing and maintenance

The admin link list SHALL list source links (the backup pipeline) filtered by status and owning customer — with no type filter, since the source is the source of truth. Each source row SHALL carry its traced `gp_share` links as bare links (`id`, `title`, `url`) — no notes, assignments, or timestamps; the "Google Photos share links" column shows just the GP links. The admin SHALL be able to edit title, note, and URL on `source` links. Links MUST NOT be deletable: the registry is append-only so audit history always resolves; a wrong source link is corrected by cancelling it and creating a new one, and a wrong `gp_share` link is superseded by creating a new one. A wrong immutable association (source's owning customer, or a share link's source) requires cancel/supersede + recreate; wrong title/note/URL on a source is edited in place with audit.

#### Scenario: Filtered listing

- **WHEN** the admin filters the link list by status `backing_up` or by owning customer
- **THEN** only matching source links are returned

#### Scenario: Bare share links in the source row

- **WHEN** the admin views the link list
- **THEN** each source row shows its GP share links as plain URLs with no assign/edit controls

#### Scenario: No delete path

- **WHEN** the admin looks for a way to delete a link, or a delete request reaches the API
- **THEN** no such operation exists; the only retirement for a source is status `cancelled`

### Requirement: Audit of link events

The system SHALL write append-only audit log entries for link create, edit, and status change (including the automatic `backing_up` → `backed_up` advance caused by creating a share link), recording the acting admin (or the customer for their own source submissions), action, target link, and timestamp. There are no delete events because links are never deleted, and no assign/unassign events because assignment no longer exists.

#### Scenario: Link events recorded

- **WHEN** the admin creates or edits a link or changes a source link's status — or a customer submits a source link
- **THEN** an audit entry with actor, action, target, and timestamp exists and is visible in the admin audit listing

## REMOVED Requirements

### Requirement: Assign share links to customers

**Reason**: Assignment was a redundant manual step: a `gp_share` is always traced to exactly one source whose owner is exactly the customer who should see it. Traceability to an owned source is now the sole customer-visibility rule for share links.
**Migration**: `PUT/DELETE /api/links/:id/assignments` return 404; the `user_links` table is dropped by migration 0003 (existing assignments are discarded — visibility is derived from source ownership instead); `link.assign`/`link.unassign` audit actions no longer exist (historical rows remain readable in the audit log). Any existing customer-visible share link was traced to the customer's own source and stays visible; shares traced to a customer's source but assigned to someone else become (correctly) visible only to the source's owner.
