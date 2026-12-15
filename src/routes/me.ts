import { Hono } from "hono";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "../db";
import {
  ledgerEntries,
  links,
  quotes,
  rateCards,
  uploadProgress,
  type UploadProgressRow,
} from "../db/schema";
import { toCustomerUploadProgress, type CustomerUploadProgress } from "../upload-progress";
import { auditStatement } from "../audit";
import {
  BillingError,
  customerBillingEntries,
  deriveBillingState,
  holdBoundIso,
  type CustomerBillingState,
} from "../billing/quotes";
import { initiateQuotePayment } from "../billing/payments";
import { stamp } from "../billing/time";
import { isBelowMinOrder, parseItemBreakdown, type QuoteItemBreakdown } from "../billing/pricing";
import { ConflictError, HttpError, NotFoundError, readJsonBody, ValidationError } from "../middleware/error";
import type { Env, SessionUser, SourceStatus } from "../types";
import { kickSourceInspectionInBackground } from "./inspection";

const meRoutes = new Hono<{ Bindings: Env; Variables: { user?: SessionUser } }>();

/** Requires a customer session — the admin account owns no portal feed. */
meRoutes.use("*", async (c, next) => {
  const user = c.get("user");
  if (!user) return c.json({ error: "Authentication required" }, 401);
  if (user.role !== "customer") return c.json({ error: "Forbidden" }, 403);
  await next();
});

// ---------------------------------------------------------------------------
// Album DTO derivation (album-portal spec)
// ---------------------------------------------------------------------------

export type AlbumStatus =
  | "preparing_quote"
  | "backing_up"
  | "awaiting_payment"
  | "completed"
  | "cancelled";

export type QuoteProgressStage =
  | "queued"
  | "scanning"
  | "holding"
  | "awaiting_review"
  | "issue_pending"
  | "nothing_to_bill"
  | "attention_needed";

export interface QuoteProgress {
  stage: QuoteProgressStage;
  pendingCount: number;
  reviewCount?: number;
  holdBound: string | null;
}

function deriveQuoteProgress(input: {
  inspectionState: string;
  lastCompletedInspectionAt: string | null;
  pending: number;
  needsReview: number;
  billable: number;
}): QuoteProgress {
  if (input.inspectionState === "failed") {
    return { stage: "attention_needed", pendingCount: input.pending, holdBound: null };
  }
  if (input.inspectionState === "running") {
    return { stage: "scanning", pendingCount: input.pending, holdBound: null };
  }
  if (input.lastCompletedInspectionAt === null) {
    return { stage: "queued", pendingCount: 0, holdBound: null };
  }
  if (input.pending > 0) {
    return {
      stage: "holding",
      pendingCount: input.pending,
      holdBound: holdBoundIso(input.lastCompletedInspectionAt),
    };
  }
  if (input.needsReview > 0) {
    return {
      stage: "awaiting_review",
      pendingCount: 0,
      reviewCount: input.needsReview,
      holdBound: null,
    };
  }
  return {
    stage: input.billable > 0 ? "issue_pending" : "nothing_to_bill",
    pendingCount: 0,
    holdBound: null,
  };
}

interface ShareLinkRef {
  id: number;
  title: string;
  url: string;
}

/**
 * Derives the customer-facing album status by composing the source link's
 * status and share-link presence with the billing state model (reusing the
 * exported `deriveBillingState` — single source of truth with the billing
 * capability):
 *
 *  - `cancelled`        ← source status is cancelled
 *  - `awaiting_payment` ← billing state `unpaid` OR `awaiting_updated_quote`
 *                         (from the customer's seat both mean money owed)
 *  - `completed`        ← a share exists AND billing state is `paid`
 *  - `preparing_quote`  ← no share exists AND billing state is `not_quoted_yet`
 *                         (checking the Drive folder and preparing a quote)
 *  - `backing_up`       ← otherwise (paid without a share yet, or delivered
 *                         but not yet quoted — the detail action keys off
 *                         share presence, not the label alone)
 */
export function deriveAlbumStatus(
  sourceStatus: SourceStatus | null,
  hasShare: boolean,
  billingState: CustomerBillingState,
): AlbumStatus {
  if (sourceStatus === "cancelled") return "cancelled";
  if (billingState === "unpaid" || billingState === "awaiting_updated_quote") {
    return "awaiting_payment";
  }
  if (hasShare && billingState === "paid") return "completed";
  if (!hasShare && billingState === "not_quoted_yet") return "preparing_quote";
  return "backing_up";
}

/** A share link row as it appears in the album DTO (all traced shares). */
interface ShareRow extends ShareLinkRef {
  sourceLinkId: number | null;
}

/** Latest non-void issued quote fields needed by the album DTO. */
interface QuoteSummary {
  id: number;
  sourceLinkId: number;
  status: string;
  photoCount: number;
  videoCount: number;
  amountIdr: number;
  minOrderIdr: number;
  itemBreakdownJson: string | null;
}

/**
 * The customer album feed (album-portal spec): one album per source link the
 * customer submitted, each carrying its description, all traced `gp_share`
 * links (newest share first — index 0 is the album's primary share URL), a
 * derived album status, and the latest non-void issued quote's frozen
 * counts/amount/breakdown. Hard-scoped to the session user id — no
 * client-supplied user id is ever trusted (design D4) and no unbounded
 * IN-lists are built.
 *
 * Cancelled albums REMAIN in the feed (superseding the old hide-on-cancel
 * rule): they keep their price data but expose no share links — cancellation
 * revokes share visibility, preserving the guarantee that a `gp_share` link
 * whose source is cancelled never appears in any customer feed.
 */
meRoutes.get("/sources", async (c) => {
  const user = c.get("user")!;
  const d = db(c.env);

  const sources = await d
    .select({
      id: links.id,
      title: links.title,
      description: links.description,
      status: links.status,
      billingOk: links.billingOk,
      billingUnsettled: links.billingUnsettled,
      inspectionState: links.inspectionState,
      lastCompletedInspectionAt: links.lastCompletedInspectionAt,
      archivedAt: links.archivedAt,
      brokenLinkReportedAt: links.brokenLinkReportedAt,
      createdAt: links.createdAt,
    })
    .from(links)
    .where(and(eq(links.type, "source"), eq(links.customerId, user.id)))
    .orderBy(desc(links.createdAt), desc(links.id));

  if (sources.length === 0) return c.json({ sources: [] });

  // Shares traced to this customer's sources, any status, newest first so
  // the first entry per album is the primary (superseding) share. The IN-list
  // is chunked like the admin list: D1 caps bound parameters per statement.
  const shares: ShareRow[] = [];
  const CHUNK = 50;
  const sourceIds = sources.map((s) => s.id);
  for (let i = 0; i < sourceIds.length; i += CHUNK) {
    shares.push(
      ...(await d
        .select({
          id: links.id,
          title: links.title,
          url: links.url,
          sourceLinkId: links.sourceLinkId,
        })
        .from(links)
        .where(
          and(
            eq(links.type, "gp_share"),
            inArray(links.sourceLinkId, sourceIds.slice(i, i + CHUNK)),
          ),
        )
        .orderBy(desc(links.id))),
    );
  }

  // Latest non-void issued quote per source — the same selection rule the
  // billing feed uses, so awaiting-payment albums still show price. Chunked
  // like the share lookup; the first row per source (newest first) wins.
  const quoteRows: QuoteSummary[] = [];
  for (let i = 0; i < sourceIds.length; i += CHUNK) {
    quoteRows.push(
      ...(await d
        .select({
          id: quotes.id,
          sourceLinkId: quotes.sourceLinkId,
          status: quotes.status,
          photoCount: quotes.photoCount,
          videoCount: quotes.videoCount,
          amountIdr: quotes.amountIdr,
          minOrderIdr: rateCards.minOrderIdr,
          itemBreakdownJson: quotes.itemBreakdownJson,
        })
        .from(quotes)
        .innerJoin(rateCards, eq(quotes.rateCardVersion, rateCards.version))
        .where(
          and(
            inArray(quotes.sourceLinkId, sourceIds.slice(i, i + CHUNK)),
            ne(quotes.status, "void"),
            sql`${quotes.issuedAt} IS NOT NULL`,
          ),
        )
        .orderBy(desc(quotes.issuedAt), desc(quotes.id))),
    );
  }

  const sharesBySource = new Map<number, ShareLinkRef[]>();
  for (const s of shares) {
    const key = s.sourceLinkId!;
    const list = sharesBySource.get(key) ?? [];
    list.push({ id: s.id, title: s.title, url: s.url });
    sharesBySource.set(key, list);
  }
  const latestQuoteBySource = new Map<number, QuoteSummary>();
  for (const q of quoteRows) {
    if (!latestQuoteBySource.has(q.sourceLinkId)) latestQuoteBySource.set(q.sourceLinkId, q);
  }

  // Only albums still in `preparing_quote` need ledger counts to explain whether
  // they are scanning, waiting on Drive metadata, or finalizing their quote.
  const preparingIds = sources
    .filter((s) => {
      const shares = sharesBySource.get(s.id) ?? [];
      const latest = latestQuoteBySource.get(s.id) ?? null;
      const billingState = deriveBillingState(
        latest ? { status: latest.status } : null,
        s.billingUnsettled === 1,
      );
      return deriveAlbumStatus(s.status, shares.length > 0, billingState) === "preparing_quote";
    })
    .map((s) => s.id);
  const ledgerBySource = new Map<number, { pending: number; needsReview: number; billable: number }>();
  for (let i = 0; i < preparingIds.length; i += CHUNK) {
    const rows = await d
      .select({
        sourceLinkId: ledgerEntries.sourceLinkId,
        pending: sql<number>`sum(case when ${ledgerEntries.pendingMetadata} = 1 then 1 else 0 end)`,
        needsReview: sql<number>`sum(case when ${ledgerEntries.needsReview} = 1 then 1 else 0 end)`,
        billable: sql<number>`sum(case when ${ledgerEntries.pendingMetadata} = 0 and ${ledgerEntries.needsReview} = 0 and ${ledgerEntries.excluded} = 0 then 1 else 0 end)`,
      })
      .from(ledgerEntries)
      .where(inArray(ledgerEntries.sourceLinkId, preparingIds.slice(i, i + CHUNK)))
      .groupBy(ledgerEntries.sourceLinkId);
    for (const r of rows) {
      ledgerBySource.set(r.sourceLinkId, {
        pending: Number(r.pending ?? 0),
        needsReview: Number(r.needsReview ?? 0),
        billable: Number(r.billable ?? 0),
      });
    }
  }

  const backingUpIds = sources
    .filter((s) => {
      const shares = sharesBySource.get(s.id) ?? [];
      const latest = latestQuoteBySource.get(s.id) ?? null;
      const billingState = deriveBillingState(
        latest ? { status: latest.status } : null,
        s.billingUnsettled === 1,
      );
      return deriveAlbumStatus(s.status, shares.length > 0, billingState) === "backing_up";
    })
    .map((s) => s.id);
  const uploadProgressBySource = new Map<number, UploadProgressRow>();
  for (let i = 0; i < backingUpIds.length; i += CHUNK) {
    const rows = await d
      .select()
      .from(uploadProgress)
      .where(inArray(uploadProgress.sourceLinkId, backingUpIds.slice(i, i + CHUNK)));
    for (const r of rows) {
      uploadProgressBySource.set(r.sourceLinkId, r);
    }
  }
  const nowMs = Date.now();

  return c.json({
    sources: sources.map((s) => {
      const shares = sharesBySource.get(s.id) ?? [];
      const latest = latestQuoteBySource.get(s.id) ?? null;
      const cancelled = s.status === "cancelled";
      const billingState = deriveBillingState(
        latest ? { status: latest.status } : null,
        s.billingUnsettled === 1,
      );
      const status = deriveAlbumStatus(s.status, shares.length > 0, billingState);
      const counts = ledgerBySource.get(s.id);
      const progressRow = status === "backing_up" ? uploadProgressBySource.get(s.id) : undefined;
      const belowMinOrder =
        !cancelled &&
        latest !== null &&
        latest.status === "issued" &&
        latest.amountIdr > 0 &&
        isBelowMinOrder(latest.amountIdr, latest.minOrderIdr);
      return {
        id: s.id,
        // ALWAYS the source link's submitted title — share titles default to
        // their own URL and must never surface as album titles.
        title: s.title,
        description: s.description,
        createdAt: s.createdAt,
        status,
        quoteProgress:
          status === "preparing_quote"
            ? deriveQuoteProgress({
                inspectionState: s.inspectionState,
                lastCompletedInspectionAt: s.lastCompletedInspectionAt,
                pending: counts?.pending ?? 0,
                needsReview: counts?.needsReview ?? 0,
                billable: counts?.billable ?? 0,
              })
            : null,
        uploadProgress: progressRow ? toCustomerUploadProgress(progressRow, nowMs) : null,
        canPay:
          !cancelled &&
          latest !== null &&
          latest.status === "issued" &&
          latest.amountIdr > 0,
        belowMinOrder,
        minOrderIdr: latest ? latest.minOrderIdr : null,
        archivedAt: cancelled ? null : s.archivedAt,
        brokenLinkReportedAt: cancelled ? null : s.brokenLinkReportedAt,
        shareLinks: cancelled ? [] : shares,
        // Frozen values of the latest issued quote: displayed counts always
        // match the displayed price. Null until a quote is issued.
        stats: latest
          ? {
              photoCount: latest.photoCount,
              videoCount: latest.videoCount,
              amountIdr: latest.amountIdr,
            }
          : null,
        breakdown: latest ? parseItemBreakdown(latest.itemBreakdownJson) : null,
      };
    }),
  });
});

/**
 * A customer submits their own Drive folder for backup: stored as a source
 * link owned by the session user, starting at `backing_up`. Responds with the
 * same album DTO as the feed (fresh submission: derived `preparing_quote`
 * status, no shares, no quote) so the list can prepend it and request/response
 * stay symmetric.
 */
meRoutes.post("/sources", async (c) => {
  const user = c.get("user")!;
  const body = await readJsonBody(c);

  const url = typeof body?.url === "string" ? body.url : "";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ValidationError("Invalid url");
  }
  if (parsed.protocol !== "https:") throw new ValidationError("url must use https");

  const title = body?.title;
  if (typeof title !== "string" || title.length === 0 || title.length > 200) {
    throw new ValidationError("title is required (1..200 chars)");
  }
  let description: string | null = null;
  if (body?.description !== undefined && body?.description !== null && body.description !== "") {
    if (typeof body.description !== "string" || body.description.length > 1000) {
      throw new ValidationError("description must be at most 1000 chars");
    }
    description = body.description;
  }

  const d = db(c.env);
  const insert = d
    .insert(links)
    .values({ type: "source", url, title, description, status: "backing_up", customerId: user.id })
    .returning();
  const audit = auditStatement(d, user, {
    action: "link.create",
    entityType: "link",
    entityIdFromLastInsert: true,
    detail: { type: "source", title, url, customerId: user.id, status: "backing_up" },
  });

  const results = await d.batch([insert, audit]);
  const rows = results[0] as unknown as (typeof links.$inferSelect)[];
  const row = rows[0];
  if (!row) throw new ValidationError("Could not create source link");

  // Submission-triggered first-pass kick (design D2/D3): start inspecting in the
  // background so the quote appears without an admin click or a Cron tick. The
  // response built below never waits on Drive, and a kick failure is logged,
  // never surfaced to the customer.
  kickSourceInspectionInBackground(c, row.id, "submission");

  const billingState = deriveBillingState(null, row.billingUnsettled === 1);
  return c.json(
    {
      id: row.id,
      title: row.title,
      description: row.description,
      createdAt: row.createdAt,
      status: deriveAlbumStatus(row.status, false, billingState),
      quoteProgress: { stage: "queued" as const, pendingCount: 0, holdBound: null as string | null },
      uploadProgress: null as CustomerUploadProgress | null,
      canPay: false,
      belowMinOrder: false,
      minOrderIdr: null as number | null,
      archivedAt: null as string | null,
      brokenLinkReportedAt: null as string | null,
      shareLinks: [] as ShareLinkRef[],
      stats: null as { photoCount: number; videoCount: number; amountIdr: number } | null,
      breakdown: null as QuoteItemBreakdown | null,
    },
    201,
  );
});

/**
 * Customer-scoped thorough media breakdown (formats, resolution tiers, total
 * video duration, excluded file count) for one owned album when its metered
 * ledger matches the latest issued quote's frozen `ledger_revision`.
 */
meRoutes.get("/sources/:id/breakdown", async (c) => {
  const user = c.get("user")!;
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) {
    throw new ValidationError("source id must be a positive integer");
  }
  const d = db(c.env);
  const source = await d
    .select({ id: links.id, ledgerRevision: links.ledgerRevision })
    .from(links)
    .where(and(eq(links.id, id), eq(links.type, "source"), eq(links.customerId, user.id)))
    .get();
  if (!source) throw new NotFoundError("Album not found");

  const latest = await d
    .select({ ledgerRevision: quotes.ledgerRevision })
    .from(quotes)
    .where(
      and(
        eq(quotes.sourceLinkId, id),
        ne(quotes.status, "void"),
        sql`${quotes.issuedAt} IS NOT NULL`,
      ),
    )
    .orderBy(desc(quotes.issuedAt), desc(quotes.id))
    .limit(1)
    .get();

  if (!latest || latest.ledgerRevision === null || latest.ledgerRevision !== source.ledgerRevision) {
    return c.json({
      matchesQuote: false,
      formats: [],
      photoResolutions: [],
      videoResolutions: [],
      excludedCount: 0,
    });
  }

  const [formatRes, photoRes, videoRes, excludedRes] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT mime,
              COUNT(*) AS count,
              COALESCE(SUM(COALESCE(bytes, 0)), 0) AS bytes,
              COALESCE(SUM(COALESCE(duration_ms, 0)), 0) AS totalDurationMs
       FROM ledger_entries
       WHERE source_link_id = ? AND pending_metadata = 0 AND needs_review = 0 AND excluded = 0
         AND (mime LIKE 'image/%' OR mime LIKE 'video/%')
       GROUP BY mime
       ORDER BY bytes DESC, count DESC, mime ASC`,
    ).bind(id),
    c.env.DB.prepare(
      `SELECT CASE
                WHEN width * height <= 4000000 THEN 'small'
                WHEN width * height <= 14000000 THEN 'standard'
                WHEN width * height <= 36000000 THEN 'high'
                ELSE 'ultra'
              END AS tier,
              COUNT(*) AS count,
              COALESCE(SUM(COALESCE(bytes, 0)), 0) AS bytes
       FROM ledger_entries
       WHERE source_link_id = ? AND pending_metadata = 0 AND needs_review = 0 AND excluded = 0
         AND mime LIKE 'image/%' AND width IS NOT NULL AND height IS NOT NULL
       GROUP BY tier`,
    ).bind(id),
    c.env.DB.prepare(
      `SELECT CASE
                WHEN MIN(width, height) <= 720 THEN 'sd'
                WHEN MIN(width, height) < 2160 THEN 'hd'
                ELSE 'uhd'
              END AS tier,
              COUNT(*) AS count,
              COALESCE(SUM(COALESCE(bytes, 0)), 0) AS bytes,
              COALESCE(SUM(COALESCE(duration_ms, 0)), 0) AS totalDurationMs
       FROM ledger_entries
       WHERE source_link_id = ? AND pending_metadata = 0 AND needs_review = 0 AND excluded = 0
         AND mime LIKE 'video/%' AND width IS NOT NULL AND height IS NOT NULL
       GROUP BY tier`,
    ).bind(id),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS count FROM ledger_entries WHERE source_link_id = ? AND excluded = 1`,
    ).bind(id),
  ]);

  const photoTierOrder = { small: 0, standard: 1, high: 2, ultra: 3 } as const;
  const videoTierOrder = { sd: 0, hd: 1, uhd: 2 } as const;

  const formats = (
    formatRes.results as { mime: string; count: number; bytes: number; totalDurationMs: number }[]
  ).map((r) => ({
    mime: r.mime,
    kind: (r.mime.startsWith("video/") ? "video" : "photo") as "photo" | "video",
    count: Number(r.count ?? 0),
    bytes: Number(r.bytes ?? 0),
    totalDurationMs: Number(r.totalDurationMs ?? 0),
  }));

  const photoResolutions = (
    photoRes.results as { tier: keyof typeof photoTierOrder; count: number; bytes: number }[]
  )
    .map((r) => ({
      tier: r.tier,
      count: Number(r.count ?? 0),
      bytes: Number(r.bytes ?? 0),
    }))
    .sort((a, b) => photoTierOrder[a.tier] - photoTierOrder[b.tier]);

  const videoResolutions = (
    videoRes.results as {
      tier: keyof typeof videoTierOrder;
      count: number;
      bytes: number;
      totalDurationMs: number;
    }[]
  )
    .map((r) => ({
      tier: r.tier,
      count: Number(r.count ?? 0),
      bytes: Number(r.bytes ?? 0),
      totalDurationMs: Number(r.totalDurationMs ?? 0),
    }))
    .sort((a, b) => videoTierOrder[a.tier] - videoTierOrder[b.tier]);

  const excludedRow = excludedRes.results[0] as { count?: number } | undefined;

  return c.json({
    matchesQuote: true,
    formats,
    photoResolutions,
    videoResolutions,
    excludedCount: Number(excludedRow?.count ?? 0),
  });
});

/**
 * Initiates (or reuses an unexpired) SumoPod Managed Payment checkout link for
 * this customer's album's active issued quote. Hard-scoped to the session
 * customer id: foreign or unknown ids answer 404 without revealing existence.
 */
meRoutes.post("/sources/:id/pay", async (c) => {
  const user = c.get("user")!;
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) {
    throw new ValidationError("source id must be a positive integer");
  }
  try {
    const initiated = await initiateQuotePayment(
      c.env.DB,
      c.env,
      id,
      user,
      new URL(c.req.url).origin,
      Date.now(),
    );
    return c.json(initiated, initiated.reused ? 200 : 201);
  } catch (err) {
    if (err instanceof BillingError) throw new HttpError(err.status, err.message);
    throw err;
  }
});

/**
 * Customer reports that their delivered Google Photos album link is broken or
 * unavailable so the operator can re-upload from the included separate backup
 * and update the share link.
 */
meRoutes.post("/sources/:id/report-broken", async (c) => {
  const user = c.get("user")!;
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) {
    throw new ValidationError("source id must be a positive integer");
  }
  const body = await readJsonBody(c);
  let note: string | null = null;
  if (body?.note !== undefined && body?.note !== null && body.note !== "") {
    if (typeof body.note !== "string") {
      throw new ValidationError("note must be a string");
    }
    const trimmed = body.note.trim();
    if (trimmed.length > 500) {
      throw new ValidationError("note must be at most 500 chars");
    }
    note = trimmed.length > 0 ? trimmed : null;
  }

  const d = db(c.env);
  const source = await d
    .select({
      id: links.id,
      status: links.status,
      billingUnsettled: links.billingUnsettled,
      brokenLinkReportedAt: links.brokenLinkReportedAt,
    })
    .from(links)
    .where(and(eq(links.id, id), eq(links.type, "source"), eq(links.customerId, user.id)))
    .get();
  if (!source) throw new NotFoundError("Album not found");
  if (source.status === "cancelled") {
    throw new ConflictError("Cancelled albums cannot report broken links");
  }
  if (source.brokenLinkReportedAt !== null) {
    throw new ConflictError("A broken link report is already pending for this album");
  }

  const share = await d
    .select({ id: links.id })
    .from(links)
    .where(and(eq(links.type, "gp_share"), eq(links.sourceLinkId, id)))
    .limit(1)
    .get();
  if (!share) {
    throw new ConflictError("Album does not have a Google Photos link yet");
  }

  const latestQuote = await d
    .select({ status: quotes.status })
    .from(quotes)
    .where(
      and(
        eq(quotes.sourceLinkId, id),
        ne(quotes.status, "void"),
        ne(quotes.status, "draft"),
        sql`${quotes.issuedAt} IS NOT NULL`,
      ),
    )
    .orderBy(desc(quotes.issuedAt), desc(quotes.id))
    .limit(1)
    .get();
  const billingState = deriveBillingState(
    latestQuote ? { status: latestQuote.status } : null,
    source.billingUnsettled === 1,
  );
  if (deriveAlbumStatus(source.status, true, billingState) === "awaiting_payment") {
    throw new ConflictError("Please complete payment before reporting a broken link");
  }

  const reportedAt = stamp(Date.now());
  const update = d
    .update(links)
    .set({
      brokenLinkReportedAt: reportedAt,
      brokenLinkReportNote: note,
      updatedAt: sql`datetime('now')`,
    })
    .where(
      and(
        eq(links.id, id),
        eq(links.type, "source"),
        eq(links.customerId, user.id),
        ne(links.status, "cancelled"),
        sql`${links.brokenLinkReportedAt} IS NULL`,
      ),
    )
    .returning({
      brokenLinkReportedAt: links.brokenLinkReportedAt,
      brokenLinkReportNote: links.brokenLinkReportNote,
    });
  const audit = auditStatement(d, user, {
    action: "link.broken_report",
    entityType: "link",
    entityId: id,
    detail: { id, note },
    onlyWhenChanged: true,
  });

  const results = await d.batch([update, audit]);
  const updated = (
    results[0] as unknown as {
      brokenLinkReportedAt: string | null;
      brokenLinkReportNote: string | null;
    }[]
  )[0];
  if (!updated) {
    throw new ConflictError("A broken link report is already pending for this album");
  }

  return c.json(
    { reportedAt: updated.brokenLinkReportedAt, note: updated.brokenLinkReportNote },
    201,
  );
});

/**
 * Customer-scoped billing entries (billing spec: "Customer billing
 * visibility"): item counts, latest issued quote amount, and the derived
 * four-state payment state — no source URLs, no admin-facing detail. Read-
 * only: customers have no billing mutation capability.
 *
 * Deliberate staged cleanup (design D8): the album feed above supersedes this
 * endpoint for the customer UI; it is kept (with its server tests) until a
 * later change removes it.
 */
meRoutes.get("/billing", async (c) => {
  const user = c.get("user")!;
  const entries = await customerBillingEntries(c.env.DB, user.id);
  return c.json({ entries });
});

export default meRoutes;
