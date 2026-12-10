import { normalizeBillingPanel, type BillingPanelPayload } from "./billing-panel";
import type { QuoteItemBreakdown } from "../billing/pricing";
import type { QuotationState } from "../billing/quotation-state";
import type {
  AdminSeparateBackupDownloadRequestDTO,
  AdminSeparateBackupPanelDTO,
  PendingSeparateBackupDownloadDTO,
  SeparateBackupBreakdown,
  SeparateBackupDownloadQuotaDTO,
  SeparateBackupDownloadRequestDTO,
  SeparateBackupOrderDTO,
  SeparateBackupPaymentSessionDTO,
  SeparateBackupPreview,
  SeparateBackupRateCardDTO,
} from "../billing/separate-backup";
export type { QuoteItemBreakdown } from "../billing/pricing";
export type { QuotationState } from "../billing/quotation-state";
export type {
  AdminSeparateBackupDownloadRequestDTO,
  AdminSeparateBackupPanelDTO,
  PendingSeparateBackupDownloadDTO,
  SeparateBackupBreakdown,
  SeparateBackupCustomerDownloadsDTO,
  SeparateBackupDownloadBlockedReason,
  SeparateBackupDownloadQuotaDTO,
  SeparateBackupDownloadRequestDTO,
  SeparateBackupDownloadStatus,
  SeparateBackupOrderDTO,
  SeparateBackupPaymentSessionDTO,
  SeparateBackupPreview,
  SeparateBackupRateCardDTO,
} from "../billing/separate-backup";

export interface Me {
  id: number;
  email: string;
  name: string;
  role: "admin" | "customer";
}

export interface UserRow {
  id: number;
  email: string;
  name: string;
  role: string;
  createdAt: string;
}

export type LinkType = "source" | "gp_share";
export type SourceStatus = "backing_up" | "backed_up" | "cancelled";

export interface ShareLinkRef {
  id: number;
  title: string;
  url: string;
}

/** A source link row in the admin source-centric list. */
export interface LinkRow {
  id: number;
  type: LinkType;
  url: string;
  title: string;
  description: string | null;
  status: SourceStatus | null;
  customerId: number | null;
  customer: { id: number; name: string | null; email: string | null } | null;
  shareLinks: ShareLinkRef[];
  // Billing & inspection flags (add-billing-and-metering).
  billingOk?: boolean;
  billingUnsettled?: boolean;
  inspectionState?: "idle" | "running" | "failed";
  failedReason?: string | null;
  lastCompletedInspectionAt?: string | null;
  /** Derived automatic-quotation state (add-automatic-quotation 6.6); null
   * for gp_share rows and never-inspected sources. */
  quotationState?: QuotationState | null;
  pendingCount?: number;
  needsReviewCount?: number;
  holdBound?: string | null;
  separateBackupStatus?: "paid" | "completed" | null;
  separateBackupDownloadStatus?: "requested" | "ready" | null;
  createdAt: string;
  updatedAt: string;
}

/** Bare DB row returned by link create/update (list endpoint enriches more). */
export interface LinkMutationResult {
  id: number;
  type: LinkType;
  url: string;
  title: string;
  description: string | null;
  status: SourceStatus | null;
  customerId: number | null;
  sourceLinkId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEntry {
  id: number;
  action: string;
  entityType: string;
  entityId: string;
  detail: string | null;
  createdAt: string;
  actorEmail: string | null;
  actorName: string | null;
}

/**
 * One customer album (album-portal spec): a submitted source link presented
 * as an album — all traced share links (index 0 is the primary/newest share),
 * a derived status, and the latest issued quote's frozen stats/breakdown.
 * Stats/breakdown are null until a quote is issued; cancelled albums expose
 * no share links (cancellation revokes access).
 */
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

export interface AlbumSeparateBackupSummary {
  status: "available" | "paid" | "completed";
  pricingMode: "half_default" | "rate_card";
  amountIdr: number | null;
  paidAt: string | null;
  completedAt: string | null;
  downloadStatus?: "none" | "requested" | "ready";
}

export interface Album {
  id: number;
  title: string;
  description: string | null;
  createdAt: string;
  status: "preparing_quote" | "backing_up" | "awaiting_payment" | "completed" | "cancelled";
  quoteProgress?: QuoteProgress | null;
  /** True when an active issued quote with positive amount is payable online. */
  canPay: boolean;
  /** Present once the album's base quote is paid (eligible for or has separate backup). */
  separateBackup?: AlbumSeparateBackupSummary | null;
  shareLinks: ShareLinkRef[];
  stats: { photoCount: number; videoCount: number; amountIdr: number } | null;
  breakdown: QuoteItemBreakdown | null;
}

export interface InitiatedPayment {
  paymentUrl: string;
  paymentId: string;
  orderId: string;
  amountIdr: number;
  expiresAt: string;
  reused: boolean;
}

// ---------------------------------------------------------------------------
// Billing & inspection (add-billing-and-metering)
// ---------------------------------------------------------------------------

export interface RateCard {
  version: number;
  photoBucket1Idr: number;
  photoBucket2Idr: number;
  photoBucket3Idr: number;
  photoBucket4Idr?: number | null;
  videoPerMinuteIdr: number;
  videoCeilingPerGbIdr: number;
  fixedJobFeeIdr?: number;
  bytesFreeGb?: number;
  bytesBracket1Gb?: number;
  bytesBracket2Gb?: number;
  bytesBracket3Gb?: number;
  bytesRate1Idr?: number;
  bytesRate2Idr?: number;
  bytesRate3Idr?: number;
  bytesRate4Idr?: number;
  createdAt: string;
}

export type QuoteStatus = "draft" | "issued" | "paid" | "void" | "stale";

export interface QuoteRow {
  id: number;
  sourceLinkId: number;
  rateCardVersion: number;
  photoCount: number;
  videoCount: number;
  bytes: number;
  amountIdr: number;
  /** Component breakdown frozen on the quote (amount = fixed + items + bytes). */
  fixedFeeIdr: number;
  itemsIdr: number;
  bytesIdr: number;
  /** Item-level breakdown frozen at issue time; null for pre-change rows. */
  itemBreakdown: QuoteItemBreakdown | null;
  status: QuoteStatus;
  createdAt: string;
  issuedAt: string | null;
  paidAt: string | null;
}

export interface PaymentRow {
  id: number;
  quoteId: number;
  amountIdr: number;
  note: string | null;
  recordedBy: number;
  recordedAt: string;
}

export type PaymentSessionStatus =
  | "pending"
  | "completed"
  | "completed_unapplied"
  | "failed"
  | "expired";

export interface PaymentSessionRow {
  id: number;
  quoteId: number;
  provider: string;
  providerPaymentId: string;
  orderId: string;
  amountIdr: number;
  feeIdr: number | null;
  netAmountIdr: number | null;
  paymentMethod: string | null;
  status: PaymentSessionStatus;
  expiresAt: string;
  paidAt: string | null;
  settledAt: string | null;
  createdAt: string;
}

/** Display-only Google One tiered reference (never part of the charged amount). */
export interface GoogleReference {
  /** Which inputs resolved the reference: quote (frozen bytes/amount) or live ledger. */
  sourceKind: "quote" | "ledger";
  /** Billable bytes the reference covers (frozen quote bytes or live ledger sum). */
  bytes: number;
  /** Service amount when quote-derived; null for live-ledger references. */
  amountIdr: number | null;
  /** Cheapest covering Google One tier's monthly price. */
  monthlyIdr: number;
  /** Tier label, e.g. "Google One 100 GB (Lite)". */
  tierLabel: string;
  /** ceil(amount ÷ monthly); null when monthly is 0 (free band) or no amount exists. */
  breakevenMonths: number | null;
  /** The fixed label every quote view must carry. */
  label: string;
}

export interface BillingPanel {
  source: {
    id: number;
    title: string;
    status: SourceStatus;
    billingOk: boolean;
    billingUnsettled: boolean;
    inspectionState: string;
    failedReason: string | null;
    foldersWalked: number;
    lastCompletedInspectionAt: string | null;
  };
  ledger: {
    total: number;
    pending: number;
    needsReview: number;
    excluded: number;
    billable: number;
    photos: number;
    videos: number;
    bytes: number;
  };
  rateCard: RateCard;
  /** Version-checked fallback prices for legacy reference/history quotes. */
  pinnedRateCards: RateCard[];
  googleReference: GoogleReference;
  quotes: QuoteRow[];
  activeQuote: QuoteRow | null;
  latestIssuedQuote: QuoteRow | null;
  payments: PaymentRow[];
  paymentSessions: PaymentSessionRow[];
  separateBackup: {
    activeOrder: SeparateBackupOrderDTO | null;
    orders: SeparateBackupOrderDTO[];
    preview: SeparateBackupBreakdown | null;
    downloadQuota: SeparateBackupDownloadQuotaDTO | null;
    downloadRequests: AdminSeparateBackupDownloadRequestDTO[];
  };
  separateBackupPaymentSessions: SeparateBackupPaymentSessionDTO[];
  warnings: { needsReview: number; excluded: number; pending: number };
  /** Derived state; null means unavailable from an older worker, not never inspected. */
  quotation: {
    state: QuotationState | null;
    /** Cursor + 24h deadline after which the billable subset is priced as-is. */
    holdBound: string | null;
    /** Pending count frozen into the reference quote's issue audit, if known. */
    unresolvedAtIssue: number | null;
  } | null;
}

export interface ReviewEntry {
  id: number;
  drive_file_id: string;
  file_name: string;
  mime: string;
  bytes: number | null;
  metered_at: string;
}

export interface InspectionStatus {
  sourceId: number;
  inspectionState: "idle" | "running" | "failed";
  failedReason: string | null;
  lastCompletedInspectionAt: string | null;
  passStartedAt: string | null;
  foldersWalked: number;
  foldersQueued: number;
  leaseExpiresAt: string | null;
  metered: number;
  pending: number;
  needs_review: number;
  excluded: number;
}

export interface AdvanceResult {
  outcome: "completed" | "checkpointed" | "failed" | "paused" | "busy" | "rejected";
  message: string;
  pages: number;
  inserted: number;
  updated: number;
  subrequests: number;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    ...init,
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      if (body?.error) message = body.error;
      else if (body?.message) message = body.message;
    } catch {
      /* keep default */
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const api = {
  me: () => request<Me>("/api/auth/me"),
  // Sign-in is a top-level navigation to /api/auth/google (Google OAuth 2.0 /
  // OIDC), so there is no client call to make: only logout remains.
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),

  users: () => request<{ users: UserRow[] }>("/api/users"),
  createUser: (email: string, name: string) =>
    request<UserRow>("/api/users", { method: "POST", body: JSON.stringify({ email, name }) }),
  updateUser: (id: number, name: string) =>
    request<UserRow>(`/api/users/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),

  links: (params?: {
    status?: SourceStatus;
    customer?: number;
    includeCancelled?: boolean;
    before?: string;
  }) => {
    const search = new URLSearchParams();
    if (params?.status) search.set("status", params.status);
    if (params?.customer) search.set("customer", String(params.customer));
    if (params?.includeCancelled) search.set("include_cancelled", "true");
    if (params?.before) search.set("before", params.before);
    const qs = search.toString();
    return request<{ links: LinkRow[]; nextCursor: string | null }>(
      `/api/links${qs ? `?${qs}` : ""}`,
    );
  },
  // Mutation responses are bare database rows (no enriched joins).
  createLink: (payload: Record<string, unknown>) =>
    request<LinkMutationResult>("/api/links", { method: "POST", body: JSON.stringify(payload) }),
  updateLink: (id: number, payload: Record<string, unknown>) =>
    request<LinkMutationResult>(`/api/links/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  mySources: () => request<{ sources: Album[] }>("/api/me/sources"),
  submitSource: (payload: { url: string; title: string; description?: string }) =>
    request<Album>("/api/me/sources", { method: "POST", body: JSON.stringify(payload) }),
  createPayment: (sourceId: number) =>
    request<InitiatedPayment>(`/api/me/sources/${sourceId}/pay`, { method: "POST" }),
  separateBackupPreview: (sourceId: number) =>
    request<SeparateBackupPreview>(`/api/me/sources/${sourceId}/separate-backup`),
  createSeparateBackupPayment: (sourceId: number, expectedAmountIdr?: number) =>
    request<InitiatedPayment>(`/api/me/sources/${sourceId}/separate-backup/pay`, {
      method: "POST",
      body:
        expectedAmountIdr !== undefined
          ? JSON.stringify({ expected_amount_idr: expectedAmountIdr })
          : undefined,
    }),
  requestSeparateBackupDownload: (sourceId: number, note?: string) =>
    request<{
      request: SeparateBackupDownloadRequestDTO;
      quota: SeparateBackupDownloadQuotaDTO;
    }>(`/api/me/sources/${sourceId}/separate-backup/downloads`, {
      method: "POST",
      body: JSON.stringify(note ? { note } : {}),
    }),
  audit: (before?: number) =>
    request<{ entries: AuditEntry[]; nextCursor: number | null }>(
      `/api/audit${before ? `?before=${before}` : ""}`,
    ),

  // ---- Billing & inspection (add-billing-and-metering) ---------------------
  rateCards: () => request<{ rateCards: RateCard[] }>("/api/billing/rate-cards"),
  createRateCard: (payload: {
    photo_bucket_1_idr: number;
    photo_bucket_2_idr: number;
    photo_bucket_3_idr: number;
    photo_bucket_4_idr?: number;
    video_per_minute_idr: number;
    video_ceiling_per_gb_idr: number;
    fixed_job_fee_idr?: number;
    bytes_free_gb?: number;
    bytes_bracket_1_gb?: number;
    bytes_bracket_2_gb?: number;
    bytes_bracket_3_gb?: number;
    bytes_rate_1_idr?: number;
    bytes_rate_2_idr?: number;
    bytes_rate_3_idr?: number;
    bytes_rate_4_idr?: number;
  }) =>
    request<RateCard>("/api/billing/rate-cards", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  separateBackupRateCards: () =>
    request<{ rateCards: SeparateBackupRateCardDTO[] }>("/api/billing/separate-backup-rate-cards"),
  createSeparateBackupRateCard: (payload: {
    photo_bucket_1_idr: number;
    photo_bucket_2_idr: number;
    photo_bucket_3_idr: number;
    photo_bucket_4_idr: number;
    video_per_minute_idr: number;
    video_ceiling_per_gb_idr: number;
  }) =>
    request<SeparateBackupRateCardDTO>("/api/billing/separate-backup-rate-cards", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  recordSeparateBackupPayment: (sourceId: number, amountIdr: number, note?: string) =>
    request<{ orderId: number; sourceLinkId: number; amountIdr: number; paidAt: string }>(
      `/api/billing/sources/${sourceId}/separate-backup/payments`,
      { method: "POST", body: JSON.stringify({ amount_idr: amountIdr, note }) },
    ),
  completeSeparateBackup: (orderId: number) =>
    request<{ id: number; status: "completed"; completedAt: string }>(
      `/api/billing/separate-backup/${orderId}/complete`,
      { method: "POST" },
    ),
  pendingSeparateBackupDownloads: () =>
    request<{ requests: PendingSeparateBackupDownloadDTO[] }>(
      "/api/billing/separate-backup/downloads",
    ),
  fulfillSeparateBackupDownload: (
    requestId: number,
    payload: { download_url: string; expires_in_days?: number; note?: string },
  ) =>
    request<AdminSeparateBackupDownloadRequestDTO>(
      `/api/billing/separate-backup/downloads/${requestId}/fulfill`,
      { method: "POST", body: JSON.stringify(payload) },
    ),
  expireSeparateBackupDownload: (requestId: number, note?: string) =>
    request<{ id: number; status: "expired" }>(
      `/api/billing/separate-backup/downloads/${requestId}/expire`,
      { method: "POST", body: JSON.stringify(note !== undefined ? { note } : {}) },
    ),
  cancelSeparateBackupDownload: (requestId: number, note?: string) =>
    request<{ id: number; status: "cancelled"; refundedBonusCredit: boolean }>(
      `/api/billing/separate-backup/downloads/${requestId}/cancel`,
      { method: "POST", body: JSON.stringify(note !== undefined ? { note } : {}) },
    ),
  grantSeparateBackupDownloadCredit: (orderId: number, count = 1, note?: string) =>
    request<{ orderId: number; extraDownloadCredits: number }>(
      `/api/billing/separate-backup/${orderId}/download-credits`,
      { method: "POST", body: JSON.stringify({ count, ...(note ? { note } : {}) }) },
    ),

  separateBackupPanel: (sourceId: number) =>
    request<AdminSeparateBackupPanelDTO>(`/api/billing/sources/${sourceId}/separate-backup`),
  billingPanel: (sourceId: number) =>
    request<BillingPanelPayload>(`/api/billing/sources/${sourceId}/panel`).then(normalizeBillingPanel),
  reviewList: (sourceId: number) =>
    request<{ entries: ReviewEntry[] }>(`/api/billing/sources/${sourceId}/review`),
  recordPayment: (quoteId: number, amountIdr: number, note?: string) =>
    request<{ quoteId: number; amountIdr: number; paidAt: string; sourceLinkId: number }>(
      `/api/billing/quotes/${quoteId}/payments`,
      { method: "POST", body: JSON.stringify({ amount_idr: amountIdr, note }) },
    ),
  resolveLedger: (
    entryId: number,
    payload: {
      resolution: "exclude" | "backfill";
      width?: number;
      height?: number;
      duration_ms?: number;
    },
  ) =>
    request<{ id: number; resolution: string }>(`/api/billing/ledger/${entryId}/resolve`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  inspectionStatus: (sourceId: number) =>
    request<InspectionStatus>(`/api/inspection/sources/${sourceId}`),
  inspectionPause: () =>
    request<{ paused: boolean; reason: string | null }>("/api/inspection/pause"),
  clearInspectionPause: () =>
    request<{ paused: boolean }>("/api/inspection/pause/clear", { method: "POST" }),
  inspectSource: (sourceId: number) =>
    request<AdvanceResult>(`/api/inspection/sources/${sourceId}/inspect`, { method: "POST" }),
  continueInspection: (sourceId: number) =>
    request<AdvanceResult>(`/api/inspection/sources/${sourceId}/continue`, { method: "POST" }),
  retryInspection: (sourceId: number) =>
    request<AdvanceResult>(`/api/inspection/sources/${sourceId}/retry`, { method: "POST" }),
};
