/**
 * Admin billing & inspection UI (add-billing-and-metering): per-source
 * inspection controls + progress, quote panel with payment recording,
 * needs_review resolutions, rate card editor, and the pause-flag banner.
 * Built on the shared shadcn/ui components (Dialog, Field, Input, Button,
 * NativeSelect, Badge) per the change's UI requirements.
 */

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  api,
  type AdvanceResult,
  type BillingPanel,
  type InspectionStatus,
  type QuoteRow,
  type RateCard,
  type ReviewEntry,
} from "../api";
import { isDriveFolderUrl } from "../../billing/drive-url";
import { billingPanelView, formatBytesGb } from "../billing-panel";
import { useI18n } from "../i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, NativeSelect } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  IconAlertTriangle,
  IconPlayerPause,
  IconRefresh,
  IconPlayerPlay,
  IconCircleCheck,
} from "@tabler/icons-react";

export function formatIdr(amount: number | null): string {
  return amount === null ? "—" : `Rp ${amount.toLocaleString("id-ID")}`;
}


/** SQLite stamps are UTC, even in a browser running in another time zone. */
function QuoteIssueTime({ issuedAt }: { issuedAt: string | null }) {
  const { t, localeTag } = useI18n();
  if (!issuedAt) return null;
  const iso = /^\d{4}-\d{2}-\d{2} /.test(issuedAt)
    ? `${issuedAt.replace(" ", "T")}Z`
    : issuedAt;
  return (
    <time dateTime={iso}>
      {t.admin.billing.issuedAt(new Date(iso).toLocaleString(localeTag))}
    </time>
  );
}

/**
 * True when the stored component breakdown matches the total. Legacy
 * (pre-v2) quote rows default to 0/0/0 components while carrying a
 * non-zero amount — their breakdown would read "Fee Rp 0 + Items Rp 0 +
 * Bytes Rp 0" against the real total, so the UI hides it for those rows.
 */
function hasBreakdown(q: {
  amountIdr: number;
  fixedFeeIdr: number;
  itemsIdr: number;
  bytesIdr: number;
}): boolean {
  return q.fixedFeeIdr + q.itemsIdr + q.bytesIdr === q.amountIdr;
}

function msg(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

/** Spec constants rendered read-only in the editor (never editable knobs). */
const RESOLUTION_MULTIPLIERS = "×1 (≤720) / ×1.5 (721–2159) / ×2 (≥2160)";

const QUOTE_BADGE_VARIANT: Record<string, "default" | "secondary" | "outline" | "ghost"> = {
  issued: "secondary",
  paid: "default",
  void: "ghost",
  stale: "outline",
};

function PinnedRateCard({ card, version, current = false }: {
  card: Omit<RateCard, "version" | "createdAt">; version: number; current?: boolean;
}) {
  const { t } = useI18n();
  const b = t.admin.billing;
  const is4 = typeof card.photoBucket4Idr === "number";
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      <p className="font-medium">
        {current ? b.currentRateCard : b.pinnedRateCard} {b.rateCardVersion(version)}
        {current && b.forwardLookingBasis}
      </p>
      {is4 ? (
        <p>
          {b.photosLine4(
            [card.photoBucket1Idr, card.photoBucket2Idr, card.photoBucket3Idr, card.photoBucket4Idr!]
              .map(formatIdr)
              .join(" / "),
          )}
        </p>
      ) : (
        <>
          <p>
            {b.photosLine3(
              [card.photoBucket1Idr, card.photoBucket2Idr, card.photoBucket3Idr]
                .map(formatIdr)
                .join(" / "),
            )}
          </p>
          <p>
            {b.bytesLine(
              card.bytesFreeGb ?? 0,
              card.bytesBracket1Gb ?? 30,
              card.bytesBracket2Gb ?? 100,
              card.bytesBracket3Gb ?? 400,
              [card.bytesRate1Idr, card.bytesRate2Idr, card.bytesRate3Idr, card.bytesRate4Idr]
                .map((r) => formatIdr(r ?? 0))
                .join(" / "),
            )}
          </p>
          <p>{b.fixedFeeLine(formatIdr(card.fixedJobFeeIdr ?? 0))}</p>
        </>
      )}
      <p>{b.videoLine(formatIdr(card.videoPerMinuteIdr), RESOLUTION_MULTIPLIERS)}</p>
      <p>
        {card.videoCeilingPerGbIdr === 0
          ? b.videoCeilingDisabled
          : b.videoCeilingValue(formatIdr(card.videoCeilingPerGbIdr))}
      </p>
    </div>
  );
}

function FrozenQuoteDetail({ quote, pinnedCard }: { quote: QuoteRow; pinnedCard?: RateCard }) {
  const { t } = useI18n();
  const b = t.admin.billing;
  const detail = quote.itemBreakdown;
  const card = detail?.v === 2
    ? detail.rateCard
    : pinnedCard?.version === quote.rateCardVersion ? pinnedCard : null;
  if (!detail && !card) return null;
  const p = detail?.photos ?? [];
  return (
    <div className="mt-1 space-y-1 text-xs text-muted-foreground">
      {detail && (
        <>
          <p>
            {p.length === 4
              ? b.frozenPhotos4(p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 0)
              : b.frozenPhotos3(p[0] ?? 0, p[1] ?? 0, p[2] ?? 0)}
          </p>
          <p>
            {b.frozenVideos(
              detail.videos[0],
              detail.videoMinutes[0],
              detail.videos[1],
              detail.videoMinutes[1],
              detail.videos[2],
              detail.videoMinutes[2],
            )}
          </p>
          {detail.videoCeilingBound > 0 && <p>{b.videoCeilingBound(detail.videoCeilingBound)}</p>}
          {detail.bytesBrackets && detail.bytesBrackets.some((br) => br > 0) && (
            <p>{b.bytesPerBracket(detail.bytesBrackets.map(formatBytesGb).join(" / "))}</p>
          )}
          {detail.v === 1 && <p>{b.legacyBreakdownNote}</p>}
          {detail.v === 2 && (
            <>
              <p>{b.roundedVideoCharges(detail.videoDurationIdr.map(formatIdr).join(" / "))}</p>
              <p>{b.afterCeilingVideoCharges(detail.videoChargedIdr.map(formatIdr).join(" / "))}</p>
            </>
          )}
        </>
      )}
      {card && <PinnedRateCard card={card} version={quote.rateCardVersion} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Inspection controls + progress (task 1.9)
// ---------------------------------------------------------------------------

/**
 * Inspect/Continue/Retry + state and progress summary. The action is only
 * rendered for source links whose URL parses as a Drive folder (hidden for
 * non-Drive URLs per spec).
 */
export function InspectionControls({
  sourceId,
  url,
  onChanged,
}: {
  sourceId: number;
  url: string;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const b = t.admin.billing;
  const [status, setStatus] = useState<InspectionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .inspectionStatus(sourceId)
      .then(setStatus)
      .catch(() => {});
  }, [sourceId]);

  useEffect(load, [load]);

  if (!isDriveFolderUrl(url)) return null; // hidden for non-Drive URLs

  async function advance(fn: () => Promise<AdvanceResult>) {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      const r = await fn();
      setNote(r.outcome === "completed" ? b.inspectionComplete : r.message);
    } catch (e) {
      setNote(msg(e, t.common.somethingWentWrong));
    } finally {
      setBusy(false);
      load();
      onChanged();
    }
  }

  const state = status?.inspectionState;
  return (
    <div className="mt-1 space-y-1" data-testid="inspection-controls">
      <div className="flex flex-wrap items-center gap-1">
        {state === "running" ? (
          <Button
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => advance(() => api.continueInspection(sourceId))}
          >
            <IconRefresh data-icon="inline-start" /> {b.continue}
          </Button>
        ) : state === "failed" ? (
          <Button
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => advance(() => api.retryInspection(sourceId))}
          >
            <IconPlayerPlay data-icon="inline-start" /> {t.common.retry}
          </Button>
        ) : (
          <Button
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => advance(() => api.inspectSource(sourceId))}
          >
            <IconPlayerPlay data-icon="inline-start" /> {b.inspect}
          </Button>
        )}
        {status && state && (
          <Badge
            variant={state === "failed" ? "outline" : "secondary"}
            className={state === "failed" ? "text-destructive border-destructive/40" : undefined}
          >
            {state === "failed"
              ? b.inspectionFailed
              : state === "running"
                ? b.inspecting
                : b.inspected}
          </Badge>
        )}
      </div>
      {status?.failedReason && <p className="text-xs text-destructive">{status.failedReason}</p>}
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {status && (
        <p className="text-xs text-muted-foreground/80">
          {b.meteredStats(
            status.metered,
            status.pending,
            status.needs_review,
            status.foldersWalked,
            status.lastCompletedInspectionAt,
          )}
        </p>
      )}
    </div>
  );
}

/** Global pause banner (KV flag). Dismissible by clearing the pause. */
export function InspectionPauseBanner() {
  const { t } = useI18n();
  const b = t.admin.billing;
  const [paused, setPaused] = useState<{ paused: boolean; reason: string | null }>({
    paused: false,
    reason: null,
  });
  const [busy, setBusy] = useState(false);
  const load = () => {
    void api
      .inspectionPause()
      .then(setPaused)
      .catch(() => {});
  };
  useEffect(load, []);
  if (!paused.paused) return null;
  return (
    <div
      className="flex items-start justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-4"
      role="alert"
    >
      <div className="flex items-start gap-2">
        <IconPlayerPause className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div>
          <p className="text-sm font-medium text-destructive">{b.inspectionPaused}</p>
          <p className="text-xs text-destructive/80">
            {paused.reason ?? b.inspectionPausedDefaultReason}
          </p>
        </div>
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await api.clearInspectionPause();
            await load();
          } finally {
            setBusy(false);
          }
        }}
      >
        {b.clearPause}
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Per-source billing panel: quote lifecycle + payment + review (tasks 3.6, 1.8)
// ---------------------------------------------------------------------------

export function BillingPanelDialog({
  sourceId,
  title,
  onClose,
}: {
  sourceId: number;
  title: string;
  onClose: () => void;
}) {
  const { t, localeTag } = useI18n();
  const b = t.admin.billing;
  const [panel, setPanel] = useState<BillingPanel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [review, setReview] = useState<ReviewEntry[] | null>(null);
  const [showReview, setShowReview] = useState(false);
  const fallbackErrorRef = useRef(t.common.somethingWentWrong);
  fallbackErrorRef.current = t.common.somethingWentWrong;

  const load = useCallback(() => {
    api
      .billingPanel(sourceId)
      .then((next) => { setPanel(next); setError(null); })
      .catch((e) => setError(msg(e, fallbackErrorRef.current)));
  }, [sourceId]);
  useEffect(load, [load]);

  useEffect(() => {
    if (showReview)
      api
        .reviewList(sourceId)
        .then((r) => setReview(r.entries))
        .catch((e) => setError(msg(e, fallbackErrorRef.current)));
  }, [showReview, sourceId]);

  const view = panel ? billingPanelView(panel) : null;
  const quote = view?.payableQuote ?? null;
  const visibleQuotes = view?.visibleQuotes ?? [];
  const pinnedCards = view?.pinnedCards ?? new Map<number, RateCard>();
  const badgeLabel = (status: string) =>
    b.quoteBadges[status as keyof typeof b.quoteBadges] ?? status;

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="sm:max-w-xl"
    >
      <DialogHeader>
        <DialogTitle>{b.panelTitle(title)}</DialogTitle>
      </DialogHeader>
      {panel === null && !error && (
        <p className="text-sm text-muted-foreground">{t.common.loading}</p>
      )}
      <FieldError>{error}</FieldError>
      {panel && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1">
            {panel.quotation?.state === "settled" && <Badge>{b.settled}</Badge>}
            {panel.source.status === "cancelled" && <Badge variant="outline">{b.cancelled}</Badge>}
          </div>
          {/* Metering summary + Google One tiered reference */}
          <div className="grid grid-cols-3 gap-2 rounded-lg bg-muted/40 p-3 text-center text-xs">
            <div>
              <p className="text-base font-semibold text-foreground">{panel.ledger.photos}</p>
              <p className="text-muted-foreground">{b.statPhotos}</p>
            </div>
            <div>
              <p className="text-base font-semibold text-foreground">{panel.ledger.videos}</p>
              <p className="text-muted-foreground">{b.statVideos}</p>
            </div>
            <div>
              <p className="text-base font-semibold text-foreground">
                {formatBytesGb(panel.ledger.bytes)}
              </p>
              <p className="text-muted-foreground">{b.statBillableBytes}</p>
            </div>
          </div>
          <div className="rounded-lg bg-muted/40 p-3 text-xs">
            <p className="text-foreground">
              <span className="font-semibold">{panel.googleReference.tierLabel}</span>{" · "}
              {formatIdr(panel.googleReference.monthlyIdr)}
              {b.googleMoSuffix} (
              {panel.googleReference.monthlyIdr === 0
                ? b.googlePerMonthFree
                : b.googlePerMonthPaid}
              )
              {panel.googleReference.sourceKind === "quote" &&
                panel.googleReference.amountIdr !== null && (
                  <>{b.vsOneTimePrice(formatIdr(panel.googleReference.amountIdr))}</>
                )}
            </p>
            {panel.googleReference.breakevenMonths !== null && (
              <p className="mt-0.5 text-muted-foreground">
                {b.breakevenMonths(panel.googleReference.breakevenMonths)}
              </p>
            )}
            <p className="mt-0.5 text-muted-foreground/80">{b.googleCostLabel}</p>
          </div>
          {panel.warnings.needsReview + panel.warnings.excluded > 0 && (
            <p className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-500">
              <IconAlertTriangle className="size-3.5" />
              {b.excludedFromQuoteWarning(panel.warnings.needsReview + panel.warnings.excluded)}
            </p>
          )}
          {panel.warnings.pending > 0 && (
            <p className="text-xs text-muted-foreground">
              {b.pendingMetadataNote(panel.warnings.pending, Boolean(panel.quotation))}
            </p>
          )}
          {panel.quotation && panel.quotation.unresolvedAtIssue !== null && panel.quotation.unresolvedAtIssue > 0 && (
            <p className="text-xs text-amber-600 dark:text-amber-500">
              {b.unresolvedAtIssueWarning(panel.quotation.unresolvedAtIssue)}
            </p>
          )}

          {/* Derived quotation state (automatic quotation) */}
          {panel.quotation?.state === "holding" && (
            <div className="rounded-lg border border-dashed border-border p-3 text-xs">
              <p className="font-medium text-foreground">{b.holdingHeading}</p>
              <p className="mt-0.5 text-muted-foreground">
                {b.holdingDetail(
                  panel.ledger.pending,
                  panel.quotation.holdBound !== null
                    ? new Date(panel.quotation.holdBound).toLocaleString(localeTag)
                    : null,
                )}
              </p>
            </div>
          )}
          {panel.quotation?.state === "awaiting_updated_quote" && (
            <p className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-500">
              <IconRefresh className="size-3.5" /> {b.awaitingUpdatedQuote}
            </p>
          )}

          {/* Read-only issued amount and settlement action */}
          {quote ? (
            <div className="rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-medium text-foreground">
                    {formatIdr(quote.amountIdr)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {hasBreakdown(quote) && (
                      <>
                        {quote.fixedFeeIdr > 0 && (
                          <>
                            {b.feeLabel} {formatIdr(quote.fixedFeeIdr)} +{" "}
                          </>
                        )}
                        {b.itemsLabel} {formatIdr(quote.itemsIdr)}
                        {quote.bytesIdr > 0 ? ` + ${b.bytesLabel} ${formatIdr(quote.bytesIdr)}` : ""} ·{" "}
                      </>
                    )}
                    {b.quoteSummaryCounts(quote.photoCount, quote.videoCount, quote.rateCardVersion)}
                  </p>
                  <p className="text-xs text-muted-foreground"><QuoteIssueTime issuedAt={quote.issuedAt} /></p>
                </div>
                <Badge variant={QUOTE_BADGE_VARIANT[quote.status]}>{badgeLabel(quote.status)}</Badge>
              </div>
              <FrozenQuoteDetail quote={quote} pinnedCard={pinnedCards.get(quote.rateCardVersion)} />
              <div className="mt-2 flex flex-wrap gap-1">
                {quote.status === "issued" && (
                  <Button size="xs" variant="secondary" onClick={() => setPaying(true)}>
                    {b.recordPayment}
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {panel.source.status === "cancelled"
                ? b.emptyCancelled
                : panel.quotation?.state === "settled"
                  ? b.emptySettled
                  : panel.quotation?.state === "awaiting_quote"
                    ? b.emptyAwaitingQuote
                    : panel.quotation?.state === "nothing_to_bill"
                      ? b.emptyNothingToBill
                      : panel.quotation?.state === null
                        ? b.emptyNotInspected
                        : visibleQuotes.length > 0
                          ? b.emptySuperseded
                          : b.emptyNone}
            </p>
          )}
          {panel.quotation === null && (
            <p className="text-xs text-muted-foreground">{b.quotationUnavailable}</p>
          )}
          {view?.currentRateCard && (
            <div className="rounded-lg border border-border p-3">
              <PinnedRateCard card={view.currentRateCard} version={view.currentRateCard.version} current />
            </div>
          )}
          {panel.source.billingUnsettled && (
            <p className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-500">
              <IconAlertTriangle className="size-3.5" /> {b.billingUnsettledWarning}
            </p>
          )}

          {/* Quote history */}
          {visibleQuotes.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {b.quoteHistory}
              </p>
              <ul className="space-y-1">
                {visibleQuotes.map((q) => (
                  <li key={q.id} className="rounded border border-border/60 px-2 py-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-foreground">
                        {formatIdr(q.amountIdr)}{" "}
                        {hasBreakdown(q) && (
                          <span className="text-muted-foreground">
                            ({q.fixedFeeIdr > 0 && <>{b.historyFee} {formatIdr(q.fixedFeeIdr)} · </>}
                            {b.historyItems} {formatIdr(q.itemsIdr)}
                            {q.bytesIdr > 0 && <> · {b.historyBytes} {formatIdr(q.bytesIdr)}</>}){" "}
                          </span>
                        )}
                        <span className="text-muted-foreground">v{q.rateCardVersion}</span>
                      </span>
                      <Badge variant={QUOTE_BADGE_VARIANT[q.status]}>{badgeLabel(q.status)}</Badge>
                    </div>
                    <p className="text-muted-foreground"><QuoteIssueTime issuedAt={q.issuedAt} /></p>
                    {(q.itemBreakdown || pinnedCards.has(q.rateCardVersion)) && (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-muted-foreground">
                          {b.pinnedRatesDetail}
                        </summary>
                        <FrozenQuoteDetail quote={q} pinnedCard={pinnedCards.get(q.rateCardVersion)} />
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* needs_review resolution flow */}
          {panel.ledger.needsReview > 0 && (
            <div>
              <Button variant="ghost" size="sm" onClick={() => setShowReview((s) => !s)}>
                {b.toggleReview(showReview, panel.ledger.needsReview)}
              </Button>
              {showReview && review && (
                <ul className="mt-1 space-y-1">
                  {review.map((e) => (
                    <ReviewRow
                      key={e.id}
                      entry={e}
                      onDone={() => {
                        setReview((prev) => (prev ?? []).filter((x) => x.id !== e.id));
                        load();
                      }}
                      onError={setError}
                    />
                  ))}
                  {review.length === 0 && (
                    <li className="text-xs text-muted-foreground">{b.allResolved}</li>
                  )}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
      {paying && quote && (
        <PaymentDialog
          quote={quote}
          onClose={() => setPaying(false)}
          onDone={() => {
            setPaying(false);
            load();
          }}
        />
      )}
    </Dialog>
  );
}

/** Payment dialog: amount is validated to equal the quote (shared `Dialog`). */
function PaymentDialog({
  quote,
  onClose,
  onDone,
}: {
  quote: QuoteRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const b = t.admin.billing;
  const [amount, setAmount] = useState(String(quote.amountIdr));
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const amountIdr = Number(amount.replace(/[.,\s]/g, ""));
    if (!Number.isInteger(amountIdr) || amountIdr < 0) {
      setError(b.paymentInvalidAmount);
      setBusy(false);
      return;
    }
    try {
      await api.recordPayment(quote.id, amountIdr, note || undefined);
      onDone();
    } catch (err) {
      setError(msg(err, t.common.somethingWentWrong));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      aria-describedby={error ? "pay-error" : undefined}
    >
      <DialogHeader>
        <DialogTitle>{b.paymentTitle}</DialogTitle>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        <Field describedById={error ? "pay-error" : undefined} invalid={Boolean(error)}>
          <Label htmlFor="pay-amount">{b.paymentAmountLabel}</Label>
          <Input
            id="pay-amount"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <p className="text-xs text-muted-foreground">
          {b.paymentQuoteTotal} <span className="text-foreground">{formatIdr(quote.amountIdr)}</span>
          {hasBreakdown(quote) ? (
            <>
              {" "}
              — {quote.fixedFeeIdr > 0 && <>{b.paymentFixedFee} {formatIdr(quote.fixedFeeIdr)} + </>}
              {b.paymentItems} {formatIdr(quote.itemsIdr)}
              {quote.bytesIdr > 0 && <> + {b.paymentBytes} {formatIdr(quote.bytesIdr)}</>}
            </>
          ) : null}{" "}
          {b.paymentMethodNote}
        </p>
        <Field>
          <Label htmlFor="pay-note">{b.paymentNoteLabel}</Label>
          <Input
            id="pay-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={b.paymentNotePlaceholder}
          />
        </Field>
        <FieldError id="pay-error">{error}</FieldError>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button type="submit" disabled={busy}>
            {b.recordPayment}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** One needs_review entry with the two enumerated resolutions. */
function ReviewRow({
  entry,
  onDone,
  onError,
}: {
  entry: ReviewEntry;
  onDone: () => void;
  onError: (m: string) => void;
}) {
  const { t } = useI18n();
  const b = t.admin.billing;
  const isMedia = entry.mime.startsWith("image/") || entry.mime.startsWith("video/");
  const [mode, setMode] = useState<"" | "backfill">("");
  const [width, setWidth] = useState("");
  const [height, setHeight] = useState("");
  const [duration, setDuration] = useState("");
  const [busy, setBusy] = useState(false);

  async function resolve(payload: Parameters<typeof api.resolveLedger>[1]) {
    if (busy) return;
    setBusy(true);
    try {
      await api.resolveLedger(entry.id, payload);
      onDone();
    } catch (e) {
      onError(msg(e, t.common.somethingWentWrong));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="space-y-1 rounded border border-border/60 p-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-foreground">
          {entry.file_name} <span className="text-muted-foreground">({entry.mime})</span>
        </span>
        <div className="flex shrink-0 gap-1">
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => resolve({ resolution: "exclude" })}
          >
            {b.exclude}
          </Button>
          {isMedia && (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => setMode((m) => (m === "backfill" ? "" : "backfill"))}
            >
              {b.backfill}
            </Button>
          )}
        </div>
      </div>
      {mode === "backfill" && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            // Backfill refreshes metered_at, so it can invalidate a payable
            // amount (the quote goes stale and re-prices itself) — design D7
            // requires an explicit confirmation before that can happen.
            if (!window.confirm(b.backfillConfirm)) return;
            resolve({
              resolution: "backfill",
              width: Number(width),
              height: Number(height),
              ...(entry.mime.startsWith("video/") ? { duration_ms: Number(duration) } : {}),
            });
          }}
        >
          <Field className="w-20">
            <Label>{b.width}</Label>
            <Input required value={width} onChange={(e) => setWidth(e.target.value)} />
          </Field>
          <Field className="w-20">
            <Label>{b.height}</Label>
            <Input required value={height} onChange={(e) => setHeight(e.target.value)} />
          </Field>
          {entry.mime.startsWith("video/") && (
            <Field className="w-24">
              <Label>{b.ms}</Label>
              <Input required value={duration} onChange={(e) => setDuration(e.target.value)} />
            </Field>
          )}
          <Button size="xs" type="submit" disabled={busy}>
            <IconCircleCheck /> {t.common.save}
          </Button>
        </form>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Rate card editor (task 2.2)
// ---------------------------------------------------------------------------

export function RateCardEditor() {
  const { t } = useI18n();
  const rc = t.admin.billing.rateCard;
  const [cards, setCards] = useState<RateCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [b1, setB1] = useState("");
  const [b2, setB2] = useState("");
  const [b3, setB3] = useState("");
  const [b4, setB4] = useState("");
  const [vmin, setVmin] = useState("");
  const [ceiling, setCeiling] = useState("");
  const [selected, setSelected] = useState("");

  const fallbackErrorRef = useRef(t.common.somethingWentWrong);
  fallbackErrorRef.current = t.common.somethingWentWrong;

  const applyCard = useCallback((c: RateCard) => {
    setB1(String(c.photoBucket1Idr));
    setB2(String(c.photoBucket2Idr));
    setB3(String(c.photoBucket3Idr));
    setB4(typeof c.photoBucket4Idr === "number" ? String(c.photoBucket4Idr) : "");
    setVmin(String(c.videoPerMinuteIdr));
    setCeiling(String(c.videoCeilingPerGbIdr));
  }, []);

  const load = useCallback(() => {
    api
      .rateCards()
      .then((r) => {
        setCards(r.rateCards);
        const cur = r.rateCards[0];
        if (cur) applyCard(cur);
      })
      .catch((e) => setError(msg(e, fallbackErrorRef.current)));
  }, [applyCard]);
  useEffect(load, [load]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const parse = (val: string, name: string) => {
      const n = Number(val);
      if (val.trim() === "" || !Number.isInteger(n) || n < 0) {
        throw new Error(rc.nonNegativeIntError(name));
      }
      return n;
    };
    try {
      await api.createRateCard({
        photo_bucket_1_idr: parse(b1, rc.fieldBucket1Name),
        photo_bucket_2_idr: parse(b2, rc.fieldBucket2Name),
        photo_bucket_3_idr: parse(b3, rc.fieldBucket3Name),
        photo_bucket_4_idr: parse(b4, rc.fieldBucket4Name),
        video_per_minute_idr: parse(vmin, rc.fieldVideoMinName),
        video_ceiling_per_gb_idr: parse(ceiling, rc.fieldCeilingName),
      });
      load();
    } catch (err) {
      setError(msg(err, t.common.somethingWentWrong));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-base font-semibold text-foreground">{rc.heading}</h2>
        <p className="text-xs text-muted-foreground">{rc.description}</p>
      </div>
      {cards && (
        <Field>
          <Label htmlFor="rc-version">{rc.versionToInspect}</Label>
          <NativeSelect
            id="rc-version"
            value={selected}
            onChange={(e) => {
              setSelected(e.target.value);
              const c = cards.find((x) => String(x.version) === e.target.value);
              if (c) applyCard(c);
            }}
          >
            {cards.map((c) => (
              <option key={c.version} value={c.version}>
                v{c.version} — {c.createdAt}
              </option>
            ))}
          </NativeSelect>
        </Field>
      )}
      {(() => {
        const cur = cards?.find((x) => String(x.version) === selected) ?? cards?.[0];
        return cur && typeof cur.photoBucket4Idr !== "number" ? (
          <p className="text-xs text-amber-600 dark:text-amber-500">{rc.legacyCardNote}</p>
        ) : null;
      })()}
      <form onSubmit={submit} className="grid gap-3 rounded-xl border border-border bg-card p-4">
        <div className="grid grid-cols-2 gap-3">
          <Field>
            <Label htmlFor="rc-b1">{rc.labelBucket1}</Label>
            <Input id="rc-b1" required value={b1} onChange={(e) => setB1(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-b2">{rc.labelBucket2}</Label>
            <Input id="rc-b2" required value={b2} onChange={(e) => setB2(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-b3">{rc.labelBucket3}</Label>
            <Input id="rc-b3" required value={b3} onChange={(e) => setB3(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-b4">{rc.labelBucket4}</Label>
            <Input id="rc-b4" required value={b4} onChange={(e) => setB4(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-vmin">{rc.labelVideoMin}</Label>
            <Input id="rc-vmin" required value={vmin} onChange={(e) => setVmin(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-ceiling">{rc.labelCeiling}</Label>
            <Input
              id="rc-ceiling"
              required
              value={ceiling}
              onChange={(e) => setCeiling(e.target.value)}
            />
          </Field>
        </div>
        <p className="text-xs text-muted-foreground">
          {rc.multipliersNote(RESOLUTION_MULTIPLIERS)}
        </p>
        <FieldError>{error}</FieldError>
        <div>
          <Button type="submit" disabled={busy}>
            {rc.saveNewVersion}
          </Button>
        </div>
      </form>
      {cards && cards.length > 1 && (
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {rc.versionHistory}
          </p>
          <ul className="space-y-1">
            {cards.map((c) => (
              <li
                key={c.version}
                className="flex flex-wrap gap-3 rounded border border-border/60 px-2 py-1 text-xs text-muted-foreground"
              >
                <Badge>v{c.version}</Badge>
                {typeof c.photoBucket4Idr === "number" ? (
                  <>
                    <span>≤4MP {formatIdr(c.photoBucket1Idr)}</span>
                    <span>4–14MP {formatIdr(c.photoBucket2Idr)}</span>
                    <span>14–36MP {formatIdr(c.photoBucket3Idr)}</span>
                    <span>&gt;36MP {formatIdr(c.photoBucket4Idr)}</span>
                  </>
                ) : (
                  <>
                    <span>≤12MP {formatIdr(c.photoBucket1Idr)}</span>
                    <span>12–50MP {formatIdr(c.photoBucket2Idr)}</span>
                    <span>&gt;50MP {formatIdr(c.photoBucket3Idr)}</span>
                    {Boolean(c.fixedJobFeeIdr && c.fixedJobFeeIdr > 0) && (
                      <span>
                        {rc.feeShort} {formatIdr(c.fixedJobFeeIdr!)}
                      </span>
                    )}
                  </>
                )}
                <span>
                  {rc.videoMinShort} {formatIdr(c.videoPerMinuteIdr)}
                </span>
                {c.videoCeilingPerGbIdr > 0 ? (
                  <span>
                    {rc.ceilingShort} {formatIdr(c.videoCeilingPerGbIdr)}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
