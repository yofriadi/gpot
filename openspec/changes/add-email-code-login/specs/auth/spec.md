## RENAMED Requirements

- FROM: `### Requirement: Email-only login`
- TO: `### Requirement: Email code login`

## MODIFIED Requirements

### Requirement: Email code login

The system SHALL authenticate a login by email plus proof that the requester controls that email: a one-time 6-digit code delivered to the address. Login requests MUST NOT create a session from an email alone. Login responses MUST NOT reveal whether the email exists.

#### Scenario: Existing email requests a code

- **WHEN** an email matching an existing user is submitted to the login form
- **THEN** the system sends a 6-digit code to that email and no session is created yet

#### Scenario: Unknown email

- **WHEN** an unknown email is submitted to the login form
- **THEN** the system returns the same generic success as any other email and creates no session

#### Scenario: Email ownership is the factor

- **WHEN** a user logs in with just an email
- **THEN** a session is created only after the emailed code is submitted and matches

#### Scenario: Post-login routing by role

- **WHEN** verification succeeds and the session is created
- **THEN** the user is directed to the dashboard matching their role (admin or customer), as with the previous one-step login
