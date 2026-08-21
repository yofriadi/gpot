## MODIFIED Requirements

### Requirement: Source link status pipeline

Source links SHALL have statuses `new`, `backing_up`, `backed_up`, and `cancelled`. ANY transition into `backing_up` (from `new` or from `cancelled`) SHALL require the source to be `billing_ok` (per the `billing` capability), enforced as a single conditional UPDATE on the source row (zero rows changed = billing rejection with a clear error). All other transitions SHALL be free. Statuses apply only to `source` links; `gp_share` links carry no status. The default admin link list SHALL exclude `cancelled` sources unless the filter explicitly includes them, and SHALL flag sources blocked at the billing gate and sources with `billing_unsettled` set. Status transitions MUST be audit-logged.

#### Scenario: Advance status

- **WHEN** the admin sets a billing-ok source link from `new` to `backing_up`, then to `backed_up`
- **THEN** each transition is persisted and visible in the link list

#### Scenario: Billing gate blocks advance

- **WHEN** the admin attempts to reopen a source link that is not `billing_ok` from `cancelled` into `backing_up`
- **THEN** the system rejects the transition with a clear billing error

#### Scenario: Cancel and reopen

- **WHEN** the admin moves a source link to `cancelled` and later attempts to reopen it to `backing_up`
- **THEN** the reopen clears `billing_ok`, sets `billing_unsettled`, and the transition is rejected until a new quote is paid

#### Scenario: Cancelled hidden by default

- **WHEN** the admin opens the default link list
- **THEN** links with status `cancelled` are not shown unless explicitly filtered for, and sources blocked at the billing gate or with `billing_unsettled` set are visibly flagged

### Requirement: Admin link listing and maintenance

The admin SHALL be able to list source links filtered by status and owning customer and edit title, note, and URL. Links remain append-only (no delete); retirement is status `cancelled`. For `source` links, URL edits with billing history are governed by the `billing` capability (URL edits permitted only before any quote exists).

#### Scenario: Filtered listing

- **WHEN** the admin filters the link list by status `backing_up` or by owning customer
- **THEN** only matching source links are returned

#### Scenario: Source URL edit follows billing protections

- **WHEN** the admin edits a `source` link's URL
- **THEN** the operation is validated against the billing capability's source URL edit policy and rejected when it forbids the edit
