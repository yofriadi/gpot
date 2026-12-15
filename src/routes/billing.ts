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
import { db } from "../db";
import { rateCards } from "../db/schema";
import { requireAdmin } from "../middleware/auth";
import { HttpError, readJsonBody, ValidationError } from "../middleware/error";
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
  const body = await readJsonBody(c);
  try {
    const row = await createRateCardVersion(
      c.env.DB,
      {
        per_gb_idr: body?.per_gb_idr,
        min_order_idr: body?.min_order_idr,
      },
      actor(c),
    );
    return c.json(row, 201);
  } catch (err) {
    rethrowBillingError(err);
  }
});

// -------------------------------------------------------------- quote panel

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
  const body = await readJsonBody(c);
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
  const body = await readJsonBody(c);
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
  const body = await readJsonBody(c);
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
  const body = await readJsonBody(c);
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
