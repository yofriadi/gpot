# Customer Portal (Delta Spec)

Terminology and presentation updates driven by the album-centric redesign. The customer-facing UI itself is specified in the new `album-portal` capability, which takes precedence where the two conflict.

## MODIFIED Requirements

### Requirement: Customer submits source links

A logged-in customer SHALL be able to submit a shared Google Drive (or other) folder link for backup by providing its URL and a title (an optional description is allowed). The system MUST store the submission as a `source` link whose owning customer is derived from the session — never from the request body — with initial status `backing_up`, and MUST write an audit entry recording the customer as the actor. URLs MUST be valid absolute `https://` URLs. Each source link is presented to the customer as one album; all traced `gp_share` links are visible on it, with the latest share link as the album's primary share URL (see `album-portal`). A cancelled album exposes no share links to the customer (cancellation revokes access, preserving the prior guarantee that a `gp_share` link whose source is cancelled never appears in any customer feed). The customer SHALL see their own submitted source links with their current status and, traced to each, the `gp_share` links the admin has provided as its backup (traceability to an owned source is the sole visibility rule for share links — every share traced to one of the customer's own sources is visible to them, and to no one else). Billing visibility is album-centric: price and item breakdown surface on the album card and album detail page rather than as a separate billing feed. Cancelled sources remain visible to the owning customer with cancelled status (see `album-portal` "Status signaling via M3 surface color"), superseding the previous hide-on-cancel presentation. The upload itself remains manual (admin device upload into the platform's Google Photos account, which consumes no customer quota). Customers cannot edit or delete a submission or mutate billing data; if a submission is wrong they contact the admin, who cancels it, and they submit a new one.

#### Scenario: Customer shares a folder

- **WHEN** a customer submits a valid https folder URL and a title
- **THEN** a `source` link is stored with the session user as owning customer and status `backing_up`, an audit entry records the customer as actor, and the link appears in the admin link list

#### Scenario: Invalid submission rejected

- **WHEN** a customer submits a source without a title or with a URL that is not a valid absolute https URL
- **THEN** the system rejects the submission with a validation error

#### Scenario: Customer tracks their submissions as albums

- **WHEN** a customer opens their album page
- **THEN** they see their own albums — one card per source link — with status, traced GP share links, price, and item breakdown surfaced on the card and detail page, and no albums or billing data of other customers

#### Scenario: Share link appears as soon as it is provided

- **WHEN** the admin creates a `gp_share` link traced to the customer's source
- **THEN** it immediately appears on that album in the customer's album page, and the album shows as backed up once billing is settled

#### Scenario: Cancelled source shown with cancelled status

- **WHEN** the admin cancels a customer's source link (e.g. it was filed for the wrong customer)
- **THEN** the album remains in the customer's list marked cancelled, its detail action button shows a disabled cancelled state, and its traced share links are no longer exposed to the customer

#### Scenario: No cross-customer visibility

- **WHEN** a customer queries the links or billing API
- **THEN** results contain no links or billing data of other customers and no source URLs

#### Scenario: Write attempts rejected

- **WHEN** a customer calls any link update/delete or billing mutation API
- **THEN** the system returns 403
