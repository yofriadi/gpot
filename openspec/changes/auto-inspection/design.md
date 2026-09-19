# Design: Auto Inspection

## Context

The full inspection machinery already exists and is well-tested: `advanceInspection` (`src/billing/inspection.ts`) runs the leased, chunked, resumable state machine; pass completion auto-issues the quote (`planAutoIssue` in the completion batch); the customer dashboard polls `/api/me/billing` every 30 s. The missing link is purely **dispatch**: the only automatic starter is the 5-minute cron (`worker.ts` `scheduled()` → `cronAdvanceOne`), which advances at most one source per tick and is inert in local dev and when OAuth is unconfigured. Neither `POST /api/me/sources` (customer submission, `src/routes/me.ts:91`) nor `POST /api/links` with `type=gp_share` (admin share creation, `src/routes/links.ts:299`) references the inspection engine at all.

Constraints that shaped the design:

- Cloudflare Workers free-tier subrequest budget: inspection chunks already self-cap at 50 subrequests / 5 listing pages per invocation — the kick inherits this.
- The lease claim (`links` row UPDATE with lease-owner fencing) is the single concurrency gate; any new trigger must go through it, never around it.
- Submission UX must not block on Drive listing.
- No new config/secrets; behavior must degrade exactly like the cron when `GOOGLE_*` is unset.

## Goals / Non-Goals

**Goals:**

- A customer's folder submission (and an admin share-link creation) starts the source's **first** inspection pass within the same worker invocation — submit → inspect → quote → price visible without any admin click or 5-minute wait.
- Zero changes to the lease, chunking, checkpoint, quote, or cron logic.
- The kick is invisible to the HTTP caller: no latency, no new failure modes, no response schema change.

**Non-Goals:**

- Triggering passes beyond the first (re-inspection tiers, pending-metadata retries, needs-new-price): those stay with the cron tiers and admin actions.
- Queue/durable-object based scheduling — overkill for one fire-and-forget call.
- Customer-visible progress UI for in-flight inspections (the 30 s billing poll already surfaces the issued quote when it lands).
- Changing the pending-metadata 24 h hold or reissue cooldown (quotation timing rules are unchanged).

## Decisions

### D1 — One shared helper: `kickSourceInspection(env, sourceId)`

Exported from `src/routes/inspection.ts` (alongside `cronAdvanceOne`), reused by both call sites. Body:

1. `if (!oauthConfigured(env)) return;` — same silent skip as the cron.
2. `resolveAdminActor(env.DB)` — the kick's audit actor is the same admin the cron uses (inspection acts as the admin's Drive identity); no admin → skip.
3. Guarded single read: source row must be `inspection_state = 'idle'` AND `last_completed_inspection_at IS NULL` AND `status != 'cancelled'` AND `url LIKE 'https://drive.google.com/%'` — identical to the cron `first_pass` tier's claim predicate (modeled on `pickCronCandidate` in `src/billing/inspection.ts`).
4. `advanceInspection(deps, sourceId, "inspect")` with the same deps shape `cronAdvanceOne` builds (`HttpDriveClient` + `getAccessToken`, `initialSubrequests: 2`).

**Why `"inspect"` mode over `"cron"`:** the precheck already proves the source is idle with no completed pass — exactly the state `"inspect"` claims (and it refuses `failed` sources, which must stay admin-driven). `"cron"` mode would also be claimable here, but `"inspect"` makes the intent explicit and keeps failed-state semantics on the admin.

**Why a guarded read + `"inspect"` instead of calling `pickCronCandidate`/`cronAdvanceOne`:** the kick must target *this* source, not "the oldest claimable fleet-wide" — the cron's rotation semantics would starve a fresh submission behind older ones, which is the exact problem being fixed.

### D2 — Fire-and-forget via `ctx.waitUntil`, wrapped in try/catch

At each call site, after the successful D1 batch and before `return c.json(row, 201)`:

```ts
try {
  c.executionCtx.waitUntil(
    kickSourceInspection(c.env, sourceId)
      .catch((err) => console.error("[auto-inspection] kick:", err)),
  );
} catch {
  // No ExecutionContext (direct app.fetch in unit tests) — skip silently;
  // the 5-minute cron's first_pass tier still covers the source.
}
```

- **Fire-and-forget, not awaited**: the submission response must not wait on Drive listing; `waitUntil` keeps the invocation alive after the response is sent.
- **try/catch on `c.executionCtx`**: Hono throws when no ExecutionContext exists (unit tests calling `app.fetch` directly); swallowing keeps those callers working, with the cron as the safety net.
- **Logged, never thrown**: a Drive outage at submission time must not fail the submission — the cron retries later anyway.

### D3 — Hook points: submission AND share creation

- `POST /api/me/sources` (customer submission) — the primary trigger: this is the moment work arrives.
- `POST /api/links` `type=gp_share` (admin records the backup share) — covers sources created by the admin directly (no customer submission) and re-shares; the guard makes it a no-op for anything already inspected/running.

Both call the same helper with the source id (for shares: the validated `source_link_id`). No hook on admin *source* creation: admins frequently pre-create sources before customers share the folder (Drive listing would 403 and mark the source `failed`, which then requires an admin Retry — worse than waiting).

### D4 — No audit-row changes

`advanceInspection` already writes `inspection.start/complete/fail` audit entries with the resolved admin actor; the kick needs no additional audit surface. The submission/share `link.create` audit rows already record who triggered the chain.

## Risks / Trade-offs

- [Submission spikes Drive listing load at submit time instead of cron time] → Bounded by the existing 50-subrequest/5-page chunk cap; big trees checkpoint and the cron continues them. First page + claim is cheap (~5–10 subrequests).
- [Duplicate/concurrent advancement between kick, cron, and admin Inspect] → The lease claim is the single gate; the kick goes through `advanceInspection`, so losers exit with no side effects (existing, tested semantics).
- [Customer submits a folder not yet shared with the admin] → The first listing 403 marks the source `failed` naming the admin email to share with — the existing, designed failure path (spec: Sharing and authentication failure modes); the admin Retries after the customer shares. This failure now surfaces sooner, which is arguably better.
- [waitUntil work can be cut off by invocation limits on huge first chunks] → Same risk profile as an admin Inspect click; the checkpoint + cron reclaim covers it.
- [Unit tests calling `app.fetch` without an ExecutionContext] → try/catch in D2; HTTP-level tests (SELF.fetch) do have one, and the FakeDrive/OAuth stubs make the kick deterministic in tests that want to observe it.

## Migration Plan

Deploy as a normal worker release — no schema migration, no config change, no data backfill. Rollback = revert the release; sources submitted meanwhile simply fall back to cron/manual dispatch. The `inspection-dispatch` spec is additive; the `billing` delta only widens the allowed trigger list.

## Open Questions

- Should the kick also fire on admin **source** creation (not just share creation)? Deferred — see D3 (un-shared folders would go straight to `failed`). Revisit if admins want it behind a per-call flag later.
