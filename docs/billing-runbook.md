# Billing & Metering — Operations Runbook

Operational guide for the Drive-inspection billing system (OpenSpec change `add-billing-and-metering`). Covers OAuth setup, secret rotation, the global pause flag, inspection troubleshooting, and manual payment correction.

---

## 1. Admin OAuth (Google Drive, `drive.readonly`)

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
wrangler secret put GOOGLE_CLIENT_ID
wrangler secret put GOOGLE_CLIENT_SECRET
wrangler secret put GOOGLE_REFRESH_TOKEN
```

These three are read by `src/billing/oauth.ts`. The Worker mints short-lived access tokens in memory (cached per isolate, refreshed ~1 min before expiry). **Never** commit them or store them in D1.

---

## 2. Rotating secrets

If the refresh token is rejected (Drive inspection stops and the global pause flag is set — see §3), rotate it:

1. Re-capture a refresh token (§1.2) — revoke the old one in the admin's Google account permissions page first if compromised.
2. Update the secret(s):
   ```sh
   wrangler secret put GOOGLE_REFRESH_TOKEN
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

The pause flag lives in the `SESSIONS` KV namespace (key `inspection:paused`). It is also clearable via `wrangler kv:key delete --binding=SESSIONS inspection:paused`.

---

## 4. Inspection troubleshooting

### 4.1 Permission failure ("folder not shared")

**Symptom:** Source state `failed`, `failed_reason` names the admin email: "The Drive folder is not shared with the service account. Ask the customer to share it (viewer) with `<admin email>`."

**Fix:** Have the customer share the Drive folder (Viewer) with the named admin account, then click **Retry** on the source. Nothing was metered.

### 4.2 Pending metadata (videos with lagging dimensions)

**Symptom:** Some video entries show `pending_metadata` and quote creation is blocked ("N entries are pending metadata").

**Cause:** Drive populates video metadata (dimensions/duration) lazily.

**Fix:** Re-run **Inspect** (or **Continue**). Each pass re-polls a bounded number of pending entries; once Drive fills the metadata the entry becomes billable in place. If it never fills, the admin may override the precondition when creating the quote (audit-logged) or exclude the entry via **Review**.

### 4.3 Quota / 5xx (transient) failure

**Symptom:** Source state `failed` with a "retryable" reason; checkpoint retained.

**Fix:** Click **Retry**. The run re-claims the same pass and continues from the checkpoint (the completed-pass cursor never advanced). The 5-minute cron also resumes claimable runs automatically.

### 4.4 Stuck lease

**Symptom:** A run appears `running` but makes no progress; **Continue** reports "busy".

**Cause:** The holding invocation crashed. The lease has a 5-minute TTL.

**Fix:** Wait for the lease to expire (≤5 min), then click **Continue** (or let cron reclaim it). No manual DB surgery is needed — expired leases are reclaimable via a single conditional UPDATE.

### 4.5 Non-Drive URL

**Symptom:** Inspection actions are hidden; calling the endpoint returns a clear "Inspection unavailable" error.

**Fix:** Only `https://drive.google.com/drive/folders/<id>`, `/drive/u/N/folders/<id>` (with optional `?resourcekey=`), and `https://drive.google.com/open?id=<id>` (resolving to a folder) are supported. Edit the source URL (only allowed before any quote) to a supported form.

---

## 5. Manual payment correction (QRIS, v1)

Payments are recorded **manually** by the admin against an issued quote.

> **Pricing note (byte-based pricing v4):** since migration `0009_v4_rate_card.sql`, quotes price at the **v4 rate card** (v3's rates halved: photos 12/25/50, video Rp 20/min, ceiling Rp 1.500/GB, brackets Rp 6.000/3.000/2.000/750 per GB) — amount = items + bytes (fixed fee removed; the panel and payment dialog show this breakdown; the total is what must be paid). The v3 card (photos 25/50/100, Rp 40/min, brackets 12.000/6.000/4.000/1.500, migration 0008), the v2 card (fee 50.000, 15 GB free band, migration 0005), and the v1 zero-fill remain as pinned history. The quote panel shows the **Google One tier reference** (cheapest covering plan's monthly price vs the one-time price, plus break-even months) — display-only, never part of the charged amount. If Google reprices, update `GOOGLE_ONE_TIERS` in `src/billing/google-cost.ts`. Full knob table, derivations, the boundary-invariant rule, worked examples, and the break-even table: **[docs/pricing-reference.md](./pricing-reference.md)**.

**Normal flow:**

1. Inspect the source to completion (so the ledger is current).
2. Open the source's **Billing** panel → **Create quote** → **Issue**.
3. When the customer pays, click **Record payment**, enter the **exact quote amount** (whole IDR) and an optional note. The amount is validated to equal the quote; the quote flips to `paid` and the source becomes `billing_ok`.

**Corrections:**

- **Wrong amount recorded:** The system only accepts the exact quote amount, so an off-amount payment is rejected. If a payment was recorded against the wrong quote entirely, void the quote (if not yet paid) or, if already paid, the operational fix is to void is not available — instead issue a corrective quote after the next inspection (which marks the gate unsettled on growth) and record the difference against the new quote.
- **Source grew after payment:** A completed inspection that meters a new billable entry (or refreshes one) after the payment clears `billing_ok` and sets `billing_unsettled`. Issue a fresh quote for the delta and record the new payment to re-open the gate.
- **Stale quote:** A quote goes `stale` if the ledger grew after it was issued. Stale quotes are unpayable — issue a fresh quote instead.

**If Google reprices Google One:** the tier constants (capacities and monthly prices, currently the July 2026 Indonesian lineup — Free 15 GB Rp 0, 30 GB Rp 14.500, 100 GB Rp 32.000, 400 GB Rp 75.000, 2 TB Rp 158.000, 5 TB Rp 309.000) live in **`src/billing/google-cost.ts` → `GOOGLE_ONE_TIERS`**. Update them there (a constants-only code change), adjust `docs/pricing-reference.md`'s provenance/as-of date, and re-run the tests.

All billing events (quote create/issue/void/stale, payments, gate set/clear) are audit-logged.
---

## 6. Data & invariants quick reference

- **One ledger entry per file per source** — insert-only except the named update exceptions; pricing columns (`width`, `height`, `duration_ms`) are the source of truth.
- **At most one active quote** (`draft`/`issued`) per source — enforced by a partial unique index.
- **`billing_ok`** is set only by an accepted payment; cleared by a coverage violation or a cancel-then-reopen. **`billing_unsettled`** is set on any post-payment clear and cleared only by a payment.
- **Cron:** every 5 minutes, at most ONE source advances (oldest claimable first) — `[triggers] crons = ["*/5 * * * *"]`.
- **Per-invocation budget:** ≤5 Drive pages, total subrequests ≤50.
