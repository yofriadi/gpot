/**
 * Admin billing API: versioned rate card, quote lifecycle, manual payment
 * recording, needs_review resolutions, and the per-source billing panel.
 * All routes are admin-only — customers get 403 (requireAdmin), satisfying
 * "customers MUST NOT have any billing mutation capability".
 */

import { Hono } from "hono";
import {
  autoIssueQuote,
  BillingError,
  createQuote,
  createRateCardVersion,
  issueQuote,
  recordPayment,
  resolveLedgerEntry,
  sourceBillingPanel,
  voidQuote,
} from "../billing/quotes";
import { ledgerSummary } from "../billing/quotes";
import {
  cancelSeparateBackupDownloadRequest,
  completeSeparateBackupOrder,
  createSeparateBackupRateCardVersion,
  expireSeparateBackupDownloadRequest,
  fulfillSeparateBackupDownloadRequest,
  getAdminSeparateBackupPanel,
  grantSeparateBackupDownloadCredit,
  listPendingSeparateBackupDownloads,
  listSeparateBackupRateCards,
  recordSeparateBackupManualPayment,
} from "../billing/separate-backup";
import { db } from "../db";
import { rateCards } from "../db/schema";
import { requireAdmin } from "../middleware/auth";
import { HttpError, ValidationError } from "../middleware/error";
import type { Env, SessionUser } from "../types";
import { desc } from "drizzle-orm";

const billingRoutes = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

billingRoutes.use("*", requireAdmin);

function actor(c: Parameters<typeof requireAdmin>[0]) {
  const user = c.get("user")!;
  return { id: user.id, email: user.email };
}

function parseIdParam(value: string | undefined, label: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new ValidationError(`${label} must be a positive integer`);
  return id;
}

function rethrowBillingError(err: unknown): never {
  if (err instanceof BillingError) throw new HttpError(err.status, err.message);
  throw err;
}

// ---------------------------------------------------------------- rate card

/** All rate-card versions, newest first (previous versions read-only). */
billingRoutes.get("/rate-cards", async (c) => {
  const rows = await db(c.env).select().from(rateCards).orderBy(desc(rateCards.version));
  return c.json({ rateCards: rows });
});

/** Editing creates a NEW version (audit-logged); older versions are retained. */
billingRoutes.post("/rate-cards", async (c) => {
  const body = await c.req.json().catch(() => null);
  try {
    const row = await createRateCardVersion(
      c.env.DB,
      {
        photo_bucket_1_idr: body?.photo_bucket_1_idr,
        photo_bucket_2_idr: body?.photo_bucket_2_idr,
        photo_bucket_3_idr: body?.photo_bucket_3_idr,
        photo_bucket_4_idr: body?.photo_bucket_4_idr,
        video_per_minute_idr: body?.video_per_minute_idr,
        fixed_job_fee_idr: body?.fixed_job_fee_idr,
        video_ceiling_per_gb_idr: body?.video_ceiling_per_gb_idr,
        bytes_free_gb: body?.bytes_free_gb,
        bytes_bracket_1_gb: body?.bytes_bracket_1_gb,
        bytes_bracket_2_gb: body?.bytes_bracket_2_gb,
        bytes_bracket_3_gb: body?.bytes_bracket_3_gb,
        bytes_rate_1_idr: body?.bytes_rate_1_idr,
        bytes_rate_2_idr: body?.bytes_rate_2_idr,
        bytes_rate_3_idr: body?.bytes_rate_3_idr,
        bytes_rate_4_idr: body?.bytes_rate_4_idr,
      },
      actor(c),
    );
    return c.json(row, 201);
  } catch (err) {
    rethrowBillingError(err);
  }
});

// ------------------------------------------------ separate backup rate card

/** All separate backup rate-card versions, newest first (empty = half-price default). */
billingRoutes.get("/separate-backup-rate-cards", async (c) => {
  const rows = await listSeparateBackupRateCards(c.env.DB);
  return c.json({ rateCards: rows });
});

/** Creates a new version of the separate backup rate card (overrides 50% default). */
billingRoutes.post("/separate-backup-rate-cards", async (c) => {
  const body = await c.req.json().catch(() => null);
  try {
    const row = await createSeparateBackupRateCardVersion(
      c.env.DB,
      {
        photo_bucket_1_idr: body?.photo_bucket_1_idr,
        photo_bucket_2_idr: body?.photo_bucket_2_idr,
        photo_bucket_3_idr: body?.photo_bucket_3_idr,
        photo_bucket_4_idr: body?.photo_bucket_4_idr,
        video_per_minute_idr: body?.video_per_minute_idr,
        video_ceiling_per_gb_idr: body?.video_ceiling_per_gb_idr,
      },
      actor(c),
    );
    return c.json(row, 201);
  } catch (err) {
    rethrowBillingError(err);
  }
});

/** Manual payment recording for a source's separate backup add-on. */
billingRoutes.post("/sources/:id/separate-backup/payments", async (c) => {
  const id = parseIdParam(c.req.param("id"), "source id");
  const body = await c.req.json().catch(() => null);
  try {
    return c.json(
      await recordSeparateBackupManualPayment(
        c.env.DB,
        id,
        body?.amount_idr,
        body?.note,
        actor(c),
        Date.now(),
      ),
      201,
    );
  } catch (err) {
    rethrowBillingError(err);
  }
});

/** Marks a paid separate backup order as completed (archived to separate storage). */
billingRoutes.post("/separate-backup/:id/complete", async (c) => {
  const id = parseIdParam(c.req.param("id"), "separate backup order id");
  try {
    return c.json(await completeSeparateBackupOrder(c.env.DB, id, actor(c), Date.now()));
  } catch (err) {
    rethrowBillingError(err);
  }
});

/** Lists all pending (`requested`) separate backup download requests globally (FIFO). */
billingRoutes.get("/separate-backup/downloads", async (c) => {
  const requests = await listPendingSeparateBackupDownloads(c.env.DB);
  return c.json({ requests });
});

/** Fulfills a pending download request (or updates an active ready link) with a temporary HTTPS URL. */
billingRoutes.post("/separate-backup/downloads/:id/fulfill", async (c) => {
  const id = parseIdParam(c.req.param("id"), "download request id");
  const body = await c.req.json().catch(() => null);
  try {
    return c.json(
      await fulfillSeparateBackupDownloadRequest(
        c.env.DB,
        id,
        {
          downloadUrl: body?.download_url,
          expiresInDays: body?.expires_in_days,
          operatorNote: body?.note,
        },
        actor(c),
        Date.now(),
      ),
    );
  } catch (err) {
    rethrowBillingError(err);
  }
});

/** Revokes/expires an active `ready` separate backup download link early. */
billingRoutes.post("/separate-backup/downloads/:id/expire", async (c) => {
  const id = parseIdParam(c.req.param("id"), "download request id");
  const body = await c.req.json().catch(() => null);
  try {
    return c.json(
      await expireSeparateBackupDownloadRequest(c.env.DB, id, body?.note, actor(c), Date.now()),
    );
  } catch (err) {
    rethrowBillingError(err);
  }
});

/** Cancels a pending `requested` download request (restoring rolling slot or bonus credit). */
billingRoutes.post("/separate-backup/downloads/:id/cancel", async (c) => {
  const id = parseIdParam(c.req.param("id"), "download request id");
  const body = await c.req.json().catch(() => null);
  try {
    return c.json(
      await cancelSeparateBackupDownloadRequest(c.env.DB, id, body?.note, actor(c), Date.now()),
    );
  } catch (err) {
    rethrowBillingError(err);
  }
});

/** Grants extra download credit(s) on a separate backup order to bypass cooldown. */
billingRoutes.post("/separate-backup/:id/download-credits", async (c) => {
  const id = parseIdParam(c.req.param("id"), "separate backup order id");
  const body = await c.req.json().catch(() => null);
  try {
    return c.json(
      await grantSeparateBackupDownloadCredit(
        c.env.DB,
        id,
        body?.count,
        body?.note,
        actor(c),
        Date.now(),
      ),
    );
  } catch (err) {
    rethrowBillingError(err);
  }
});

// -------------------------------------------------------------- quote panel

/** Per-source separate backup operational panel: archive status, download quota & link requests. */
billingRoutes.get("/sources/:id/separate-backup", async (c) => {
  const id = parseIdParam(c.req.param("id"), "source id");
  try {
    return c.json(await getAdminSeparateBackupPanel(c.env.DB, id));
  } catch (err) {
    rethrowBillingError(err);
  }
});

/** Per-source billing panel: ledger counts, quotes, payments, rate card. */
billingRoutes.get("/sources/:id/panel", async (c) => {
  const id = parseIdParam(c.req.param("id"), "source id");
  try {
    return c.json(await sourceBillingPanel(c.env.DB, id));
  } catch (err) {
    rethrowBillingError(err);
  }
});

/** needs_review list for the resolution flow. */
billingRoutes.get("/sources/:id/review", async (c) => {
  const id = parseIdParam(c.req.param("id"), "source id");
  const rows = await c.env.DB.prepare(
    `SELECT id, drive_file_id, file_name, mime, bytes, metered_at
     FROM ledger_entries WHERE source_link_id = ? AND needs_review = 1 ORDER BY id`,
  )
    .bind(id)
    .all();
  const summary = await ledgerSummary(c.env.DB, id);
  return c.json({ entries: rows.results, summary });
});

// ------------------------------------------------------------------- quotes

/**
 * RECOVERY-ONLY (add-automatic-quotation): pass completion now issues
 * automatically; this manual create is the admin escape hatch for
 * precondition overrides the automatic path can never grant.
 * Create the source's draft quote (preconditions + re-quote guard).
 */
billingRoutes.post("/sources/:id/quotes", async (c) => {
  const id = parseIdParam(c.req.param("id"), "source id");
  const body = await c.req.json().catch(() => null);
  try {
    const { quote, warnings } = await createQuote(c.env.DB, id, actor(c), body?.overrides);
    return c.json({ quote, warnings }, 201);
  } catch (err) {
    rethrowBillingError(err);
  }
});

/** RECOVERY-ONLY: draft → issued (automatic issuing made this manual). */
billingRoutes.post("/quotes/:id/issue", async (c) => {
  const id = parseIdParam(c.req.param("id"), "quote id");
  const body = await c.req.json().catch(() => null);
  try {
    return c.json(await issueQuote(c.env.DB, id, actor(c), Date.now(), body?.overrides));
  } catch (err) {
    rethrowBillingError(err);
  }
});

/** RECOVERY-ONLY: draft|issued|stale → void. */
billingRoutes.post("/quotes/:id/void", async (c) => {
  const id = parseIdParam(c.req.param("id"), "quote id");
  try {
    return c.json(await voidQuote(c.env.DB, id, actor(c)));
  } catch (err) {
    rethrowBillingError(err);
  }
});

// ----------------------------------------------------------------- payments

/** Manual payment recording: exact amount against the active (issued) quote. */
billingRoutes.post("/quotes/:id/payments", async (c) => {
  const id = parseIdParam(c.req.param("id"), "quote id");
  const body = await c.req.json().catch(() => null);
  try {
    return c.json(
      await recordPayment(c.env.DB, id, body?.amount_idr, body?.note, actor(c), Date.now()),
      201,
    );
  } catch (err) {
    rethrowBillingError(err);
  }
});

// --------------------------------------------------------------- ledger review

/** Enumerated needs_review resolutions: exclude | backfill (media-only). */
billingRoutes.post("/ledger/:id/resolve", async (c) => {
  const id = parseIdParam(c.req.param("id"), "ledger entry id");
  const body = await c.req.json().catch(() => null);
  const act = actor(c);
  const nowMs = Date.now();
  try {
    const resolved = await resolveLedgerEntry(
      c.env.DB,
      id,
      body?.resolution,
      { width: body?.width, height: body?.height, duration_ms: body?.duration_ms },
      act,
      nowMs,
    );
    // All-or-nothing: once the last needs_review entry is cleared (and no
    // pending_metadata rows remain), issue the complete quote immediately.
    let autoIssue = null;
    try {
      autoIssue = await autoIssueQuote(c.env.DB, resolved.sourceLinkId, {
        nowMs,
        actor: act,
        trigger: "review_complete",
      });
    } catch (err) {
      console.error(`[billing] post-review auto-issue for source ${resolved.sourceLinkId}:`, err);
    }
    return c.json({ ...resolved, autoIssue });
  } catch (err) {
    rethrowBillingError(err);
  }
});


export default billingRoutes;
