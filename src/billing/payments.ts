/**
 * Online payment checkout & webhook settlement (SumoPod Managed Payment).
 *
 * Bridges SumoPod's hosted payment links into gpot's strict billing invariants:
 *   - Customers can only initiate checkout for their own non-cancelled source's
 *     current issued quote (exact amount, ledger-revision covered).
 *   - Unexpired pending checkout sessions are reused on repeat Pay clicks to
 *     avoid duplicate payment links.
 *   - `payment.completed` webhooks settle the quote atomically in ONE D1 batch
 *     using the exact same `quoteCoversLedgerSql` and `WHERE changes() > 0`
 *     guard chain as manual `recordPayment`.
 *   - If a customer completes an older link after the quote became stale, void,
 *     or already settled by another payment, the session is marked
 *     `completed_unapplied` and audit-logged for operator reconciliation without
 *     violating billing invariants.
 */

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { BatchItem } from "drizzle-orm/batch";
import { parseValidatedOAuthOrigin } from "../routes/auth";
import type { Env, SessionUser } from "../types";
import { BillingError, quoteCoversLedgerSql, quotePayableAmountSql } from "./quotes";
import { effectivePaymentAmountIdr } from "./pricing";
import {
  createSumoPodPayment,
  DEFAULT_SUMOPOD_PAY_METHOD,
  sumopodCheckoutConfigured,
  SumoPodError,
  type SumoPodWebhookEvent,
} from "./sumopod";
import { stamp } from "./time";

/** Minimum remaining validity before we mint a fresh link instead of reusing. */
const REUSE_MIN_TTL_MS = 5 * 60_000;

interface RawSession {
  id: number;
  quote_id: number;
  source_link_id: number;
  customer_id: number;
  provider: string;
  provider_payment_id: string;
  order_id: string;
  amount_idr: number;
  fee_idr: number | null;
  net_amount_idr: number | null;
  payment_method: string | null;
  payment_link_url: string;
  status: string;
  expires_at: string;
  paid_at: string | null;
  settled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface InitiatedPayment {
  paymentUrl: string;
  paymentId: string;
  orderId: string;
  amountIdr: number;
  expiresAt: string;
  reused: boolean;
}

export type WebhookHandlingResult =
  | { ok: true; outcome: "test" }
  | { ok: true; outcome: "unknown_session" }
  | { ok: true; outcome: "already_processed"; quoteId: number }
  | { ok: true; outcome: "paid"; quoteId: number; sourceLinkId: number }
  | { ok: true; outcome: "unapplied"; quoteId: number; sourceLinkId: number }
  | { ok: true; outcome: "payment.failed" | "payment.expired"; quoteId: number };

function esc(value: string): string {
  return value.replace(/'/g, "''");
}

function sqlLit(value: string | null): string {
  return value === null ? "NULL" : `'${esc(value)}'`;
}

function sqlInt(value: number | null): string {
  return value === null ? "NULL" : String(value);
}

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function auditRaw(
  d: ReturnType<typeof drizzle>,
  actorId: number,
  action: string,
  entityType: string,
  entityId: string | number | null,
  detail: Record<string, unknown>,
  onlyWhenChanged = false,
): BatchItem<"sqlite"> {
  const detailJson = esc(JSON.stringify(detail));
  const entity =
    entityId === null ? "CAST(last_insert_rowid() AS TEXT)" : `'${esc(String(entityId))}'`;
  const body = onlyWhenChanged
    ? `SELECT ${actorId}, '${action}', '${entityType}', ${entity}, '${detailJson}' WHERE changes() > 0`
    : `VALUES (${actorId}, '${action}', '${entityType}', ${entity}, '${detailJson}')`;
  return d.run(
    sql.raw(
      `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail) ${body}`,
    ),
  ) as unknown as BatchItem<"sqlite">;
}

/**
 * Initiates (or reuses) a SumoPod hosted payment session for the customer's
 * album's current issued quote.
 */
export async function initiateQuotePayment(
  d1: D1Database,
  env: Pick<
    Env,
    "APP_ORIGIN" | "SUMOPOD_PAY_API_KEY" | "SUMOPOD_PAY_API_BASE_URL" | "SUMOPOD_PAY_METHOD"
  >,
  sourceId: number,
  customer: Pick<SessionUser, "id" | "email">,
  requestOrigin: string,
  nowMs: number = Date.now(),
  fetchFn: typeof fetch = fetch,
): Promise<InitiatedPayment> {
  if (!sumopodCheckoutConfigured(env)) {
    throw new BillingError(503, "Online payment is not configured");
  }

  const source = await d1
    .prepare(
      `SELECT id, title, status, customer_id, billing_ok, ledger_revision
       FROM links WHERE id = ? AND type = 'source'`,
    )
    .bind(sourceId)
    .first<{
      id: number;
      title: string;
      status: string | null;
      customer_id: number;
      billing_ok: number;
      ledger_revision: number;
    }>();

  // Do not leak existence of foreign-owned sources.
  if (!source || source.customer_id !== customer.id) {
    throw new BillingError(404, "Album not found");
  }
  if (source.status === "cancelled") {
    throw new BillingError(409, "This album has been cancelled");
  }

  // Must have an active issued quote that still covers the current ledger.
  const quote = await d1
    .prepare(
      `SELECT q.id, q.amount_idr, q.status, q.issued_at, rc.min_order_idr,
         (${quoteCoversLedgerSql("q", "l", "COALESCE(q.issued_at, q.created_at)")}) AS covers_ledger
       FROM quotes q
       JOIN links l ON l.id = q.source_link_id
       JOIN rate_cards rc ON rc.version = q.rate_card_version
       WHERE q.source_link_id = ? AND q.status = 'issued'
       ORDER BY q.id DESC LIMIT 1`,
    )
    .bind(sourceId)
    .first<{
      id: number;
      amount_idr: number;
      status: string;
      issued_at: string | null;
      min_order_idr: number;
      covers_ledger: number;
    }>();

  if (!quote) {
    throw new BillingError(
      409,
      "No payable quote is available right now — an updated quote may be pending",
    );
  }
  if (quote.covers_ledger !== 1) {
    throw new BillingError(
      409,
      "This quote is outdated — an updated quote is being prepared",
    );
  }
  if (quote.amount_idr <= 0) {
    throw new BillingError(409, "Zero-amount quotes cannot be paid online");
  }

  const payableAmountIdr = effectivePaymentAmountIdr(quote.amount_idr, quote.min_order_idr);

  // Reuse an active unexpired pending checkout link for this exact quote/payable amount.
  const existing = await d1
    .prepare(
      `SELECT * FROM payment_sessions
       WHERE quote_id = ? AND provider = 'sumopod' AND status = 'pending' AND amount_idr = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(quote.id, payableAmountIdr)
    .first<RawSession>();

  if (existing) {
    const expiresMs = Date.parse(existing.expires_at);
    if (!Number.isNaN(expiresMs) && expiresMs > nowMs + REUSE_MIN_TTL_MS) {
      return {
        paymentUrl: existing.payment_link_url,
        paymentId: existing.provider_payment_id,
        orderId: existing.order_id,
        amountIdr: existing.amount_idr,
        expiresAt: existing.expires_at,
        reused: true,
      };
    }
  }

  const returnOrigin = parseValidatedOAuthOrigin(env.APP_ORIGIN) ?? requestOrigin;
  // SumoPod's `redirecturl` validator rejects non-HTTPS / localhost return URLs.
  // Only pass per-payment overrides when the origin is a public HTTPS origin;
  // otherwise omit them so SumoPod uses the project's configured defaults.
  let isPublicHttpsOrigin: boolean;
  try {
    const parsedReturn = new URL(returnOrigin);
    isPublicHttpsOrigin =
      parsedReturn.protocol === "https:" &&
      parsedReturn.hostname !== "localhost" &&
      parsedReturn.hostname !== "127.0.0.1";
  } catch {
    isPublicHttpsOrigin = false;
  }
  const orderId = `GPOT-Q${quote.id}-${randomHex(6)}`;

  let created;
  try {
    created = await createSumoPodPayment(
      env,
      {
        orderId,
        amountIdr: payableAmountIdr,
        expiresInHours: 24,
        successReturnUrl: isPublicHttpsOrigin
          ? `${returnOrigin}/albums/${source.id}?payment=success`
          : undefined,
        cancelReturnUrl: isPublicHttpsOrigin
          ? `${returnOrigin}/albums/${source.id}?payment=cancelled`
          : undefined,
        paymentMethodTypeCode: env.SUMOPOD_PAY_METHOD?.trim() || DEFAULT_SUMOPOD_PAY_METHOD,
      },
      fetchFn,
    );
  } catch (err) {
    if (err instanceof SumoPodError) {
      throw new BillingError(err.status, err.message);
    }
    throw err;
  }

  if (created.amountIdr !== payableAmountIdr) {
    throw new BillingError(502, "Payment gateway returned a mismatched amount");
  }

  const d = drizzle(d1);
  const nowIso = stamp(nowMs);
  await d.batch([
    d.run(
      sql.raw(
        `INSERT INTO payment_sessions (
           quote_id, source_link_id, customer_id, provider, provider_payment_id,
           order_id, amount_idr, fee_idr, net_amount_idr, payment_link_url,
           status, expires_at, created_at, updated_at
         ) VALUES (
           ${quote.id}, ${source.id}, ${customer.id}, 'sumopod', ${sqlLit(created.paymentId)},
           ${sqlLit(created.orderId)}, ${created.amountIdr}, ${sqlInt(created.feeIdr)},
           ${sqlInt(created.netAmountIdr)}, ${sqlLit(created.paymentLinkUrl)},
           'pending', ${sqlLit(created.expiresAt)}, '${nowIso}', '${nowIso}'
         )`,
      ),
    ),
    auditRaw(d, customer.id, "payment.checkout_create", "payment", null, {
      source: "sumopod",
      quoteId: quote.id,
      sourceId: source.id,
      providerPaymentId: created.paymentId,
      orderId: created.orderId,
      amountIdr: created.amountIdr,
      quoteAmountIdr: quote.amount_idr,
      minOrderApplied: payableAmountIdr !== quote.amount_idr,
      expiresAt: created.expiresAt,
    }),
  ] as unknown as Parameters<typeof d.batch>[0]);

  return {
    paymentUrl: created.paymentLinkUrl,
    paymentId: created.paymentId,
    orderId: created.orderId,
    amountIdr: created.amountIdr,
    expiresAt: created.expiresAt,
    reused: false,
  };
}

/**
 * Processes a verified SumoPod webhook event idempotently.
 */
export async function handleSumoPodWebhookEvent(
  d1: D1Database,
  event: SumoPodWebhookEvent,
  nowMs: number = Date.now(),
): Promise<WebhookHandlingResult> {
  if (event.eventType === "payment.test") {
    return { ok: true, outcome: "test" };
  }

  const session =
    (await d1
      .prepare(
        `SELECT * FROM payment_sessions
         WHERE provider = 'sumopod' AND provider_payment_id = ? LIMIT 1`,
      )
      .bind(event.data.paymentId)
      .first<RawSession>()) ??
    (await d1
      .prepare(
        `SELECT * FROM payment_sessions
         WHERE provider = 'sumopod' AND order_id = ? LIMIT 1`,
      )
      .bind(event.data.orderId)
      .first<RawSession>());

  if (!session) {
    console.warn("[sumopod-webhook] ignoring unknown payment session", {
      eventType: event.eventType,
      paymentId: event.data.paymentId,
      orderId: event.data.orderId,
    });
    return { ok: true, outcome: "unknown_session" };
  }

  const d = drizzle(d1);
  const nowIso = stamp(nowMs);

  if (event.eventType === "payment.failed" || event.eventType === "payment.expired") {
    const nextStatus = event.eventType === "payment.failed" ? "failed" : "expired";
    const auditAction =
      event.eventType === "payment.failed" ? "payment.session_failed" : "payment.session_expired";
    await d.batch([
      d.run(
        sql.raw(
          `UPDATE payment_sessions SET status='${nextStatus}', updated_at='${nowIso}'
           WHERE id=${session.id} AND status='pending'`,
        ),
      ),
      auditRaw(
        d,
        session.customer_id,
        auditAction,
        "payment",
        session.id,
        {
          source: "sumopod",
          quoteId: session.quote_id,
          sourceId: session.source_link_id,
          providerPaymentId: session.provider_payment_id,
          orderId: session.order_id,
        },
        true,
      ),
    ] as unknown as Parameters<typeof d.batch>[0]);
    return { ok: true, outcome: event.eventType, quoteId: session.quote_id };
  }

  // payment.completed
  if (event.data.amountIdr !== session.amount_idr) {
    throw new BillingError(
      400,
      `Webhook amount (${event.data.amountIdr}) does not match session amount (${session.amount_idr})`,
    );
  }

  if (session.status === "completed") {
    return { ok: true, outcome: "already_processed", quoteId: session.quote_id };
  }

  const paidAt = event.data.paidAt ?? nowIso;
  const settledAt = event.data.settledAt ?? event.data.completedAt ?? null;
  const method = event.data.paymentMethod ?? session.payment_method;
  const feeIdr = event.data.feeIdr ?? session.fee_idr;
  const netAmountIdr = event.data.netAmountIdr ?? session.net_amount_idr;
  const note = method
    ? `SumoPod (${method}) ${session.provider_payment_id}`
    : `SumoPod ${session.provider_payment_id}`;

  // Atomic settlement batch (identical invariant chain to manual recordPayment):
  //   [0] quotes: issued → paid (only if exact effective payable amount AND covers current ledger)
  //   [1] payments: insert row (chains to [0] via changes() > 0)
  //   [2] links: open billing_ok gate (chains to [1])
  //   [3] audit_log: payment.record with last_insert_rowid() from [1] (chains to [2])
  //   [4] audit_log: gate.set (chains to [3])
  //   [5] payment_sessions: mark completed with settlement details (chains to [4])
  const results = [
    ...(await d.batch([
      d.run(
        sql.raw(
          `UPDATE quotes SET status='paid', paid_at='${nowIso}'
         WHERE id=${session.quote_id} AND status='issued'
           AND ${quotePayableAmountSql("quotes")}=${session.amount_idr}
           AND EXISTS (SELECT 1 FROM links l WHERE l.id=quotes.source_link_id
             AND ${quoteCoversLedgerSql("quotes", "l", "COALESCE(quotes.issued_at, quotes.created_at)")})`,
        ),
      ),
      d.run(
        sql.raw(
          `INSERT INTO payments (quote_id, amount_idr, note, recorded_by, recorded_at)
         SELECT ${session.quote_id}, ${session.amount_idr}, ${sqlLit(note)}, ${session.customer_id}, '${nowIso}'
         WHERE changes() > 0`,
        ),
      ),
      d.run(
        sql.raw(
          `UPDATE links SET billing_ok=1, billing_unsettled=0, cancelled_at=NULL, updated_at=datetime('now')
         WHERE id=${session.source_link_id} AND changes() > 0`,
        ),
      ),
      auditRaw(
        d,
        session.customer_id,
        "payment.record",
        "payment",
        null,
        {
          source: "sumopod",
          quoteId: session.quote_id,
          sourceId: session.source_link_id,
          amountIdr: session.amount_idr,
          note,
          providerPaymentId: session.provider_payment_id,
          orderId: session.order_id,
          feeIdr,
          netAmountIdr,
          paymentMethod: method,
          paidAt,
          settledAt,
        },
        true,
      ),
      auditRaw(
        d,
        session.customer_id,
        "gate.set",
        "link",
        session.source_link_id,
        {
          quoteId: session.quote_id,
          amountIdr: session.amount_idr,
          source: "sumopod",
          providerPaymentId: session.provider_payment_id,
        },
        true,
      ),
      d.run(
        sql.raw(
          `UPDATE payment_sessions
         SET status='completed', fee_idr=${sqlInt(feeIdr)}, net_amount_idr=${sqlInt(netAmountIdr)},
             payment_method=${sqlLit(method)}, paid_at=${sqlLit(paidAt)}, settled_at=${sqlLit(settledAt)},
             updated_at='${nowIso}'
         WHERE id=${session.id} AND changes() > 0`,
        ),
      ),
    ] as unknown as Parameters<typeof d.batch>[0])),
  ] as unknown[];

  if (((results[0] as { meta?: { changes?: number } })?.meta?.changes ?? 0) === 1) {
    return {
      ok: true,
      outcome: "paid",
      quoteId: session.quote_id,
      sourceLinkId: session.source_link_id,
    };
  }

  // Concurrent webhook race check: re-read session status.
  const latest = await d1
    .prepare("SELECT status FROM payment_sessions WHERE id = ?")
    .bind(session.id)
    .first<{ status: string }>();
  if (latest?.status === "completed") {
    return { ok: true, outcome: "already_processed", quoteId: session.quote_id };
  }

  // Quote was no longer payable (stale, void, or already paid by another payment).
  // Preserve funds-received evidence without violating quote/gate invariants.
  const quoteNow = await d1
    .prepare("SELECT status FROM quotes WHERE id = ?")
    .bind(session.quote_id)
    .first<{ status: string }>();

  await d.batch([
    d.run(
      sql.raw(
        `UPDATE payment_sessions
         SET status='completed_unapplied', fee_idr=${sqlInt(feeIdr)}, net_amount_idr=${sqlInt(netAmountIdr)},
             payment_method=${sqlLit(method)}, paid_at=${sqlLit(paidAt)}, settled_at=${sqlLit(settledAt)},
             updated_at='${nowIso}'
         WHERE id=${session.id} AND status != 'completed' AND status != 'completed_unapplied'`,
      ),
    ),
    auditRaw(
      d,
      session.customer_id,
      "payment.webhook_unapplied",
      "payment",
      session.id,
      {
        source: "sumopod",
        quoteId: session.quote_id,
        sourceId: session.source_link_id,
        quoteStatus: quoteNow?.status ?? "unknown",
        amountIdr: session.amount_idr,
        providerPaymentId: session.provider_payment_id,
        orderId: session.order_id,
        feeIdr,
        netAmountIdr,
        paymentMethod: method,
        paidAt,
        settledAt,
      },
      true,
    ),
  ] as unknown as Parameters<typeof d.batch>[0]);

  return {
    ok: true,
    outcome: "unapplied",
    quoteId: session.quote_id,
    sourceLinkId: session.source_link_id,
  };
}
