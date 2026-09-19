# Billing

## MODIFIED Requirements

### Requirement: Leased inspection advancement

An invocation SHALL advance a source's inspection only after winning a lease claim: a single conditional UPDATE setting the running state with a fresh lease owner and expiry, succeeding only when no unexpired lease exists. All checkpoint writes SHALL carry the lease owner so a run that lost its lease writes nothing. Expired leases SHALL be reclaimable by a new claim. Runs SHALL be advanced by admin actions ("Inspect", "Continue", "Retry") via short HTTP calls, by the submission- and share-triggered first-pass kick, and by a scheduled Cron trigger; one Cron tick SHALL advance at most one source (the oldest claimable first).

#### Scenario: Concurrent cron and admin Continue

- **WHEN** a Cron tick and an admin "Continue" attempt to advance the same source simultaneously
- **THEN** exactly one invocation wins the lease and advances the run; the other exits without side effects

#### Scenario: Expired lease reclaimed

- **WHEN** a run dies without releasing its lease and the lease expires
- **THEN** the next claimer reclaims the source and continues from the last checkpoint
