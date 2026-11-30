## MODIFIED Requirements

### Requirement: Create customer account

The admin SHALL be able to pre-create a customer account with a unique email and display name before or independent of the customer's first Google sign-in (with the operator verifying out-of-band that any pre-created email belongs to the intended customer's Google account, since the first verified Google login matching an unlinked email binds `google_sub`). Duplicate emails MUST be rejected.

#### Scenario: Successful creation

- **WHEN** the admin submits a new customer email and name
- **THEN** the account is created with role `customer` and `google_sub = NULL` and appears in the user list

#### Scenario: Duplicate email

- **WHEN** the admin submits an email that already exists
- **THEN** the system rejects the creation with a clear error and creates no account

### Requirement: Audit of user events

The system SHALL write append-only audit log entries for user creation and editing, recording the actor (the acting admin for admin mutations, or the newly created customer for Google OAuth self-signup with `source: "google_oauth"`), action, target user, and timestamp.

#### Scenario: Admin user events recorded

- **WHEN** the admin creates or edits a customer
- **THEN** an audit entry with the acting admin as actor, action (`user.create` or `user.edit`), target user, and timestamp exists and is visible in the admin audit listing

#### Scenario: Self-signup user creation recorded

- **WHEN** a new customer account is automatically created on first Google OAuth login
- **THEN** an audit entry with the new customer as both actor and target user, action `user.create`, `detail` including `source: "google_oauth"`, and timestamp exists and is visible in the admin audit listing
