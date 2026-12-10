import type { BillingPanel, QuoteRow } from "./api";
import { BYTES_PER_GB } from "../billing/units";
import { googleCostReference, breakevenMonths, GOOGLE_COST_LABEL } from "../billing/google-cost";

type QuotePayload = Omit<QuoteRow, "itemBreakdown"> & Partial<Pick<QuoteRow, "itemBreakdown">>;

/** Additive worker fields can be absent during mixed-version deploys/rollback. */
export type BillingPanelPayload = Omit<BillingPanel,
  | "quotation"
  | "pinnedRateCards"
  | "quotes"
  | "activeQuote"
  | "latestIssuedQuote"
  | "paymentSessions"
  | "separateBackup"
  | "separateBackupPaymentSessions"
> & {
  quotation?: BillingPanel["quotation"];
  pinnedRateCards?: BillingPanel["pinnedRateCards"];
  paymentSessions?: BillingPanel["paymentSessions"];
  separateBackup?: Partial<BillingPanel["separateBackup"]>;
  separateBackupPaymentSessions?: BillingPanel["separateBackupPaymentSessions"];
  quotes: QuotePayload[];
  activeQuote: QuotePayload | null;
  latestIssuedQuote: QuotePayload | null;
};

export function normalizeBillingPanel(payload: BillingPanelPayload): BillingPanel {
  const quote = (q: QuotePayload): QuoteRow => ({ ...q, itemBreakdown: q.itemBreakdown ?? null });
  // Legacy workers can select a draft for this reference. Rebuild from frozen
  // published inputs, not from the hidden draft or today's pricing card.
  const published = [...payload.quotes, payload.activeQuote, payload.latestIssuedQuote]
    .filter((q): q is QuotePayload => q !== null && q.status !== "draft" && q.status !== "void" && q.issuedAt !== null)
    .sort((a, b) => b.id - a.id);
  const referenceQuote = published.find((q) => q.status === "issued") ?? published[0];
  const bytes = referenceQuote?.bytes ?? payload.ledger.bytes;
  const amount = referenceQuote?.amountIdr ?? null;
  const reference = googleCostReference(bytes);
  return {
    ...payload,
    // Null means unavailable, NOT the current worker's state:null (never inspected).
    quotation: payload.quotation ?? null,
    pinnedRateCards: payload.pinnedRateCards ?? [],
    paymentSessions: payload.paymentSessions ?? [],
    separateBackup: {
      activeOrder: payload.separateBackup?.activeOrder ?? null,
      orders: payload.separateBackup?.orders ?? [],
      preview: payload.separateBackup?.preview ?? null,
      downloadQuota: payload.separateBackup?.downloadQuota ?? null,
      downloadRequests: payload.separateBackup?.downloadRequests ?? [],
    },
    separateBackupPaymentSessions: payload.separateBackupPaymentSessions ?? [],
    quotes: payload.quotes.map(quote),
    activeQuote: payload.activeQuote ? quote(payload.activeQuote) : null,
    latestIssuedQuote: payload.latestIssuedQuote ? quote(payload.latestIssuedQuote) : null,
    googleReference: {
      sourceKind: referenceQuote ? "quote" : "ledger", bytes, amountIdr: amount,
      monthlyIdr: reference.monthlyIdr, tierLabel: reference.label,
      breakevenMonths: breakevenMonths(amount, reference.monthlyIdr), label: GOOGLE_COST_LABEL,
    },
  };
}

/** Shared by the rendered panel and contract tests; never reprice historical rows. */
export function billingPanelView(panel: BillingPanel) {
  const payableQuote = panel.activeQuote?.status === "issued" && panel.activeQuote.issuedAt !== null
    ? panel.activeQuote : null;
  const visibleQuotes = panel.quotes.filter((q) => q.status !== "draft" && q.issuedAt !== null);
  const published = [...visibleQuotes, panel.activeQuote, panel.latestIssuedQuote]
    .filter((q): q is QuoteRow => q !== null && q.status !== "draft" && q.issuedAt !== null);
  const pinnedCards = new Map(panel.pinnedRateCards.map((card) => [card.version, card]));
  // Old workers return the current card. It is safe only if its immutable version
  // matches the displayed quote; never use unrelated current prices as a fallback.
  if (published.some((q) => q.rateCardVersion === panel.rateCard.version) && !pinnedCards.has(panel.rateCard.version)) {
    pinnedCards.set(panel.rateCard.version, panel.rateCard);
  }
  return {
    payableQuote,
    visibleQuotes,
    pinnedCards,
    currentRateCard: published.length === 0 ? panel.rateCard : null,
  };
}

/** Exact decimal GB, down to a byte; frozen quantities must not round to zero. */
export function formatBytesGb(bytes: number): string {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return "—";
  const value = BigInt(bytes);
  const scale = BigInt(BYTES_PER_GB);
  const fraction = (value % scale).toString().padStart(9, "0").replace(/0+$/, "");
  return `${value / scale}${fraction ? `.${fraction}` : ""} GB`;
}
