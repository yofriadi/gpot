# Auto Inspection

## Why

A quotation only exists after an inspection pass completes (`advanceInspection` → `planAutoIssue` in the completion batch), but **nothing triggers inspection when work arrives**: neither the customer's folder submission (`POST /api/me/sources`) nor the admin's share-link creation (`POST /api/links`, `gp_share`) starts a pass. The price therefore appears only when the admin clicks **Inspect** or when the 5-minute cron eventually reaches the source — and the cron advances at most **one source per tick**, silently no-ops when OAuth is misconfigured, and is never reached by `worker.ts`'s `scheduled()` handler under `vite dev` (a dev-only cron-tick route compensates when `DEV_CRON_TICK=1`). The intended flow is submit → inspect → billing calculated → **price shown**, and reaching *shown* takes two fixes: dispatch was missing, and the album feed revalidated only on mount and navigation, so even a quote that landed immediately stayed invisible until the customer reloaded.

## What Changes

- **Share-triggered first-pass kick (fire-and-forget)**: after a successful customer source submission (`POST /api/me/sources`) or admin `gp_share` creation (`POST /api/links`), the worker kicks off the source's **first inspection pass** in the background via `ctx.waitUntil` — no admin click, no waiting for the cron tick.
- The kick reuses the existing leased advancement path (`advanceInspection` in `inspect` mode) and is **guarded to the exact state the cron's `first_pass` tier claims** (idle, never completed, non-cancelled, `https://drive.google.com/` URL prefix); every other state (running, failed, resumable checkpoint, pending metadata, non-Drive URL, OAuth unconfigured) stays with the cron where its tiers reach it and with the admin actions otherwise, and the kick is a silent no-op.
- The HTTP response is never delayed by Drive work; kick failures are logged only (`console.error`), never surfaced to the submission response.
- The 5-minute cron's **behaviour**, the Inspect/Continue/Retry actions, and pass-completion auto-quoting are **unchanged** — large trees still checkpoint and are continued by cron exactly as today. The cron's `first_pass` tier predicate is now *shared* with the kick (extracted into one constant, not rewritten), so the two cannot drift.
- **Bounded album-feed revalidation**: both album pages now revalidate in the background while an album is `backing_up` and the page is visible, so a kicked quote appears without a reload. Deliberately bounded — 10 s for the first 3 minutes then 60 s, measured from the start of the in-flight episode so tab switching cannot restart it; silent; paused while hidden; de-duplicated so a tab return issues one request rather than two; stopped entirely when nothing is in flight; and backed off, then stopped, after repeated failures — because `backing_up` is also the status of an album whose inspection *failed* and which never resolves on its own.

## Capabilities

### New Capabilities

- `inspection-dispatch`: share-triggered first-pass kick — how and when a submission or share-link creation starts the first inspection pass immediately, the guards (claim eligibility, OAuth, Drive URL), and the fire-and-forget/non-blocking response contract.

### Modified Capabilities

- `billing` (requirement **Leased inspection advancement**): the set of allowed advancement triggers grows from "admin actions + cron" to "admin actions + cron + submission/share-triggered kick". Lease/claim semantics, chunking, and the one-source-per-tick cron rule are unchanged.
- `album-portal` (new requirement **Album feed revalidates while a quotation can still land**): background revalidation of the album list and detail routes while an album is in flight, with the silent/no-flash guarantees the existing cache requirement already assumes. The cached synchronous first paint, the album DTO, the status derivation, and the API surface are unchanged.

## Impact

- **Code**: `src/routes/inspection.ts` (the exported kick helper + fire-and-forget wrapper, sharing `advanceInspection` deps), `src/routes/me.ts` (submission hook), `src/routes/links.ts` (gp_share hook), `src/billing/inspection.ts` (the `first_pass` claim predicate extracted into one shared constant plus an `isFirstPassClaimable` guard read — the cron query is semantically identical — the extracted fragment differs only in whitespace and indentation), `src/app/use-album-revalidation.ts` (new bounded revalidation hook), `src/app/pages/AlbumListPage.tsx` and `AlbumDetailPage.tsx` (a `silent` reload option plus the hook), tests.
- **APIs**: no request/response schema changes; submission and share responses are unchanged (the kick is background).
- **Docs**: `docs/billing-runbook.md` §4.1 (when a permission failure now surfaces, and that discovery is pull-based) and §6 (dispatch is no longer cron-only; the album feed now revalidates in the background while an album is in flight).
- **Systems**: Drive API listing load rises at submission time (was: at cron/manual time) — bounded by the existing 50-subrequest/5-page chunk cap; the lease claim prevents duplicate concurrent runs between the kick, the cron, and manual Inspect. The album feed also gains recurring `GET /api/me/sources` traffic: up to 6/min per visible album page that has an in-flight album, falling to 1/min after the fast window, and stopping when nothing is `backing_up`. A cheap D1-backed read with no Drive calls, but it is new, it is the cost the polling bound exists to justify, and it is per open tab.
- **Ops**: no new secrets or config; if `GOOGLE_*` OAuth is unset the kick skips exactly like the cron does.
