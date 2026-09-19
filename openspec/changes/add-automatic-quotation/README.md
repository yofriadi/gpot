# add-automatic-quotation

Quotation issues automatically at inspection-pass completion — `draft` retired from the flow, the Create/Issue/Void buttons removed, with a 24h bounded hold for `pending_metadata`, a 24h re-issue cooldown that is self-clearing, and staleness keyed on any billable transition (including admin review backfill). Panels render each quote's pinned rate card; issued quotes freeze their per-bucket item quantities.

**Spec baseline note**: the archived `openspec/specs/billing/` already contains the content of `add-billing-and-metering` and `add-byte-based-pricing`, so this delta validates against it today. Those two changes (plus `add-email-code-login`) still sit as active directories in `openspec/changes/` — an uncleaned archive, not an ordering dependency. Re-verify this delta's requirement headers after reconciling them.

## Review log

**Round 3 (third adversarial pass).** 1 blocker, 1 warning, 3 nitpicks.

- **Blocker — the no-reprice predicate could not work under any batch ordering.** Predicate 2 read `issued_at >= last_completed_inspection_at`. The cursor is the completing pass's *start* and is advanced in the same batch auto-issue joins, so placement decides the failure: after the advance, the first no-change re-inspection reprices; before it, the second does. Task 8.4 ran one pass, which passes under both. Fixed by dropping the timestamp comparison — "an active `issued` quote is in force" — which is exactly equivalent once the in-batch stale UPDATE (statement `[0]`) has run, and pinning the ordering dependency in D3 (no predicate may be a pre-batch read) plus two consecutive no-change passes in 8.4. This is the second consecutive round in which a remediation to a reachability finding was itself the blocker.
- **Warning — the fairness rationale contradicted the mandated sort.** The spec claimed priority-leading order means "no reason can starve behind another's queue"; strict priority is precisely what makes reasons 3-4 wait behind tiers 1-2 indefinitely. `updated_at ASC` gives round-robin *within* a tier. Spec, D5, and the Risks entry corrected; the risk re-aimed at the real direction (first passes crowd out polls, not the reverse).
- **Nitpicks.** Zero-Drive-call scenarios now require `pending = 0` (with pending, the re-price rides a Drive-calling poll); task 4.7's bump relocated to the claim statement, where the existing idiom at `inspection.ts:253-259` already does it; task 1.3's "correct the comments" dropped — `schema.ts:203-204`/`:244` already say `draft|issued`.
- **Found while remediating, not reported by the reviewer:** the ordering dependency that the fix makes load-bearing had no task asserting it. Predicate 2's correctness rests entirely on reading post-stale in-batch state, but task 2.5 (predicate placement) covered only predicate 3, and two design cross-references pointed at tasks that do not do the job — "D6/task 2.4" (2.4 is the void-draft task) and "asserted by test 2.8" (2.8 is the audit task). 2.5 now enumerates all three ordering-sensitive predicates with the failure each prevents, and both references corrected; a sweep confirms every `task`/`test` reference in design.md and proposal.md resolves to a real task.

**Round 4 (fourth adversarial pass).** First round with zero blockers — 1 warning, 2 nitpicks.

- **Warning — no test pinned the moved-ledger direction of predicate 2's in-batch ordering.** A predicate-2 read taken before statement `[0]` (the stale UPDATE) turns a pass that completes with growth into a no-op instead of a same-batch re-issue, and passes every test that existed: 8.4 sees no movement, 8.6's stale is already persisted, 8.7 self-heals one tick late. Fixed with new task 8.16, which asserts the replacement quote exists when the completion batch commits, plus the poll-path half of the same assertion. Task 4.3 also gained an explicit ordering clause (stale fragment before the `autoIssueQuote` call).
- **Nitpicks.** Task 2.3's cooldown boundary said `>=`; the spec says `>` and task 4.5's claim predicate says `<=`, so `>=` made the exact boundary tick claimable-but-suppressed — aligned to `>`. Claim-site comments at `routes/inspection.ts:144-148` and `worker.ts:31-35` still described the pure `updated_at ASC` order; task 4.5 now includes updating them to `(priority, updated_at ASC)`.
- **Verified and left alone:** all three billable routes stamp `metered_at` (independently re-confirmed); the round-3 fairness correction is consistent across spec, D5, and 4.5; the batch order `[0]`/`[2]`/`[4]` matches the code; cross-references and baseline headers all resolve.

## Implementation verification

The review-remediation decisions are documented in design D11–D13 and in the delta requirements. Regression coverage lives in:

- `test/automatic-quotation.test.ts`: automatic lifecycle, hold/late metadata/cooldown, snapshot conflicts, lease loss, exact completion placement, and subrequest reserves.
- `test/inspection-cron.test.ts`: claim predicate matrix, priority, released checkpoints, invalid URL termination, and source-resolution races.
- `test/quotation-upgrade.test.ts`: data-bearing 0010/0011 upgrade, audited draft voids, immutable amounts, and automatic issue after migration.
- `test/quotation-unit.test.ts`: exact arithmetic, per-video frozen charges, Drive field/error contracts, and derived admin states.
- `test/quotation-source-race.test.ts`: quote/lease races cannot delete the old source ledger.
- `test/billing-refresh.test.ts`: customer read deduplication, post-submission refresh, visible background events, errors, and retry.
- `test/quotation-remediation.test.ts`: pending prices after the polling cutoff, same-URL resolution races, OAuth/Retry cursor retention, exclusive flags, commit-time void audits, pricing failures/backfill validation, and within-invocation failure checkpoints.
- `test/billing-panel.test.ts`: old-worker payload normalization, payment/history access, version-safe card selection, never-quoted current-card basis, and exact decimal GB.
- `test/inspection-dispatch.test.ts`: the real `cronAdvanceOne` dispatcher through OAuth/HTTP-Drive/D1/KV with mocked HTTP only; first-pass, resume, poll/pause recovery, database-only cutoff pricing, and failure isolation.
- `test/quotation-adversarial.test.ts`: pre-claim Retry routing, cached-client draft recovery, legacy reference reconstruction, sixty-version panel request bounds, unchanged issued/paid inspection with an unrepresentable unused card, and concurrent no-op invalidation.
- Existing billing/API tests retain recovery-only lifecycle coverage and now account for automatic issue.

The real-Drive slow-transcoding smoke (task 8.15) remains separate from hermetic fake-Drive tests. It requires a designated shared test folder and real clock progression through the hold/cooldown; it must not be marked complete from simulated metadata alone.

### Transaction review follow-up

- Listing now reads the source's billable revision before files.list and verifies it alongside post-list dedupe rows. Backfills during Drive discard the response; row conflicts after that snapshot preserve the original page checkpoint for retry. Both timings have deterministic regression tests.
- Pre-claim URL failures already carried the observed-URL guard by the time review returned. Coverage now includes a valid folder response, a thrown error, and a non-folder response after an intervening URL edit; none may fail the corrected source.

### Final remediation pass

The ten confirmed follow-up findings are addressed by tasks 10.1–10.10. The seven-day limit now bounds Drive polling only; outstanding pricing remains eligible afterward. Pre-claim operations fence source state and intervening claim audits, failure checkpoints retain this invocation's progress, OAuth polls resume without a new hold, and deterministic pricing errors release the lease and require correction/Retry. Replacement audits capture the actual void set inside the transaction. Review flags are exclusive, and backfills are validated before making rows billable. UI compatibility, exact byte quantities, and never-quoted pricing-basis display are covered through the shared panel view model. Task 10.11 tracks the final gate and targeted review; the real-Drive smoke remains independently pending.

Prior verification: typecheck, lint, **315 tests across 15 files**, production build, strict OpenSpec validation, and `git diff --check` passed. A targeted read-only review of the ten remediations found no concrete remaining defects in that scope. The later adversarial review identified six further gaps tracked in section 11; the earlier checks were not deployment approval.

### Adversarial implementation review

Tasks 11.2–11.6 are implemented. Retry reads the latest failure's explicit metadata-only audit rather than assuming an empty checkpoint is a poll. Cached clients retain recovery drafts in the API; the new view hides them and rebuilds older-worker Google references from published rows or live-ledger bytes. Historical pinned cards use one set query. Automatic planning skips unused arithmetic only under a non-eligibility predicate rechecked inside every guarded completion write.

Verification of those five fixes: typecheck, lint, **323 tests across 16 files**, production build, strict OpenSpec validation, and `git diff --check` passed. A bounded read-only reviewer found no concrete introduced defects in that scope. **Migration/rollback safety (11.1) still requires a deployment-contract decision**; 11.7 remains open until that decision, its regression coverage and final review. The real-Drive smoke (8.15) remains independently blocked. No live Drive evidence, deployment, commit, or archive is implied.
