/** Read-only admin state. Recovery drafts never participate in presentation. */
export type QuotationState =
  | "cancelled"
  | "settled"
  | "issued"
  | "holding"
  | "awaiting_review"
  | "awaiting_updated_quote"
  | "awaiting_quote"
  | "nothing_to_bill";

export function deriveQuotationState(input: {
  sourceStatus: string;
  billingOk: boolean;
  billingUnsettled: boolean;
  hasCompletedInspection: boolean;
  activeIssued: boolean;
  latestStatus: string | null;
  pending: number;
  needsReview?: number;
  billable: number;
}): QuotationState | null {
  if (input.sourceStatus === "cancelled") return "cancelled";
  if (input.billingOk && !input.billingUnsettled) return "settled";
  if (input.activeIssued) return "issued";
  if (input.latestStatus === "stale" ||
      (input.latestStatus === "paid" && input.billingUnsettled)) {
    return "awaiting_updated_quote";
  }
  if (input.pending > 0) return "holding";
  if ((input.needsReview ?? 0) > 0) return "awaiting_review";
  if (input.billable > 0) return "awaiting_quote";
  if (!input.hasCompletedInspection && input.latestStatus === null) return null;
  return "nothing_to_bill";
}
