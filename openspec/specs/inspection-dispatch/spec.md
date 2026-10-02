# Purpose

Event-driven inspection kicks that advance a source's first pass immediately upon customer submission or admin share creation, bypassing cron latency while preserving lease invariants and error isolation.

## Requirements

### Requirement: Submission- and share-triggered first-pass kick

When a customer submits a `source` link (`POST /api/me/sources`) or the admin records a `gp_share` link for a source (`POST /api/links`, `type=gp_share`), the system SHALL start that source's first inspection pass immediately in the background (fire-and-forget via the worker's `waitUntil`), WITHOUT waiting for the next Cron tick and without delaying or otherwise changing the HTTP response. The kick SHALL go through the same leased advancement entry point used by the admin Inspect action, so it wins the run only via the normal lease claim and a contended claim is a silent no-op. The kick SHALL claim the source only in the exact state the Cron `first_pass` tier claims: `inspection_state = idle`, no completed pass, not cancelled, and a Drive URL — the `https://drive.google.com/` prefix the tier matches, which a non-folder Drive URL also satisfies (such a source is claimed, then marked `failed` by folder resolution). All other states (running, failed, resumable checkpoint, pending metadata, non-Drive URL, OAuth unconfigured, no admin actor) SHALL make the kick a silent no-op — they remain the Cron's and admin actions' job, except a non-Drive URL, which no Cron tier reaches (all four require the Drive URL prefix) and so is admin-only. Kick failures SHALL be logged (`console.error`) and MUST NOT be surfaced in the submission/share response.

#### Scenario: Customer submission starts inspection immediately

- **WHEN** a customer submits a Drive-folder source link and the submission is accepted (201)
- **THEN** the source's first inspection pass starts in the background without the submission response waiting on Drive, and the pass proceeds under the normal lease claim

#### Scenario: Admin share creation starts inspection immediately

- **WHEN** the admin records a `gp_share` link for an idle, never-inspected, non-cancelled Drive-folder source
- **THEN** that source's first inspection pass starts in the background in the same invocation that created the share

#### Scenario: Kick guarded to first-pass-eligible state

- **WHEN** a submission/share kick fires for a source that is running, failed, checkpointed mid-pass, already completed a pass, cancelled, or has a non-Drive URL
- **THEN** the kick claims nothing and performs no inspection work — those states remain the responsibility of the Cron tiers and the admin Inspect/Continue/Retry actions, except a non-Drive URL, which no Cron tier claims and the inspection actions reject, leaving an admin URL edit as its only remedy (`billing` spec: Source URL edit policy)

#### Scenario: Kick skips when OAuth is unconfigured

- **WHEN** a submission/share kick fires while Google OAuth credentials are not configured
- **THEN** the kick skips silently (no error to the submitter, no Drive calls) exactly as the Cron does

#### Scenario: Kick failure never breaks submission

- **WHEN** the background kick throws (Drive outage, internal error)
- **THEN** the failure is logged, the submission/share response remains a success, and the 5-minute Cron remains the safety net that starts the pass later

#### Scenario: Concurrent kick and Cron tick

- **WHEN** a submission kick and a Cron tick attempt to advance the same source simultaneously
- **THEN** exactly one invocation wins the lease and advances the run; the other exits without side effects (existing lease-claim semantics, unchanged)
