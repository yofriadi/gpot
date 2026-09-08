# Purpose

Login code request, verification, delivery, and storage for email-based one-time code authentication.

## Requirements

### Requirement: Login code request

The system SHALL provide `POST /api/auth/login/request-code` accepting an email. The response MUST be a generic success (`{ok:true}`) for every syntactically valid email, regardless of whether an account exists, and MUST NOT differ in status or body between existing and unknown emails; timing differences MUST be minimized (residual timing oracle is accepted risk, see design D3). When the email belongs to an existing user, the system SHALL generate a 6-digit numeric code, store it hashed with an expiry and attempt counter, and dispatch it to the email address via the configured email provider. When the email does not belong to a user, no code is generated or sent. Code requests SHALL be throttled per email address: at most one code per 60 seconds, at most 5 codes per rolling hour, and at most 10 codes per rolling day, after which no code is sent and no store write occurs beyond the throttle check. Malformed emails are rejected with a generic error, logged server-side only.

#### Scenario: Existing email requests a code

- **WHEN** `POST /api/auth/login/request-code` is called with an existing user's email
- **THEN** the system responds `{ok:true}`, stores a hashed 6-digit code with a 10-minute expiry, and dispatches the code to that email

#### Scenario: Unknown email requests a code

- **WHEN** `POST /api/auth/login/request-code` is called with a syntactically valid email that matches no user
- **THEN** the system responds `{ok:true}` and sends no email

#### Scenario: Malformed email requests a code

- **WHEN** `POST /api/auth/login/request-code` is called with a missing or malformed email
- **THEN** the system responds with a generic error and sends no email

#### Scenario: Throttled code request

- **WHEN** a code is requested for the same email within 60 seconds of the previous request
- **THEN** the system responds `{ok:true}` and sends no new email and stores no new code

#### Scenario: Hourly throttle exceeded

- **WHEN** more than 5 codes are requested for the same email within a rolling hour
- **THEN** the system responds `{ok:true}` and sends no email for requests beyond the fifth

#### Scenario: Daily throttle exceeded

- **WHEN** more than 10 codes are requested for the same email within a rolling day
- **THEN** the system responds `{ok:true}` and sends no email for requests beyond the tenth

### Requirement: Login code verification and session creation

The system SHALL provide `POST /api/auth/login/verify` accepting an email and a code. When the email matches an existing user, an unexpired code exists, the code matches, and the attempt budget (5) is not exhausted, the system SHALL create a session exactly as the existing session-management requirement prescribes (KV entry + cookie) and delete the consumed code. On any failure (unknown email, no code, expired, wrong code, exhausted attempts) the system SHALL return the same generic error and create no session. A failed attempt with a wrong code MUST atomically increment the attempt counter; reaching the budget invalidates the code. Verification failures other than attempt-exhaustion MUST NOT invalidate the remaining attempts of a valid code.

#### Scenario: Correct code creates session

- **WHEN** `POST /api/auth/login/verify` is called with an existing email and the matching unexpired code
- **THEN** the system creates a session (KV entry + cookie), deletes the code, and returns the user's id, email, name, and role

#### Scenario: Wrong code

- **WHEN** verification is called with a valid email and a wrong 6-digit code, with attempts remaining
- **THEN** the system returns the same generic error as any other failed login, increments the attempt counter, and the correct code still verifies on a subsequent call

#### Scenario: Expired code

- **WHEN** verification is called after the code's 10-minute expiry
- **THEN** the system returns the generic error and creates no session

#### Scenario: Attempt budget exhausted

- **WHEN** a sixth verification attempt is made against a code after five failed attempts
- **THEN** the system returns the generic error and the code is invalid; the correct code no longer verifies

#### Scenario: Unknown email

- **WHEN** verification is called with an email that matches no user
- **THEN** the system returns the same generic error as any other failed login and creates no session

### Requirement: Code storage and secrecy

The system SHALL store login codes in D1 keyed by email (one active code per email), with the code value stored only as a salted hash, never in plaintext. A new code request for an email with an existing unexpired code MUST atomically replace it (the old code stops verifying). Code rows MUST NOT remain usable after successful verification or after they expire; expired rows MAY be deleted lazily (overwritten by the next code request for that email, or purged opportunistically).

#### Scenario: Code stored hashed

- **WHEN** a code is stored for an email
- **THEN** the stored row contains only a hash of the code, retrievable as plaintext by no API

#### Scenario: Replacement invalidates prior code

- **WHEN** a second code is requested for an email with an unexpired code and the request passes the throttle
- **THEN** only the new code verifies; the prior code returns the generic error

#### Scenario: Cleanup on use and expiry

- **WHEN** a code is verified successfully or its expiry passes without use
- **THEN** the row is deleted or treated as invalid, and no code for that email remains usable

### Requirement: Email delivery transport

The system SHALL dispatch login codes through the Resend API from the Worker, using a secret-held API key, a sender address on the application domain, and fail-closed behavior: when the transport is unavailable, unconfigured, or returns an error, the request ends with the generic success response for code requests (no information disclosure), no code is stored, and the failure is logged server-side with severity. The system SHALL support a test transport mode that does not call the external provider and is used by the automated test suite.

#### Scenario: Delivery failure is invisible and fails closed

- **WHEN** the email provider call fails or the API key is missing
- **THEN** the code request still responds `{ok:true}`, no code is stored, and the failure is logged server-side

#### Scenario: Test transport mode

- **WHEN** the Worker runs with the test transport configured
- **THEN** no external email provider is called, and codes are still generated and stored for verification
