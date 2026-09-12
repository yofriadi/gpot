# Purpose

Customer portal for submitting source folder links for photo backup and tracking backup status.

## Requirements

### Requirement: Customer submits source links

A logged-in customer SHALL be able to submit a shared Google Drive (or other) folder link for backup by providing its URL and a title (an optional note is allowed). The system MUST store the submission as a `source` link whose owning customer is derived from the session — never from the request body — with initial status `backing_up`, and MUST write an audit entry recording the customer as the actor. URLs MUST be valid absolute `https://` URLs. The customer SHALL see their own submitted source links with their current status and, traced to each, the `gp_share` links the admin has provided as its backup (traceability to an owned source is the sole visibility rule for share links — every share traced to one of the customer's own sources is visible to them, and to no one else), plus billing entries for their own source links (source title, item counts, latest issued quote amount, derived payment state — no source URLs or admin-facing detail). Cancelled sources MUST NOT appear in any customer feed, and a `gp_share` link whose source is cancelled MUST NOT appear in any customer feed. The upload itself remains manual (admin device upload into the platform's Google Photos account, which consumes no customer quota). Customers cannot edit or delete a submission or mutate billing data; if a submission is wrong they contact the admin, who cancels it (hiding it), and they submit a new one.

#### Scenario: Customer shares a folder

- **WHEN** a customer submits a valid https folder URL and a title
- **THEN** a `source` link is stored with the session user as owning customer and status `backing_up`, an audit entry records the customer as actor, and the link appears in the admin link list

#### Scenario: Invalid submission rejected

- **WHEN** a customer submits a source without a title or with a URL that is not a valid absolute https URL
- **THEN** the system rejects the submission with a validation error

#### Scenario: Customer tracks their submissions and billing entries

- **WHEN** a customer opens their dashboard
- **THEN** they see their own non-cancelled `source` links with status, traced GP share links, and billing entries for their own sources (title, counts, latest issued quote amount, derived payment state), and no sources or billing data shared by other customers

#### Scenario: Share link appears as soon as it is provided

- **WHEN** the admin creates a `gp_share` link traced to the customer's source
- **THEN** it immediately appears under that source in the customer's dashboard, and the source shows as backed up

#### Scenario: Cancelled source hidden from the customer

- **WHEN** the admin cancels a customer's source link (e.g. it was filed for the wrong customer)
- **THEN** the source disappears from every customer feed, and its traced share links disappear from every customer feed

#### Scenario: No cross-customer visibility

- **WHEN** a customer queries the links or billing API
- **THEN** results contain no links or billing data of other customers and no source URLs

#### Scenario: Write attempts rejected

- **WHEN** a customer calls any link update/delete or billing mutation API
- **THEN** the system returns 403
