# Purpose

Authentication, sessions, roles, and request-origin protection for the admin and customer portal.

## Requirements

### Requirement: Admin-provisioned accounts only

The system SHALL NOT provide self-signup. All accounts (including customers) MUST be created by the admin. The seeded admin account MUST be created by an operational script, not through the UI.

#### Scenario: No signup API

- **WHEN** any client requests a signup/registration endpoint under `/api/*`
- **THEN** the system returns 404

#### Scenario: Admin account seeding

- **WHEN** the operator runs the seed script against a fresh database
- **THEN** an admin account with role `admin` exists and can log in

### Requirement: Email-only login

The system SHALL authenticate a login request by email alone: when the submitted email matches an existing user, a session is created. The system MUST NOT verify that the requester owns the email (recorded accepted risk until the auth rework). Login responses MUST NOT reveal whether the email exists.

#### Scenario: Existing email logs in

- **WHEN** an email matching an existing user is submitted
- **THEN** the system creates a session and directs the user to the dashboard matching their role

#### Scenario: Unknown email

- **WHEN** an unknown email is submitted
- **THEN** the system returns the same generic error as any other failed login and creates no session

#### Scenario: No second factor

- **WHEN** a user logs in with just an email
- **THEN** no password, code, or other verification is requested or required

### Requirement: Session management

The system SHALL issue sessions as 256-bit random tokens stored server-side (KV, 30-day TTL) carrying the user id, delivered in a cookie with `HttpOnly; Secure; SameSite=Lax; Path=/` and `Max-Age` equal to the TTL. Sessions MUST be non-rolling (no session-store writes on authenticated requests).

#### Scenario: Authenticated request

- **WHEN** a request carries a valid, unexpired session cookie
- **THEN** the system resolves the user identity and role and performs no session-store write

#### Scenario: Expired or unknown session

- **WHEN** a request carries an unknown or expired session token
- **THEN** the request is treated as unauthenticated (401 on API routes)

#### Scenario: Logout

- **WHEN** an authenticated user logs out
- **THEN** the server-side session entry is deleted and the cookie is cleared

### Requirement: Current identity endpoint

The system SHALL provide `GET /api/auth/me` returning the session user's id, email, name, and role, and 401 when unauthenticated.

#### Scenario: Authenticated identity

- **WHEN** an authenticated client calls `GET /api/auth/me`
- **THEN** the system returns the user's id, email, name, and role

#### Scenario: Unauthenticated identity

- **WHEN** an unauthenticated client calls `GET /api/auth/me`
- **THEN** the system returns 401

### Requirement: Role-based access control

The system SHALL enforce two roles: `admin` and `customer`. Admin routes MUST reject non-admin users; customer data queries MUST be scoped to the session's own user id.

#### Scenario: Customer accessing admin API

- **WHEN** a customer calls any admin-only API route
- **THEN** the system returns 403

#### Scenario: Unauthenticated API access

- **WHEN** an unauthenticated request calls any protected API route
- **THEN** the system returns 401

### Requirement: Request origin validation

All mutating API routes (POST/PATCH/PUT/DELETE) SHALL validate the request's `Origin` (or `Sec-Fetch-Site`) against the deployed origin and reject mismatches with 403.

#### Scenario: Cross-site mutation rejected

- **WHEN** a mutating API request arrives with an `Origin` that does not match the deployed origin
- **THEN** the system returns 403 and performs no change

#### Scenario: Same-origin mutation allowed

- **WHEN** a mutating API request arrives from the deployed origin with a valid admin session
- **THEN** the request proceeds normally
