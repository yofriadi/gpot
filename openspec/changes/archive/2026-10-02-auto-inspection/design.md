# Design: Auto Inspection

## Context

The full inspection machinery already exists and is well-tested: `advanceInspection` (`src/billing/inspection.ts`) runs the leased, chunked, resumable state machine; pass completion auto-issues the quote (`planAutoIssue` in the completion batch). The missing link is purely **dispatch**: the only automatic starter is the 5-minute cron (`worker.ts` `scheduled()` → `cronAdvanceOne`), which advances at most one source per tick and is inert when OAuth is unconfigured. Its `scheduled()` handler is never invoked by `vite dev`, but the dev server compensates: `vite.config.ts` installs a `devCronTicker` plugin that POSTs the `DEV_CRON_TICK=1`-gated `/api/inspection/cron-tick` route every 30 s, so local dev DOES advance sources automatically — task 5.2 has to disable it or the smoke test proves nothing. Before this change neither `POST /api/me/sources` (customer submission) nor `POST /api/links` with `type=gp_share` (admin share creation) referenced the inspection engine at all; both now hook it. D3 names the two call sites — source line numbers are deliberately not cited in this document because they move.

One correction to an earlier draft of this document, because a Non-Goal and a task both depended on it: **there was no customer-side poll.** The album feed revalidated only on mount and navigation (`AlbumListPage`/`AlbumDetailPage` each called `api.mySources()` once in an effect); the client had no `setInterval`, no refetch timer and no query cache, and `/api/me/billing` has no client caller at all (it is staged cleanup pending removal). A kick on its own therefore made the quote *exist* within seconds while the customer kept staring at the stale `backing_up` the POST had returned. This change now closes that second gap too — D5 adds a bounded background revalidation to both album pages.

Constraints that shaped the design:

- Cloudflare Workers free-tier subrequest budget: inspection chunks already self-cap at 50 subrequests / 5 listing pages per invocation. The kick inherits that cap, and because it shares its trigger's invocation it must also account for what the request already spent before queuing it (D1).
- The lease claim (`links` row UPDATE with lease-owner fencing) is the single concurrency gate; any new trigger must go through it, never around it.
- Submission UX must not block on Drive listing.
- No new config/secrets; behavior must degrade exactly like the cron when `GOOGLE_*` is unset.

## Goals / Non-Goals

**Goals:**

- A customer's folder submission (and an admin share-link creation) starts the source's **first** inspection pass within the same worker invocation — submit → inspect → quote → price visible, with no admin click, no 5-minute wait and no manual reload (D5).
- Zero changes to the lease, chunking, checkpoint, quote, or cron logic.
- The kick is invisible to the HTTP caller: no latency, no new failure modes, no response schema change.

**Non-Goals:**

- Triggering passes beyond the first (re-inspection tiers, pending-metadata retries, needs-new-price): those stay with the cron tiers and admin actions.
- Queue/durable-object based scheduling — overkill for one fire-and-forget call.
- Customer-visible **progress** UI for in-flight inspections (a progress bar, per-page or per-file status). D5's revalidation surfaces the *result* — the status flip and the price — not the progress toward it.
- Changing the pending-metadata 24 h hold or reissue cooldown (quotation timing rules are unchanged).

## Decisions

### D1 — One shared helper: `kickSourceInspection(env, sourceId, trigger)` → `AdvanceResult | null`

Exported from `src/routes/inspection.ts` (alongside `cronAdvanceOne`), reused by both call sites. Body:

1. `if (!oauthConfigured(env)) return null;` — same silent skip as the cron.
2. `resolveAdminActor(env.DB)` — the kick's audit actor is the same admin the cron uses (inspection acts as the admin's Drive identity); no admin → `null`.
3. `isFirstPassClaimable(env.DB, sourceId)` — a guarded single read exported from `src/billing/inspection.ts` beside `pickCronCandidate`, wrapping the cron `first_pass` tier's claim predicate (`inspection_state = 'idle'` AND `last_completed_inspection_at IS NULL` AND not cancelled AND a `https://drive.google.com/` URL prefix) scoped by `id = ?`. The predicate text is a PRIVATE constant in that module, so the tier and the kick are one predicate rather than two hand-maintained copies of a normative equivalence, and the routes layer consumes a predicate instead of assembling billing-domain SQL. Not claimable → `null`.
4. `advanceInspection(deps, sourceId, "inspect")` with the same deps shape `cronAdvanceOne` builds (`HttpDriveClient` + `getAccessToken`), and `initialSubrequests: 2 + KICK_PRIOR_SUBREQUESTS[trigger]`: the kick's own two reads (admin lookup + guard read) plus what the triggering request already spent. The 50-subrequest cap is the WHOLE invocation's (billing spec "Resumable chunked inspection" counts session checks) and a `waitUntil` kick shares its trigger's invocation, so declaring only the kick's own two under-counts by 3–4 and can push a full-budget first pass over the cap. `trigger` is a REQUIRED parameter — a defaulted one would let a future caller silently restore the under-count. The counts (submission 3 = session KV get + session user read + insert batch; share 4 = those plus `resolveSourceLink`; a D1 `batch()` costs one subrequest however many statements it holds) live beside the constant with their derivation.
5. Return the `AdvanceResult`, or `null` on every declined path above. The awaited form is what tests drive, and returning the result rather than `void` is what makes the whole-invocation cap assertable and lets a guard test distinguish "declined" from "ran and changed nothing". `kickSourceInspectionInBackground` stays `void` — routes never inspect it.

**Why `"inspect"` mode over `"cron"`:** the precheck already proves the source is idle with no completed pass — exactly the state `"inspect"` claims (and it refuses `failed` sources, which must stay admin-driven). `"cron"` mode would also be claimable here, but `"inspect"` makes the intent explicit and keeps failed-state semantics on the admin.

**Why a guarded read + `"inspect"` instead of calling `pickCronCandidate`/`cronAdvanceOne`:** the kick must target *this* source, not "the oldest claimable fleet-wide" — the cron's rotation semantics would starve a fresh submission behind older ones, which is the exact problem being fixed.

### D2 — Fire-and-forget via `ctx.waitUntil`, wrapped in try/catch

Both call sites go through ONE exported wrapper rather than inlining the block, so the `.catch` (the only thing keeping a rejecting kick from becoming an unhandled rejection), the try/catch, and the subrequest accounting cannot be forgotten by a future call site. Each route then queues the kick in a single line.

```ts
// src/routes/inspection.ts
export function kickSourceInspectionInBackground(
  c: KickContext,           // { env, executionCtx } — the slice the kick needs
  sourceId: number,
  trigger: KickTrigger,     // "submission" | "share" — required; see D1
): void {
  try {
    c.executionCtx.waitUntil(
      kickSourceInspection(c.env, sourceId, trigger).catch((err) =>
        console.error(`[auto-inspection] ${trigger} kick for source ${sourceId}:`, err)),
    );
  } catch {
    // No ExecutionContext (direct app.fetch in unit tests) — skip silently;
    // the 5-minute cron's first_pass tier still covers the source.
  }
}
```

Call sites, after the successful batch and before the response is built: `kickSourceInspectionInBackground(c, row.id, "submission")` in `POST /api/me/sources`, and the same with `sourceLinkId` / `"share"` in `POST /api/links` when `type === "gp_share"`.

- **Fire-and-forget, not awaited**: the submission response must not wait on Drive listing; `waitUntil` keeps the invocation alive after the response is sent.
- **try/catch on `c.executionCtx`**: Hono throws when no ExecutionContext exists (unit tests calling `app.fetch` directly); swallowing keeps those callers working, with the cron as the safety net.
- **Logged, never thrown**: a Drive outage at submission time must not fail the submission — the cron retries later anyway. BOTH log paths name the trigger and the source id: the `.catch` for a thrown error, and the `failed`/`rejected` outcome branch, because the commonest real failure (a Drive permission error on a folder the customer has not shared) arrives as a `failed` OUTCOME without ever throwing.

### D3 — Hook points: submission AND share creation

- `POST /api/me/sources` (customer submission) — the primary trigger: this is the moment work arrives.
- `POST /api/links` `type=gp_share` (admin records the backup share) — covers sources created by the admin directly (no customer submission) and re-shares; the guard makes it a no-op for anything already inspected/running.

Both call the same helper with the source id (for shares: the validated `source_link_id`). No hook on admin *source* creation: admins frequently pre-create sources before customers share the folder, so a 403 → `failed` there is near-certain and premature, and `failed` sits outside every cron tier (admin Retry only). Customer submission IS hooked even though it carries the same failure mode, because by then the folder is probably shared and the customer has just acted — see Risks for what that trade actually costs.

### D4 — No audit-row changes

`advanceInspection` already writes `inspection.start/complete/fail` audit entries with the resolved admin actor; the kick needs no additional audit surface. The submission/share `link.create` audit rows already record who triggered the chain.

### D5 — Album feed revalidates while an album is in flight (added after review)

The kick closes submit→quote, but both album pages fetched only on mount, so the quote sat unread until a reload. `useAlbumRevalidation(albums, silentReload)` — new, `src/app/use-album-revalidation.ts`, called from `AlbumListPage` and `AlbumDetailPage`:

- **Polls only while at least one album is `backing_up`, and only while the page is visible** (`visibilitychange`, plus `focus`/`blur` for desktop window switches where the document stays visible), and revalidates once on becoming visible. "Once" is enforced by de-duplicating on an actual *transition*, tracked in a ref: a tab return fires BOTH `visibilitychange` and window `focus`, so handling each unconditionally issues two identical requests — and two unordered responses, which is what makes the stale-response guard below necessary.
- **10 s for the first 3 minutes, then 60 s**, with the window measured from the start of the *in-flight episode* (`episodeStartRef`, cleared once nothing is `backing_up`) rather than from the effect's last run. Anchoring it to visibility instead would restart the fast window on every tab switch, so a customer who alt-tabs more often than every three minutes would poll at 10 s for the whole session and the bound would be fictional. The bound is load-bearing: `backing_up` is `deriveAlbumStatus`'s catch-all and is also what a customer sees when inspection *failed* — an unshared folder never leaves it on its own.
- **Backs off, then stops, on repeated failure.** A silent revalidation shows the customer nothing, so an expired session or an unreachable worker would otherwise be polled forever. The loader resolves `true`/`false`; consecutive failures double the interval to a 5-minute ceiling and the fifth stops the chain. Recovery is then navigation or the next visibility transition.
- **The interval policy is a pure exported function**, `nextPollInterval(elapsedMs, consecutiveFailures)`. Deliberate: the suite has no DOM and no React renderer (`cloudflareTest` rejects a custom `environment`, and there is no `@testing-library`/`jsdom`/`happy-dom` dependency), so the normative bounding rule is unit-testable in the Workers pool while the listener/timer wiring is verified manually.
- **A `setTimeout` chain, not `setInterval`**, so the chain cannot overlap *itself* when a response is slow. It does NOT serialize the mount load, the visibility refetch or the submission POST against the chain — those are unordered, which is what the next bullet handles.
- **Revalidation is silent AND stale-guarded.** `load({ silent: true })` skips `setError(null)` / `setRevalidated(false)` and swallows its own failures: on the detail page resetting `revalidated` would drop a confirmed not-found back to the spinner on every tick, and one failed poll must never replace rendered content. It *does* clear the error on **success**, the fresh list being authoritative — otherwise "Could not load this album" outlives the data that disproves it, and the error branch outranking the confirmed-absent one leaves a Retry on screen for a provable not-found. On the list page every local mutation bumps an `epoch` ref, and a silent response captured before that bump is discarded: a poll issued just before a submission resolves with a server list built before the insert, so applying it would delete the card `onCreated` just prepended, write the stale list to the cache, and — because `justCreatedId` is never cleared — replay the entrance animation when the next poll brought the card back.

It ships as an `album-portal` spec delta (one ADDED requirement) because a customer-visible refresh behaviour is a capability, not an implementation detail.

## Risks / Trade-offs

- [Submission spikes Drive listing load at submit time instead of cron time] → Bounded PER INVOCATION by the existing 50-subrequest/5-page chunk cap; big trees checkpoint and the cron continues them. First page + claim is cheap (~5–10 subrequests). That cap is per invocation, not aggregate: the cron's one-source-per-tick rule was an implicit fleet-wide throttle (~12 first passes/hour) and the kick removes it, so first-pass Drive load becomes proportional to submission rate. Being precise about what bounds that rate: customers are admin-provisioned and no signup exists anywhere (reserved paths 404), which limits *who* can submit but **not how often** — one provisioned or compromised customer can loop `POST /api/me/sources`, and each iteration creates a source row and immediately walks a folder under the admin's Drive identity. The deferral of a rate limiter to a separate capability is a deliberate decision, recorded in Open Questions, not a consequence of the provisioning model. Load-shedding is also only partial, and the split matters: **Drive API** 429/5xx/quota classify as `transient` (`classifyDriveError`) and checkpoint the run claimably instead of parking it in `failed`, so the cron resumes them; the **OAuth token endpoint** is the exception — a 429/5xx there throws a plain `Error`, not a `DriveApiError`, so `failSource` records `failed`, which is outside every cron tier. Worse, `getAccessToken` has no in-flight dedupe and the cache is per isolate, so N concurrent kicks on a cold-cache isolate issue N token-endpoint calls rather than one; the cron's serialization made a token-endpoint 429 near-impossible before, and this spike makes it plausible. Single-flight token minting belongs in `billing`/`oauth`, not in this change.
- [Duplicate/concurrent advancement between kick, cron, and admin Inspect] → The lease claim is the single gate; the kick goes through `advanceInspection`, so losers exit with no side effects (existing, tested semantics).
- [Customer submits a folder not yet shared with the admin] → The first listing 403 marks the source `failed`, naming the admin email to share with (spec: Sharing and authentication failure modes). **This is the change's real cost, accepted deliberately.** `failed` is claimed by NO cron tier — tier 1 requires `running`, tiers 2–4 require `idle` — so recovery is an admin Retry and nothing else; the engine itself depends on that ("must not park the source in `failed` (outside every cron tier)", `src/billing/inspection.ts`). Pre-change the source reached the same `failed` state at the next cron tick anyway; what the kick removes is the ≤5-minute window (longer under backlog — the cron advances one source per tick) in which a customer who granted viewer access right after submitting was still picked up automatically. That made the case *sometimes* self-healing, not usually: nothing prompts the customer to share (the submit sheet asks only for link, title and description), so self-healing needed an unprompted share inside that window. Post-change the window is ~0 and an admin Retry is always required. The customer sees no signal either way, and discovery is entirely pull-based on the admin side: `InspectionControls` renders the badge and `failedReason` on the admin Links page — and renders nothing at all when the URL does not parse as a Drive folder link, so a malformed-URL `failed` has no Retry button. Accepted because the failure is *recorded* within seconds instead of up to five minutes and the recorded reason already names the email to share with, so an admin already looking at the Links page can act at once; that is judged cheaper than the delay it replaced. Stated honestly: there is no notification path (the email transport exists for login codes only), so this shortens time-to-record, **not** time-to-discovery. Rejected alternatives: (a) add share-first copy to the submit sheet — expands this change into the customer UI and the album-portal spec and still does not close the race, but it is the only lever that lowers the failure *rate* in either regime, so it is worth a follow-up change; (b) leave a kick-driven permission failure at `idle` so the cron retries it — changes failure semantics shared with admin Inspect and the cron and needs a `billing` spec delta, so it belongs in its own change.
- [waitUntil work can be cut off by invocation limits on huge first chunks] → Same risk profile as an admin Inspect click; the checkpoint + cron reclaim covers it.
- [Unit tests calling `app.fetch` without an ExecutionContext] → try/catch in D2. For whoever writes the tests: `SELF.fetch` DOES have an ExecutionContext, but it runs against the pool bindings where `test/oauth-unset.ts` pins `GOOGLE_*` to `""`, so the kick returns at its first line and nothing is observable (and setting the trio in `vitest.config.ts` breaks the existing "not configured → 503" test). Observing the kick requires `app.fetch(req, configuredEnv, createExecutionContext())` plus `await waitOnExecutionContext(ctx)` with the FakeDrive/OAuth stubs — recorded in tasks 4.3/4.4 so the two documents do not disagree.

## Migration Plan

Deploy as a normal worker release — no schema migration, no config change, no data backfill. Rollback = revert the release; sources submitted meanwhile simply fall back to cron/manual dispatch, and the album feed falls back to revalidating on mount and navigation only. The `inspection-dispatch` spec is additive; the `billing` delta only widens the allowed trigger list; the `album-portal` delta adds client-side revalidation and changes no API surface.

## Open Questions

- Should the kick also fire on admin **source** creation (not just share creation)? Deferred — see D3 (un-shared folders would go straight to `failed`). Revisit if admins want it behind a per-call flag later.
- Should `POST /api/me/sources` carry a per-customer submission throttle? Risk #1 defers it; the implicit fleet-wide throttle the cron provided is gone, and provisioning bounds who can submit rather than how often.
- Should `getAccessToken` de-duplicate in-flight mints (single-flight)? Risk #1 identifies N concurrent cold-cache kicks issuing N token-endpoint calls. It belongs in `billing`/`oauth` and affects the cron and admin actions equally, so it is not specific to this change.
