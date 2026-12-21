# Billing & Metering — Operations Runbook

Operational guide for the Drive-inspection billing system. Covers OAuth setup, secret rotation, the global pause flag, inspection troubleshooting, manual/online payment operations, and release/cutover gates.

---

## 1. Admin OAuth (Google Drive, `drive.readonly`)

> This is the **Drive inspection** OAuth client — a different Google Cloud
> project from the **sign-in** client (`GOOGLE_AUTH_CLIENT_ID` /
> `GOOGLE_AUTH_CLIENT_SECRET`, scopes `openid email profile`). Keep them
> separate: the sign-in client must never carry `drive.readonly`, and this
> project must never register the `/api/auth/google/callback` redirect. See §7.

Inspection reads **metadata only** (no file content) under the **admin's own Google account** via an OAuth refresh token stored as Worker secrets. No tokens are ever stored in D1.

### 1.1 Create OAuth credentials (one-time)

1. In the Google Cloud console, create (or reuse) a project for the backup service.
2. Enable the **Google Drive API**.
3. Configure the **OAuth consent screen** (External):
   - Add the scope **`https://www.googleapis.com/auth/drive.readonly`**.
   - Add the admin's Google account as a **test user** (required while the app is in testing mode).
4. Create an **OAuth client ID** of type **Web application**.

### 1.2 Capture the refresh token (one-time)

The refresh token is long-lived and is what the Worker uses to mint short-lived access tokens. Capture it once with the OAuth 2.0 playground or a tiny script.

**Via OAuth 2.0 Playground:**

1. Go to `https://developers.google.com/oauthplayground`.
2. Click the gear icon → check **"Use your own OAuth credentials"** and paste the **Client ID** and **Client Secret** from step 1.1.
3. In the scope box, enter `https://www.googleapis.com/auth/drive.readonly` and click **Authorize APIs**.
4. Sign in with the **admin's Google account** and consent.
5. In **Step 2 (Exchange authorization code for tokens)**, click **Exchange authorization code for tokens**.
6. Copy the **refresh_token**.

> Note: A refresh token is issued only on the **first** consent (or after
> revoking access). If you don't get one, revoke the app's access in the
> admin's Google account permissions page and re-consent with
> `access_type=offline&prompt=consent`.

### 1.3 Store secrets as Worker secrets

```sh
cf workers secrets update GOOGLE_CLIENT_ID --text <value>
cf workers secrets update GOOGLE_CLIENT_SECRET --text <value>
cf workers secrets update GOOGLE_REFRESH_TOKEN --text <value>
```

These three are read by `src/billing/oauth.ts`. The Worker mints short-lived access tokens in memory (cached per isolate, refreshed ~1 min before expiry). **Never** commit them or store them in D1.

---

## 2. Rotating secrets

If the refresh token is rejected (Drive inspection stops and the global pause flag is set — see §3), rotate it:

1. Re-capture a refresh token (§1.2) — revoke the old one in the admin's Google account permissions page first if compromised.
2. Update the secret(s):
   ```sh
   cf workers secrets update GOOGLE_REFRESH_TOKEN --text <value>
   # and GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET if the client changed
   ```
3. Redeploy: `pnpm run deploy`.
4. Clear the pause flag (§3).

---

## 3. The global pause flag

When Drive **rejects the admin OAuth token**, the inspection engine sets the KV flag `inspection:paused` and pauses **all** inspection runs (the ONLY pause mechanism). The admin sees a banner in the admin UI.

**To clear:**

1. Fix the underlying cause (rotate the token — §2).
2. In the admin UI, click **Clear pause** on the banner. This deletes the KV flag and audits `inspection.pause_cleared`.

The pause flag lives in the `SESSIONS` KV namespace (key `inspection:paused`). It is also clearable via `cf kv keys delete inspection%3Apaused --namespace-id 054533420b6247189febfd19628bcd30`.

A rejected metadata-only poll releases its lease back to **idle** under this global pause. Clearing it lets cron resume polling/pricing without another tree pass or restarting the 24-hour hold. A failed real tree pass still needs **Retry**. Retry preserves the original cursor when the latest failure audit identifies metadata-only work. If folder resolution failed before a requested tree pass could claim its lease, Retry resolves the folder and performs that pass; an empty checkpoint is not treated as metadata-only evidence.

---

## 4. Inspection troubleshooting

### 4.1 Permission failure ("folder not shared")

**Symptom:** Source state `failed`, `failed_reason` names the admin email: "The Drive folder is not shared with the service account. Ask the customer to share it (viewer) with `<admin email>`."

**Fix:** Have the customer share the Drive folder (Viewer) with the named admin account, then click **Retry**. Previously committed pages and their billing invalidations are retained; a failure on the initial page meters nothing.

**When it surfaces:** at submission time. The submission/share kick starts the first pass immediately, so a folder the customer has not shared lands in `failed` within seconds of submitting rather than at the next cron tick — and `failed` is outside every cron tier, so **Retry is the only recovery**. Discovery is still pull-based: the badge and reason render on the admin Links page (`InspectionControls`), and nothing sends a notification, so check there after onboarding a customer. Note that `InspectionControls` renders nothing for a URL that is not a Drive folder link, so such a source has no Retry button — correct it by editing the source URL to a supported folder form, which clears the failure and resets the inspection (§4.5). Cancelling is blocked once the source has `gp_share` links, and the URL edit is preferable regardless: it preserves the row and its audit history.

### 4.2 Pending metadata (videos with lagging dimensions)

**Symptom:** Some video entries show `pending_metadata` and quote creation is blocked ("N entries are pending metadata").

**Cause:** Drive populates video metadata (dimensions/duration) lazily.

**Fix:** The source is **held** during this window (§5a): automatic polls re-check a bounded number of pending entries, and once Drive fills the metadata the entry becomes billable in place. If metadata is genuinely and permanently unavailable, see §5a's remedy — the recovery endpoint's `pending_metadata` override. **Review cannot resolve a pending row** — by design it only handles `needs_review` entries (`src/billing/quotes.ts`).

### 4.3 Quota / 5xx (transient) failure

**Symptom:** No failure at all — a transient Drive error (during a listing page, or while resolving an `open?id=` link before the first claim) now **checkpoints the run claimably** instead of parking it in `failed`: mid-walk the state stays `running` with the lease released and the checkpoint retained (cron's tier-1 scan retries the interrupted page); pre-claim the source is simply left untouched (cron's first-pass tier retries the resolution).

**Fix:** Wait for the next cron tick, or click **Continue** to resume the same pass immediately — the run re-claims the current page token, discovered folder queue, and completed-folder count, including progress committed earlier in the interrupted invocation. The completed-pass cursor never advanced. (The state is not `failed`, so **Retry** reports "nothing to retry" — that is correct.) Metadata-only polls retain unresolved entries and rotate attempted rows; transient quota/5xx errors stop that poll's fetch loop but commit prior resolutions for the next tick. Quota-related Drive 403s are transient, not sharing failures.

### 4.4 Stuck lease

**Symptom:** A run appears `running` but makes no progress; **Continue** reports "busy".

**Cause:** The holding invocation crashed. The lease has a 5-minute TTL.

**Fix:** Wait for the lease to expire (≤5 min), then click **Continue** (or let cron reclaim it). No manual DB surgery is needed — expired leases are reclaimable via a single conditional UPDATE.

### 4.5 Non-Drive URL

**Symptom:** Inspection actions are hidden; calling the endpoint returns a clear "Inspection unavailable" error.

**Fix:** Only `https://drive.google.com/drive/folders/<id>`, `/drive/u/N/folders/<id>` (with optional `?resourcekey=`), and `https://drive.google.com/open?id=<id>` (resolving to a folder) are supported. Edit the source URL (only allowed before any quote) to a supported form.

Permanently invalid URLs and `open?id=` links resolving to a non-folder are marked failed so they leave the first-pass queue. An allowed URL edit clears that failure and resets the inspection.

### 4.6 Pricing validation failure

**Symptom:** Inspection state `failed` with `Pricing failed: … Correct ledger metadata or the rate card, then Retry.` The lease is released; cron does not repeatedly retry invalid numeric inputs.

**Fix:** Inspect the named metadata/price quantity with the operator and correct the underlying data or append a valid rate card. Do not bypass safe-integer checks or alter historical quotes/payments. Then click **Retry**. A completed tree resumes its saved completion checkpoint without listing it again; failed metadata-only pricing keeps the original cursor and does not restart the hold. Review backfills that would overflow frozen totals/detail reject before changing the row, so those entries remain reviewable.

No-change inspections on issued or paid-and-current sources do not calculate a new amount at the current card. An unrelated later rate-card increase cannot make those inspections fail while their pinned quote remains in force.

---

## 5. Manual payment correction (QRIS)

Payments are recorded **manually** by the admin against an issued quote (or settled automatically via SumoPod Managed Payment in §8).

> **Pricing note (single flat per-GB model):** quotes price at the active rate card (seeded v1 default in `migrations/0000_init.sql`: **Rp 5.000/GB**, minimum online payment **Rp 10.000**) — `amount = bytes_idr = ceil(per_gb_idr × total_bytes / 10⁹)`. The quote panel shows the **Google One tier reference** (cheapest covering plan's monthly price vs the one-time price) — display-only, never part of the charged amount. If Google reprices, update `GOOGLE_ONE_TIERS` in `src/billing/google-cost.ts`. Full formula, minimum-order rules, and worked examples: **[docs/pricing-reference.md](./pricing-reference.md)**.

**Normal flow (automatic quotation):**

1. Submit the source; the first inspection pass walks the folder and meters the ledger.
2. When a pass completes, the system prices the source **automatically** — an `issued` quote appears in the Billing panel with no admin action. (The manual create/issue endpoints still exist, **recovery-only**; see §5a.)
3. If entries are still `pending_metadata`, the source is **held** for up to **24 hours** from the pass-start cursor (panel: "Being measured — price follows metadata fill-in", naming the unresolved count and the hold bound). Metadata polling continues; at hold expiry the billable subset is priced as-is with the unresolved count audited.
4. At most one automatic amount per source per **24-hour cooldown**. A ledger change inside the window marks the quote `stale` (or keeps a paid source `billing_unsettled`) and the re-price follows by itself after the cooldown; no payment is accepted in between.
5. When the customer pays, click **Record payment**, enter the **exact quote amount** (whole IDR) and an optional note. The amount is validated to equal the quote; the quote flips to `paid` and the source becomes `billing_ok`.

### 5a. Automatic-quotation states and remedies

- **Held past the 24h bound with pending still nonzero:** this resolves itself — the next advance prices the billable subset as-is (the hold-expiry issue), so there is usually nothing to do. Where metadata is genuinely and permanently unavailable, the tool is the **recovery endpoint's `pending_metadata` override** (`POST /api/billing/sources/:id/quotes` with `overrides: ["pending_metadata"]`) — NOT Review, which by design rejects `pending_metadata` rows (`src/billing/quotes.ts`). Do not exclude or backfill a pending row; that operation cannot succeed. **The recovery endpoint creates a `draft`; finish the recovery explicitly:** issue it (`POST /api/billing/quotes/:id/issue`) or void it (`POST /api/billing/quotes/:id/void`) once the metadata turns out to be recoverable after all. Within the 7-day poll window this is optional — the automatic path voids the draft and issues on its own — but past that window nothing claims the source while the draft is active, so the manual issue/void is the only exit from a draft-blocked source.
- **Cooldown-suppressed (a stale quote, or paid + billing_unsettled):** temporarily not payable by design. The panel shows "ledger changed — updated price to follow" with no payment action. Once the cooldown elapses, the next eligible cron advance can price it. Pending entries use the poll tier within seven days; zero-pending sources use database-only reissue. **At and after seven days, outstanding pricing uses database-only reissue even if metadata remains pending.** The cutoff stops Drive calls, not the replacement bill. Higher-priority work can delay it. Do not bypass a normal cooldown with recovery.
- **Growth on a settled source is NOT discovered automatically:** cron never re-walks a source that has completed a pass. The re-issue path completes a _suppressed_ re-bill (late `pending_metadata` resolution inside the 7-day poll window) but does not _discover_ growth. Discovering growth requires a new inspection pass — scheduled re-inspection is the deferred follow-up change.
- **Completed billable source awaiting its first quote:** with no active quote and billing_ok unset, cron retries pricing. Pending entries use polling within seven days; a source with no pending entries or an expired polling window uses database-only pricing. A still-running tree pass must finish first. A recovery draft stays hidden in the panel and must be explicitly issued/voided when no poll or completing pass can replace it.
- **Snapshot changed during pricing:** automatic pricing retries up to three times. Exhausted completion attempts keep the tree checkpoint for cron; historical quotes/amounts and the completion cursor are not partially changed.

**Corrections:**

- **Wrong amount attempted:** an off-amount payment is rejected; nothing is recorded. Enter only the exact amount on the current issued quote.
- **Payment recorded against the wrong quote:** there is **no supported reversal, refund, transfer, or difference-only payment endpoint**. Paid quotes cannot be voided, and an unchanged billing_ok source cannot be re-quoted. Stop and reconcile with the operator; preserve the payment/audit history. Do not fabricate ledger growth or record a difference against a full quote.
- **Source changed after payment:** every billable ledger-write transaction clears outdated coverage and sets billing_unsettled, including changes discovered before a pass completes and Review backfills. The next price covers the full current billable ledger at the current card, not a difference balance; the API accepts only that exact amount. Any credit/refund arrangement requires separate operator reconciliation.
- **Stale quote:** a billable-content change invalidates it in the same transaction as the ledger write. Same-second changes and removals from the billable subset count; excluding an already non-billable needs-review row does not. Replacement voids the old stale row without changing its frozen amount.

**If Google reprices Google One:** the tier constants (capacities and monthly prices, currently the July 2026 Indonesian lineup — Free 15 GB Rp 0, 30 GB Rp 14.500, 100 GB Rp 32.000, 400 GB Rp 75.000, 2 TB Rp 158.000, 5 TB Rp 309.000) live in **`src/billing/google-cost.ts` → `GOOGLE_ONE_TIERS`**. Update them there (a constants-only code change), adjust `docs/pricing-reference.md`'s provenance/as-of date, and re-run the tests.

All billing events (quote create/issue/void/stale, payments, gate set/clear) are audit-logged.
---

## 6. Data & invariants quick reference

- **One ledger entry per file per source** — insert-only except the named update exceptions; pricing columns (`width`, `height`, `duration_ms`) are the source of truth.
- **At most one active quote** (`draft`/`issued`) per source — enforced by a partial unique index.
- **`billing_ok`** is set only by an accepted payment; cleared by a coverage violation or a cancel-then-reopen. **`billing_unsettled`** is set on any post-payment clear and cleared only by a payment.
- **Cron:** every 5 minutes, at most one source by `(priority, updated_at ASC)`: released/expired running work, first pass, metadata poll, database-only pricing. Fairness is within a tier; higher tiers may delay lower ones. No scheduled re-walk of settled sources.
- **Dispatch is no longer cron-only:** a customer submission (`POST /api/me/sources`) or an admin `gp_share` creation (`POST /api/links`) also kicks that source's FIRST pass immediately in the background (`ctx.waitUntil`), guarded to exactly the first-pass tier's claim state — idle, never completed, not cancelled, and a `https://drive.google.com/` URL (the tier matches the host prefix, so a non-folder Drive URL is claimed and then marked `failed` by folder resolution) — so the kick is a silent no-op in every other state. Those states stay with the cron where its tiers reach them and with the admin actions otherwise; note that a non-Drive URL is reached by NO tier (all four require the Drive URL prefix), so it is admin-only. The lease claim still gates the kick, the cron and a manual Inspect against each other; a contended kick loses with no side effects. Kick failures are logged (`[auto-inspection]`), never surfaced in the HTTP response.
- **Per-invocation budget:** ≤5 listing pages or up to 35 pending gets; total Drive + D1 + KV subrequests ≤50, including token mint, entry-point session/selection reads, and bounded pricing retries.
- **Consistency:** ledger revision changes and quote/paid-coverage invalidation share a transaction. Pricing and payment recheck the revision at commit. URL reset and ledger deletion are one guarded transaction; cancelled sources cannot bypass rebilling through an intermediate status.
- **Review during inspection:** a concurrent backfill can make the current listing response obsolete. The invocation checkpoints that same page and reports "Ledger changed during listing — continue to retry the page"; cron/Continue re-fetches it. The admin's supplied dimensions are not overwritten and the completed-pass cursor does not advance on the conflict.
- **Customer album feed:** revalidates on mount and navigation, plus a **bounded background poll** while an album is `backing_up` and the page is visible — 10 s for the first 3 minutes of that in-flight episode, then 60 s (the window is anchored to the episode, not to visibility, so switching tabs does not restart it) — and refetches exactly once when the page becomes visible or the window regains focus. A quote issued by the submission kick therefore reaches the customer **without** a reload. The poll stops entirely once nothing is `backing_up`, and that bound is load-bearing rather than a nicety: `backing_up` is `deriveAlbumStatus`'s catch-all and is also what a customer sees when inspection _failed_ (§4.1), so such an album never settles on its own and an unbounded poll would run for the page's whole lifetime. Repeated failures back the interval off to a 5-minute ceiling and then stop the poll, because a silent revalidation shows the customer nothing and an expired session is not worth polling forever; navigation or a tab return restarts it. Background revalidations are silent: a _failed_ poll leaves rendered content and any error state exactly as they were, while a _successful_ one clears a stale error, the fresh list being authoritative. A cold load still shows the error with Retry and never an empty album list.

---

## 7. Production release & Google OAuth verification gates

Database schema and seed history are consolidated into `migrations/0000_init.sql` and `migrations/0001_upload_progress.sql`. Before deploying a release to production (`https://gpot.web.id`):

### 7.1 Blocking gates (abort on any failure)

1. **Remote schema parity.** Confirm the remote database migration state and foreign-key integrity:

   ```sh
   cf d1 migrations list 93ba45de-ded8-469c-9fd4-98ada48932a4
   cf d1 query 93ba45de-ded8-469c-9fd4-98ada48932a4 --sql \
     "SELECT name FROM sqlite_master WHERE type IN ('table','index') ORDER BY name;"
   cf d1 query 93ba45de-ded8-469c-9fd4-98ada48932a4 --sql "PRAGMA table_info(users);"
   cf d1 query 93ba45de-ded8-469c-9fd4-98ada48932a4 --sql "PRAGMA foreign_key_check;"
   ```

   If migrating an existing environment whose `d1_migrations` history predates the consolidated `0000_init.sql` / `0001_upload_progress.sql` baseline, recreate or reconcile the remote D1 database intentionally before running `pnpm run db:migrate:remote`.

2. **User-email & admin audit.** Confirm the admin account is seeded (`docs/admin-setup.md`) and existing rows belong to the expected owners:

   ```sh
   cf d1 query 93ba45de-ded8-469c-9fd4-98ada48932a4 --sql \
     "SELECT id, email, name, role, google_sub FROM users ORDER BY id;"
   ```

   Resolve any address that is not a Google account the customer actually controls _before_ opening traffic, because the first sign-in with that address claims the row (§7.4).

3. **Dedicated sign-in-only GCP project.** In a project separate from the Drive inspection client (§1.1): OAuth consent screen **In production**, and a Web Client with `https://gpot.web.id/api/auth/google/callback` registered (plus a dev client with `http://localhost:5173/api/auth/google/callback` in the same sign-in project). Consent scopes: `openid email profile` only.
4. **Secrets.** Ensure all required Worker secrets are set (`cf workers secrets update APP_ORIGIN --text …` = `https://gpot.web.id`, `GOOGLE_AUTH_CLIENT_ID`, `GOOGLE_AUTH_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `SUMOPOD_PAY_API_KEY`, `SUMOPOD_WEBHOOK_SECRET` / `SUMOPOD_WEBHOOK_TOKEN`, and optionally `UPLOAD_PROGRESS_TOKEN`, `ALERT_WEBHOOK_URL`). Sign-in fails closed (302 → `/login?error=auth_failed`) if `APP_ORIGIN` or Google auth secrets are missing or empty; `APP_ORIGIN` never falls back to the request `Host`.

### 7.2 Quiesce every writer before backup

The destructive step and the backup must both see a frozen database.

1. Enable the enforceable Cloudflare **maintenance rule**, allowlisting only the
   operator's IP (a KV-read-only drain is not enforcement).
2. Record the current `inspection:paused` value, then set it:

   ```sh
   cf kv keys get inspection%3Apaused --namespace-id 054533420b6247189febfd19628bcd30 --text
   printf 'true' > /tmp/inspection-paused.flag
   cf kv keys put inspection%3Apaused --namespace-id 054533420b6247189febfd19628bcd30 --file /tmp/inspection-paused.flag
   ```

3. Wait until no inspection lease is live:

   ```sh
   cf d1 query 93ba45de-ded8-469c-9fd4-98ada48932a4 --sql \
     "SELECT COUNT(*) FROM links WHERE inspection_state = 'running';"
   ```

   Proceed only at `0`. The 5-minute lease TTL bounds the wait; a stuck lease
   means an invocation is still writing — investigate, do not force the count.

### 7.3 Backup and restore rehearsal

1. Capture the baseline row counts for `users`, `links`, `ledger_entries`,
   `quotes`, `payments`, and `audit_log`.
2. Record the D1 Time Travel bookmark (the 30-day point-in-time rollback
   anchor) and a logical snapshot of the small tables:

   ```sh
   cf d1 time-travel get-bookmark 93ba45de-ded8-469c-9fd4-98ada48932a4 | tee pre-cutover-bookmark.json
   cf d1 query 93ba45de-ded8-469c-9fd4-98ada48932a4 --sql \
     "SELECT * FROM users; SELECT * FROM ledger_entries; SELECT * FROM quotes; SELECT * FROM payments;" \
     > pre-cutover-rows.json
   ```

3. Re-read the row counts and confirm they are unchanged from step 1.
4. **Rehearse the restore locally** before touching production — losing this
   data is losing the only cheap rollback:

   ```sh
   rm -rf /tmp/gpot-restore-check
   pnpm run db:migrate --persist-to /tmp/gpot-restore-check
   node scripts/d1-local.mjs --persist-to /tmp/gpot-restore-check \
     --restore pre-cutover-rows.json --tables users,ledger_entries,quotes,payments
   # Re-check the row counts against step 1.
   node scripts/d1-local.mjs --persist-to /tmp/gpot-restore-check \
     --sql "SELECT COUNT(*) AS users FROM users; SELECT COUNT(*) AS links FROM links;"
   ```

   For a full point-in-time rollback, `cf d1 time-travel restore
   93ba45de-ded8-469c-9fd4-98ada48932a4 --bookmark <bookmark>` reverts the
   remote database (30-day window; `--dry-run` previews the operation).

### 7.4 Apply and deploy

```sh
pnpm run db:migrate:remote
pnpm run db:seed:remote   # once on a fresh database, before admin Google sign-in
pnpm run deploy
```

Then re-verify the post-migration schema and the §7.3 row counts.
`cf deploy --dry-run` is a build/syntax check only: it does not prove
the remote secrets, the Google consent status, or the redirect registration.

**Residual first-link risk.** A row created by `POST /api/users` (or seeded)
has `google_sub` NULL and is bound by the first Google sign-in with that email.
Linking is silent — only self-signup writes a `user.create` audit row — so
verify every customer's Google address out of band before/at onboarding. If the
wrong Google account claims a row, that row is bound to it permanently and any
other account for the same email fails closed; treat it as an incident and
reconcile the owner with the operator instead of editing audit history.

### 7.5 Production smoke gates (before lifting maintenance)

In a real browser, signed out:

1. `/login` renders one "Continue with Google" action and no inputs; Tab reaches
   it; no console errors.
2. Full flow as the **admin**, as a **pre-existing customer**, and as a **new
   synthetic self-signup customer** (who then signs in a second time to prove
   subject-first resolution — no duplicate row, no duplicate audit entry).
3. A **hard reload** of `/dashboard` and `/admin` with the session cookie must
   render server-side (no redirect back to `/login`), with the security headers
   from `applySecurityHeaders` present.
4. Cancel the Google consent screen → `/login?error=access_denied` with the
   cancellation copy; force a bad state → `/login?error=auth_failed`.
5. Verify `/api/auth/login/request-code` and `/api/auth/login/verify` now 404.

Then restore the recorded `inspection:paused` value and lift the maintenance rule.

### 7.6 After release: forward-fix, or reconciled rollback

- **Default is a forward-fix.** Ship a corrective deploy
  (new migration + `pnpm run deploy`) instead of replaying history.
- **A rollback is only valid if it is reconciled.** Restore the pre-release
  export / Time Travel bookmark _and_ redeploy the matching Worker, then diff
  `users`, `links`, `ledger_entries`, `quotes`, `payments`, and `audit_log`
  against the §7.3 counts and reconcile every difference by hand. Rolling back
  the code without the data (or the reverse) can leave rows or schema out of
  step with the deployed code path.

---

## 8. Online Payments (SumoPod Managed Payment)

Customers can pay an active `issued` quote directly from their album detail page (`/albums/:id` → **Pay**), which calls `POST /api/me/sources/:id/pay` to create (or reuse an unexpired) SumoPod hosted QRIS payment link and redirects them to SumoPod. When payment completes, SumoPod posts a signed webhook to `POST /api/webhooks/sumopod`, which atomically settles the quote (`quotes.status = 'paid'`), inserts the `payments` row, and opens `links.billing_ok = 1`. Manual admin **Record payment** (§5) remains available as a fallback.

### 8.1 Sandbox vs. Production configuration

| Variable                   | Local / Sandbox (`.dev.vars`)                         | Production (`cf workers secrets update … --text …`) |
| -------------------------- | ----------------------------------------------------- | --------------------------------------------------- |
| `SUMOPOD_PAY_API_BASE_URL` | `https://api-pay-sandbox.sumopod.com`                 | Omit (defaults to `https://api-pay.sumopod.com`)    |
| `SUMOPOD_PAY_API_KEY`      | Sandbox API key from SumoPod Managed Payment          | Live API key                                        |
| `SUMOPOD_WEBHOOK_SECRET`   | Sandbox `whsec_...` from Settings tab                 | Live `whsec_...`                                    |
| `SUMOPOD_WEBHOOK_TOKEN`    | Optional `whtok_...` from Settings tab                | Optional live `whtok_...`                           |
| `SUMOPOD_PAY_METHOD`       | Optional (`qris` or `QRIS_INSTANT`; omit for default) | Optional                                            |

At least one of `SUMOPOD_WEBHOOK_SECRET` or `SUMOPOD_WEBHOOK_TOKEN` must be set — `POST /api/webhooks/sumopod` fails closed (`503`) if neither is configured. When both are set, both are verified on every request.

### 8.2 Webhook setup

In **SumoPod → Managed Payment → Settings**:

1. Set the Webhook URL to `https://gpot.web.id/api/webhooks/sumopod` (or your tunnel URL during sandbox testing).
2. Copy the Signing Secret (`whsec_...`) into `SUMOPOD_WEBHOOK_SECRET` (and optionally the Webhook Token `whtok_...` into `SUMOPOD_WEBHOOK_TOKEN`).
3. Click **Send Test Event** (`payment.test`) — the endpoint verifies the signature/token and responds `200 { "ok": true, "outcome": "test" }`.

### 8.3 Unapplied online payments (`completed_unapplied`)

If a customer completes an older payment link after its quote became `stale` (ledger grew) or was already settled manually, the webhook preserves gpot's strict billing invariants: it does **not** open `billing_ok`, marks the `payment_sessions` row `completed_unapplied`, writes a `payment.webhook_unapplied` audit row, and surfaces an amber warning in the admin Billing panel for operator reconciliation.

---

## 9. Included Separate Backup & Broken-Link Recovery

Every backup is priced under a single unified rate card that covers both Google Photos delivery and an internal separate backup copy maintained by the operator.

### 9.1 Archiving workflow

1. After backing up a shoot to Google Photos and storing its separate backup copy in independent storage, click **Mark archived** on the source row in the Admin **Links** tab (`POST /api/links/:id/archive`).
2. Sources marked archived display an `archived` badge in the Links table and record a `link.archive_mark` audit entry. Clicking **Unmark archived** clears the flag (`link.archive_unmark`).

### 9.2 Customer broken-link report & re-backup recovery

1. If a delivered Google Photos album link stops working, the customer clicks **Report broken link** on `/albums/:id` (`POST /api/me/sources/:id/report-broken`) with an optional note.
2. Active reports appear globally in an amber **Broken Google Photos link reports** banner at the top of the Admin **Links** tab (`GET /api/links/broken-reports`) and as a `broken link reported` badge on the album row.
3. Re-upload the album to Google Photos from the separate backup archive, then click **Replace link** on the banner or row and paste the new `https://` Google Photos URL (`PATCH /api/links/:shareId`).
4. Replacing the share URL preserves the old → new URL history in `audit_log` (`link.edit`), atomically clears the broken-link report (`link.broken_report_resolve`), and immediately updates the **Open in Google Photos** button on the customer's album page.
5. If the existing link is actually healthy, click **Dismiss** (`POST /api/links/:id/resolve-broken-report`) to clear the report without modifying the URL.
