# Purpose

Admin-managed customer accounts: creation, listing, and name editing, with append-only audit.

## Requirements

### Requirement: Create customer account

The admin SHALL be able to create a customer account with an email (unique) and display name. The system MUST NOT provide self-signup. Duplicate emails MUST be rejected.

#### Scenario: Successful creation

- **WHEN** the admin submits a new customer email and name
- **THEN** the account is created with role `customer` and appears in the user list

#### Scenario: Duplicate email

- **WHEN** the admin submits an email that already exists
- **THEN** the system rejects the creation with a clear error and creates no account

### Requirement: List customers

The admin SHALL be able to list all customer accounts with email, name, and creation date.

#### Scenario: List customers

- **WHEN** the admin opens user management
- **THEN** all customer accounts are listed with email, name, and creation date

### Requirement: Edit customer

The admin SHALL be able to edit a customer's display name. Emails MUST be immutable after creation. There SHALL be no deactivation or deletion of accounts.

#### Scenario: Edit name

- **WHEN** the admin updates a customer's name
- **THEN** the change is persisted and reflected in the list

#### Scenario: No destructive operations

- **WHEN** the admin attempts any deactivate, delete, or password-reset operation on an account
- **THEN** no such operation exists in the UI or API and the account remains unchanged

### Requirement: Admin account excluded from user management

User-management operations SHALL apply to customer accounts only. Operations targeting the seeded admin account MUST be rejected.

#### Scenario: Admin target rejected

- **WHEN** a user-management mutation names the admin account as target
- **THEN** the system rejects the operation with an error and changes nothing

### Requirement: Audit of user events

The system SHALL write append-only audit log entries for user create and edit, recording the acting admin, action, target user, and timestamp.

#### Scenario: User events recorded

- **WHEN** the admin creates or edits a customer
- **THEN** an audit entry with actor, action, target, and timestamp exists and is visible in the admin audit listing
