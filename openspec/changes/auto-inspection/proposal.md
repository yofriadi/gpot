# Auto Inspection

## Why

A quotation only exists after an inspection pass completes (`advanceInspection` → `planAutoIssue` in the completion batch), but **nothing triggers inspection when work arrives**: neither the customer's folder submission (`POST /api/me/sources`) nor the admin's share-link creation (`POST /api/links`, `gp_share`) starts a pass. The price therefore appears only when the admin clicks **Inspect** or when the 5-minute cron eventually reaches the source — and the cron advances at most **one source per tick**, silently no-ops when OAuth is misconfigured, and never runs in local dev. The intended flow is: submit → inspect → billing calculated → price shown.

## What Changes

- **Share-triggered first-pass kick (fire-and-forget)**: after a successful customer source submission (`POST /api/me/sources`) or admin `gp_share` creation (`POST /api/links`), the worker kicks off the source's **first inspection pass** in the background via `ctx.waitUntil` — no admin click, no waiting for the cron tick.
- The kick reuses the existing leased advancement path (`advanceInspection` in `inspect` mode) and is **guarded to the exact state the cron's `first_pass` tier claims** (idle, never completed, non-cancelled, Drive-folder URL); every other state (running, failed, resumable checkpoint, pending metadata, non-Drive URL, OAuth unconfigured) stays the cron's/admin's job and the kick is a silent no-op.
- The HTTP response is never delayed by Drive work; kick failures are logged only (`console.error`), never surfaced to the submission response.
- The 5-minute cron, the Inspect/Continue/Retry actions, and pass-completion auto-quoting are **unchanged** — large trees still checkpoint and are continued by cron exactly as today.

## Capabilities

### New Capabilities

- `inspection-dispatch`: share-triggered first-pass kick — how and when a submission or share-link creation starts the first inspection pass immediately, the guards (claim eligibility, OAuth, Drive URL), and the fire-and-forget/non-blocking response contract.

### Modified Capabilities

- `billing` (requirement **Leased inspection advancement**): the set of allowed advancement triggers grows from "admin actions + cron" to "admin actions + cron + submission/share-triggered kick". Lease/claim semantics, chunking, and the one-source-per-tick cron rule are unchanged.

## Impact

- **Code**: `src/routes/me.ts` (submission hook), `src/routes/links.ts` (gp_share hook), `src/routes/inspection.ts` (new exported kick helper sharing `advanceInspection` deps), tests.
- **APIs**: no request/response schema changes; submission and share responses are unchanged (the kick is background).
- **Systems**: Drive API listing load rises at submission time (was: at cron/manual time) — bounded by the existing 50-subrequest/5-page chunk cap; the lease claim prevents duplicate concurrent runs between the kick, the cron, and manual Inspect.
- **Ops**: no new secrets or config; if `GOOGLE_*` OAuth is unset the kick skips exactly like the cron does.
