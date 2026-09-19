/**
 * Admin billing & inspection UI (add-billing-and-metering): per-source
 * inspection controls + progress, quote panel with payment recording,
 * needs_review resolutions, rate card editor, and the pause-flag banner.
 * Built on the shared shadcn/ui components (Dialog, Field, Input, Button,
 * NativeSelect, Badge) per the change's UI requirements.
 */

import { FormEvent, useCallback, useEffect, useState } from "react";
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
  if (!issuedAt) return null;
  const iso = /^\d{4}-\d{2}-\d{2} /.test(issuedAt)
    ? `${issuedAt.replace(" ", "T")}Z`
    : issuedAt;
  return <time dateTime={iso}>Issued {new Date(iso).toLocaleString()}</time>;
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

function msg(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong";
}

/** Spec constants rendered read-only in the editor (never editable knobs). */
const RESOLUTION_MULTIPLIERS = "×1 (≤720) / ×1.5 (721–2159) / ×2 (≥2160)";

const QUOTE_BADGE: Record<
  string,
  { variant: "default" | "secondary" | "outline" | "ghost"; label: string }
> = {
  issued: { variant: "secondary", label: "Issued (unpaid)" },
  paid: { variant: "default", label: "Paid" },
  void: { variant: "ghost", label: "Void" },
  stale: { variant: "outline", label: "Stale" },
};

function PinnedRateCard({ card, version, current = false }: {
  card: Omit<RateCard, "version" | "createdAt">; version: number; current?: boolean;
}) {
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      <p className="font-medium">{current ? "Current" : "Pinned"} rate card v{version}{current && " — forward-looking price basis"}</p>
      <p>Photos ≤12MP / 12–50MP / &gt;50MP: {[card.photoBucket1Idr, card.photoBucket2Idr, card.photoBucket3Idr].map(formatIdr).join(" / ")} each</p>
      <p>Video: {formatIdr(card.videoPerMinuteIdr)}/minute · {RESOLUTION_MULTIPLIERS}</p>
      <p>Video byte ceiling: {card.videoCeilingPerGbIdr === 0 ? "disabled" : `${formatIdr(card.videoCeilingPerGbIdr)}/GB per video`}</p>
      <p>Bytes: first {card.bytesFreeGb} GB free · bracket upper bounds {card.bytesBracket1Gb} / {card.bytesBracket2Gb} / {card.bytesBracket3Gb} GB / ∞</p>
      <p>Bracket rates: {[card.bytesRate1Idr, card.bytesRate2Idr, card.bytesRate3Idr, card.bytesRate4Idr].map(formatIdr).join(" / ")} per GB</p>
      <p>Fixed fee: {formatIdr(card.fixedJobFeeIdr)}</p>
    </div>
  );
}

function FrozenQuoteDetail({ quote, pinnedCard }: { quote: QuoteRow; pinnedCard?: RateCard }) {
  const detail = quote.itemBreakdown;
  const card = detail?.v === 2
    ? detail.rateCard
    : pinnedCard?.version === quote.rateCardVersion ? pinnedCard : null;
  if (!detail && !card) return null;
  return (
    <div className="mt-1 space-y-1 text-xs text-muted-foreground">
      {detail && (
        <>
          <p>Photos: {detail.photos[0]} ≤12MP · {detail.photos[1]} 12–50MP · {detail.photos[2]} &gt;50MP</p>
          <p>Videos: {detail.videos[0]} ≤720p ({detail.videoMinutes[0]} min) · {detail.videos[1]} 721–2159px ({detail.videoMinutes[1]} min) · {detail.videos[2]} ≥2160px ({detail.videoMinutes[2]} min)</p>
          <p>Bytes per bracket: {detail.bytesBrackets.map(formatBytesGb).join(" / ")}{detail.videoCeilingBound > 0 && ` · ${detail.videoCeilingBound} video(s) byte-ceiling bound`}</p>
          {detail.v === 2 ? (
            <>
              <p>Rounded video duration charges: {detail.videoDurationIdr.map(formatIdr).join(" / ")}</p>
              <p>Video charges after per-file ceilings: {detail.videoChargedIdr.map(formatIdr).join(" / ")}</p>
            </>
          ) : (
            <p>Legacy item quantities; per-video rounding and ceiling detail was not recorded.</p>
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
      setNote(r.outcome === "completed" ? "Inspection complete" : r.message);
    } catch (e) {
      setNote(msg(e));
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
            isDisabled={busy}
            onPress={() => advance(() => api.continueInspection(sourceId))}
          >
            <IconRefresh data-icon="inline-start" /> Continue
          </Button>
        ) : state === "failed" ? (
          <Button
            variant="outline"
            size="xs"
            isDisabled={busy}
            onPress={() => advance(() => api.retryInspection(sourceId))}
          >
            <IconPlayerPlay data-icon="inline-start" /> Retry
          </Button>
        ) : (
          <Button
            variant="outline"
            size="xs"
            isDisabled={busy}
            onPress={() => advance(() => api.inspectSource(sourceId))}
          >
            <IconPlayerPlay data-icon="inline-start" /> Inspect
          </Button>
        )}
        {status && state && (
          <Badge
            variant={state === "failed" ? "outline" : "secondary"}
            className={state === "failed" ? "text-destructive border-destructive/40" : undefined}
          >
            {state === "failed"
              ? "Inspection failed"
              : state === "running"
                ? "Inspecting…"
                : "Inspected"}
          </Badge>
        )}
      </div>
      {status?.failedReason && <p className="text-xs text-destructive">{status.failedReason}</p>}
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {status && (
        <p className="text-xs text-muted-foreground/80">
          {status.metered} metered
          {status.pending > 0 && ` · ${status.pending} pending`}
          {status.needs_review > 0 && ` · ${status.needs_review} needs review`}
          {status.foldersWalked > 0 && ` · ${status.foldersWalked} folders walked`}
          {status.lastCompletedInspectionAt && ` · last pass ${status.lastCompletedInspectionAt}`}
        </p>
      )}
    </div>
  );
}

/** Global pause banner (KV flag). Dismissible by clearing the pause. */
export function InspectionPauseBanner() {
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
          <p className="text-sm font-medium text-destructive">Inspection paused</p>
          <p className="text-xs text-destructive/80">
            {paused.reason ??
              "The admin OAuth token was rejected. Rotate the refresh token, then clear the pause flag."}
          </p>
        </div>
      </div>
      <Button
        variant="outline"
        size="sm"
        isDisabled={busy}
        onPress={async () => {
          setBusy(true);
          try {
            await api.clearInspectionPause();
            await load();
          } finally {
            setBusy(false);
          }
        }}
      >
        Clear pause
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
  const [panel, setPanel] = useState<BillingPanel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [review, setReview] = useState<ReviewEntry[] | null>(null);
  const [showReview, setShowReview] = useState(false);

  const load = useCallback(() => {
    api
      .billingPanel(sourceId)
      .then((next) => { setPanel(next); setError(null); })
      .catch((e) => setError(msg(e)));
  }, [sourceId]);
  useEffect(load, [load]);

  useEffect(() => {
    if (showReview)
      api
        .reviewList(sourceId)
        .then((r) => setReview(r.entries))
        .catch((e) => setError(msg(e)));
  }, [showReview, sourceId]);

  const view = panel ? billingPanelView(panel) : null;
  const quote = view?.payableQuote ?? null;
  const visibleQuotes = view?.visibleQuotes ?? [];
  const pinnedCards = view?.pinnedCards ?? new Map<number, RateCard>();
  return (
    <Dialog
      isOpen
      onOpenChange={(o) => !o && onClose()}
      className="sm:max-w-xl"
      aria-describedby={undefined}
    >
      <DialogHeader>
        <DialogTitle>Billing — {title}</DialogTitle>
      </DialogHeader>
      {panel === null && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
      <FieldError>{error}</FieldError>
      {panel && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1">
            {panel.quotation?.state === "settled" && <Badge>Settled</Badge>}
            {panel.source.status === "cancelled" && <Badge variant="outline">Cancelled</Badge>}
          </div>
          {/* Metering summary + Google One tiered reference */}
          <div className="grid grid-cols-3 gap-2 rounded-lg bg-muted/40 p-3 text-center text-xs">
            <div>
              <p className="text-base font-semibold text-foreground">{panel.ledger.photos}</p>
              <p className="text-muted-foreground">photos</p>
            </div>
            <div>
              <p className="text-base font-semibold text-foreground">{panel.ledger.videos}</p>
              <p className="text-muted-foreground">videos</p>
            </div>
            <div>
              <p className="text-base font-semibold text-foreground">
                {formatBytesGb(panel.ledger.bytes)}
              </p>
              <p className="text-muted-foreground">billable bytes</p>
            </div>
          </div>
          <div className="rounded-lg bg-muted/40 p-3 text-xs">
            <p className="text-foreground">
              <span className="font-semibold">{panel.googleReference.tierLabel}</span>{" · "}
              {formatIdr(panel.googleReference.monthlyIdr)}/mo ({panel.googleReference.monthlyIdr === 0 ? "free, Google" : "monthly, Google"})
              {panel.googleReference.sourceKind === "quote" && panel.googleReference.amountIdr !== null && (
                <> vs one-time service price {formatIdr(panel.googleReference.amountIdr)}</>
              )}
            </p>
            {panel.googleReference.breakevenMonths !== null && (
              <p className="mt-0.5 text-muted-foreground">
                ≈ {panel.googleReference.breakevenMonths} months of Google One storage, then free
              </p>
            )}
            <p className="mt-0.5 text-muted-foreground/80">{panel.googleReference.label}</p>
          </div>
          {panel.warnings.needsReview + panel.warnings.excluded > 0 && (
            <p className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-500">
              <IconAlertTriangle className="size-3.5" />
              {panel.warnings.needsReview + panel.warnings.excluded} needs_review/excluded entries
              are excluded from the quote
            </p>
          )}
          {panel.warnings.pending > 0 && (
            <p className="text-xs text-muted-foreground">
              {panel.warnings.pending} entries are pending metadata.
              {panel.quotation && " Automatic polls continue within the polling window."}
            </p>
          )}
          {panel.quotation && panel.quotation.unresolvedAtIssue !== null && panel.quotation.unresolvedAtIssue > 0 && (
            <p className="text-xs text-amber-600 dark:text-amber-500">
              This quote was issued with {panel.quotation.unresolvedAtIssue} unresolved metadata entries.
              Later billable resolutions require an updated quote.
            </p>
          )}

          {/* Derived quotation state (automatic quotation) */}
          {panel.quotation?.state === "holding" && (
            <div className="rounded-lg border border-dashed border-border p-3 text-xs">
              <p className="font-medium text-foreground">
                Being measured — price follows metadata fill-in
              </p>
              <p className="mt-0.5 text-muted-foreground">
                {panel.ledger.pending} {panel.ledger.pending === 1 ? "entry" : "entries"} still
                resolving metadata
                {panel.quotation.holdBound !== null &&
                  ` · hold bound ${new Date(panel.quotation.holdBound).toLocaleString()}`}
              </p>
            </div>
          )}
          {panel.quotation?.state === "awaiting_updated_quote" && (
            <p className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-500">
              <IconRefresh className="size-3.5" /> Ledger changed — updated price to follow. No
              payment is accepted until it arrives.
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
                        {quote.fixedFeeIdr > 0 && <>Fee {formatIdr(quote.fixedFeeIdr)} + </>}
                        Items {formatIdr(quote.itemsIdr)} + Bytes {formatIdr(quote.bytesIdr)} ·
                      </>
                    )}
                    {quote.photoCount} photos · {quote.videoCount} videos · rate card v
                    {quote.rateCardVersion}
                  </p>
                  <p className="text-xs text-muted-foreground"><QuoteIssueTime issuedAt={quote.issuedAt} /></p>
                </div>
                <Badge variant={QUOTE_BADGE[quote.status]?.variant}>
                  {QUOTE_BADGE[quote.status]?.label ?? quote.status}
                </Badge>
              </div>
              <FrozenQuoteDetail quote={quote} pinnedCard={pinnedCards.get(quote.rateCardVersion)} />
              <div className="mt-2 flex flex-wrap gap-1">
                {quote.status === "issued" && (
                  <Button size="xs" variant="secondary" onPress={() => setPaying(true)}>
                    Record payment
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {panel.source.status === "cancelled"
                ? "Cancelled — automatic inspection and quotation are stopped."
                : panel.quotation?.state === "settled"
                  ? "Paid and current — nothing due."
                  : panel.quotation?.state === "awaiting_quote"
                    ? "Billable media measured — awaiting an automatic quote. Cron retries completed sources; complete inspection if a pass is still running."
                    : panel.quotation?.state === "nothing_to_bill"
                      ? "Nothing to bill — no billable media in this source."
                      : panel.quotation?.state === null
                        ? "Inspection has not completed — no price is available yet."
                        : visibleQuotes.length > 0
                          ? "No active quote — see the history below for superseded quotes."
                          : "No active quote yet."}
            </p>
          )}
          {panel.quotation === null && (
            <p className="text-xs text-muted-foreground">
              Automatic quotation status is unavailable from this worker. Recorded quotes and payments remain available.
            </p>
          )}
          {view?.currentRateCard && (
            <div className="rounded-lg border border-border p-3">
              <PinnedRateCard card={view.currentRateCard} version={view.currentRateCard.version} current />
            </div>
          )}
          {panel.source.billingUnsettled && (
            <p className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-500">
              <IconAlertTriangle className="size-3.5" /> Billing unsettled — a new quote/payment is
              required.
            </p>
          )}

          {/* Quote history */}
          {visibleQuotes.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Quote history
              </p>
              <ul className="space-y-1">
                {visibleQuotes.map((q) => (
                  <li key={q.id} className="rounded border border-border/60 px-2 py-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-foreground">
                        {formatIdr(q.amountIdr)}{" "}
                        {hasBreakdown(q) && (
                          <span className="text-muted-foreground">
                            ({q.fixedFeeIdr > 0 && <>fee {formatIdr(q.fixedFeeIdr)} · </>}items{" "}
                            {formatIdr(q.itemsIdr)} · bytes {formatIdr(q.bytesIdr)}){" "}
                          </span>
                        )}
                        <span className="text-muted-foreground">v{q.rateCardVersion}</span>
                      </span>
                      <Badge variant={QUOTE_BADGE[q.status]?.variant}>
                        {QUOTE_BADGE[q.status]?.label ?? q.status}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground"><QuoteIssueTime issuedAt={q.issuedAt} /></p>
                    {(q.itemBreakdown || pinnedCards.has(q.rateCardVersion)) && (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-muted-foreground">Pinned rates and recorded item detail</summary>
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
              <Button variant="ghost" size="sm" onPress={() => setShowReview((s) => !s)}>
                {showReview ? "Hide" : "Review"} {panel.ledger.needsReview} needs-review{" "}
                {panel.ledger.needsReview === 1 ? "entry" : "entries"}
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
                    <li className="text-xs text-muted-foreground">All resolved.</li>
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

/** Payment dialog: amount is validated to equal the quote (React Aria Dialog). */
function PaymentDialog({
  quote,
  onClose,
  onDone,
}: {
  quote: QuoteRow;
  onClose: () => void;
  onDone: () => void;
}) {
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
      setError("Enter a whole IDR amount");
      setBusy(false);
      return;
    }
    try {
      await api.recordPayment(quote.id, amountIdr, note || undefined);
      onDone();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      isOpen
      onOpenChange={(o) => !o && onClose()}
      aria-describedby={error ? "pay-error" : undefined}
    >
      <DialogHeader>
        <DialogTitle>Record payment</DialogTitle>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        <Field describedById={error ? "pay-error" : undefined} invalid={Boolean(error)}>
          <Label htmlFor="pay-amount">Amount (IDR) — must equal the quote</Label>
          <Input
            id="pay-amount"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <p className="text-xs text-muted-foreground">
          Quote total: <span className="text-foreground">{formatIdr(quote.amountIdr)}</span>
          {hasBreakdown(quote) ? (
            <>
              {" "}
              — fixed fee {formatIdr(quote.fixedFeeIdr)} + items {formatIdr(quote.itemsIdr)} + bytes{" "}
              {formatIdr(quote.bytesIdr)}
            </>
          ) : null}{" "}
          (QRIS manual payment, v1)
        </p>
        <Field>
          <Label htmlFor="pay-note">Note (optional)</Label>
          <Input
            id="pay-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="QRIS transfer reference"
          />
        </Field>
        <FieldError id="pay-error">{error}</FieldError>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onPress={onClose}>
            Cancel
          </Button>
          <Button type="submit" isDisabled={busy}>
            Record payment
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
      onError(msg(e));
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
            isDisabled={busy}
            onPress={() => resolve({ resolution: "exclude" })}
          >
            Exclude
          </Button>
          {isMedia && (
            <Button
              size="xs"
              variant="outline"
              isDisabled={busy}
              onPress={() => setMode((m) => (m === "backfill" ? "" : "backfill"))}
            >
              Backfill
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
            if (
              !window.confirm(
                "Backfilling now starts this entry's billing clock and can invalidate the current payable amount (it will be staled and re-priced automatically). Continue?",
              )
            )
              return;
            resolve({
              resolution: "backfill",
              width: Number(width),
              height: Number(height),
              ...(entry.mime.startsWith("video/") ? { duration_ms: Number(duration) } : {}),
            });
          }}
        >
          <Field className="w-20">
            <Label>Width</Label>
            <Input required value={width} onChange={(e) => setWidth(e.target.value)} />
          </Field>
          <Field className="w-20">
            <Label>Height</Label>
            <Input required value={height} onChange={(e) => setHeight(e.target.value)} />
          </Field>
          {entry.mime.startsWith("video/") && (
            <Field className="w-24">
              <Label>ms</Label>
              <Input required value={duration} onChange={(e) => setDuration(e.target.value)} />
            </Field>
          )}
          <Button size="xs" type="submit" isDisabled={busy}>
            <IconCircleCheck /> Save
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
  const [cards, setCards] = useState<RateCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [b1, setB1] = useState("");
  const [b2, setB2] = useState("");
  const [b3, setB3] = useState("");
  const [vmin, setVmin] = useState("");
  const [fee, setFee] = useState("");
  const [ceiling, setCeiling] = useState("");
  const [freeGb, setFreeGb] = useState("");
  const [br1, setBr1] = useState("");
  const [br2, setBr2] = useState("");
  const [br3, setBr3] = useState("");
  const [r1, setR1] = useState("");
  const [r2, setR2] = useState("");
  const [r3, setR3] = useState("");
  const [r4, setR4] = useState("");
  const [selected, setSelected] = useState("");

  const applyCard = useCallback((c: RateCard) => {
    setB1(String(c.photoBucket1Idr));
    setB2(String(c.photoBucket2Idr));
    setB3(String(c.photoBucket3Idr));
    setVmin(String(c.videoPerMinuteIdr));
    setFee(String(c.fixedJobFeeIdr));
    setCeiling(String(c.videoCeilingPerGbIdr));
    setFreeGb(String(c.bytesFreeGb));
    setBr1(String(c.bytesBracket1Gb));
    setBr2(String(c.bytesBracket2Gb));
    setBr3(String(c.bytesBracket3Gb));
    setR1(String(c.bytesRate1Idr));
    setR2(String(c.bytesRate2Idr));
    setR3(String(c.bytesRate3Idr));
    setR4(String(c.bytesRate4Idr));
  }, []);

  const load = useCallback(() => {
    api
      .rateCards()
      .then((r) => {
        setCards(r.rateCards);
        const cur = r.rateCards[0];
        if (cur) applyCard(cur);
      })
      .catch((e) => setError(msg(e)));
  }, [applyCard]);
  useEffect(load, [load]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.createRateCard({
        photo_bucket_1_idr: Number(b1),
        photo_bucket_2_idr: Number(b2),
        photo_bucket_3_idr: Number(b3),
        video_per_minute_idr: Number(vmin),
        fixed_job_fee_idr: Number(fee),
        video_ceiling_per_gb_idr: Number(ceiling),
        bytes_free_gb: Number(freeGb),
        bytes_bracket_1_gb: Number(br1),
        bytes_bracket_2_gb: Number(br2),
        bytes_bracket_3_gb: Number(br3),
        bytes_rate_1_idr: Number(r1),
        bytes_rate_2_idr: Number(r2),
        bytes_rate_3_idr: Number(r3),
        bytes_rate_4_idr: Number(r4),
      });
      load();
    } catch (err) {
      setError(msg(err));
    } finally {
      setBusy(false);
    }
  }

  // A card whose new knobs are all zero is the zero-filled v1 shape: zeros
  // disable the fee/ceiling/bytes components on that version.
  const isZeroed = (c: RateCard) =>
    c.fixedJobFeeIdr === 0 &&
    c.videoCeilingPerGbIdr === 0 &&
    c.bytesFreeGb === 0 &&
    c.bytesRate1Idr === 0 &&
    c.bytesRate2Idr === 0 &&
    c.bytesRate3Idr === 0 &&
    c.bytesRate4Idr === 0;

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-base font-semibold text-foreground">Rate card</h2>
        <p className="text-xs text-muted-foreground">
          Unit prices in whole IDR. Editing creates a new version; previous versions stay read-only
          and quotes pin the version used. Zero disables a knob (fee / video ceiling / bytes
          brackets).
        </p>
      </div>
      {cards && (
        <Field>
          <Label htmlFor="rc-version">Version to inspect</Label>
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
      <form onSubmit={submit} className="grid gap-3 rounded-xl border border-border bg-card p-4">
        <div className="grid grid-cols-2 gap-3">
          <Field>
            <Label htmlFor="rc-fee">Fixed job fee (IDR)</Label>
            <Input id="rc-fee" required value={fee} onChange={(e) => setFee(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-b1">Photos ≤12 MP (IDR)</Label>
            <Input id="rc-b1" required value={b1} onChange={(e) => setB1(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-b2">Photos ≤50 MP (IDR)</Label>
            <Input id="rc-b2" required value={b2} onChange={(e) => setB2(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-b3">Photos &gt;50 MP (IDR)</Label>
            <Input id="rc-b3" required value={b3} onChange={(e) => setB3(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-vmin">Video per minute (IDR)</Label>
            <Input id="rc-vmin" required value={vmin} onChange={(e) => setVmin(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-ceiling">Video ceiling (IDR/GB, 0 = uncapped)</Label>
            <Input
              id="rc-ceiling"
              required
              value={ceiling}
              onChange={(e) => setCeiling(e.target.value)}
            />
          </Field>
          <Field>
            <Label htmlFor="rc-freegb">Free bytes band (GB)</Label>
            <Input
              id="rc-freegb"
              required
              value={freeGb}
              onChange={(e) => setFreeGb(e.target.value)}
            />
          </Field>
          <Field>
            <Label htmlFor="rc-br1">Bracket 1 upper bound (GB)</Label>
            <Input id="rc-br1" required value={br1} onChange={(e) => setBr1(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-br2">Bracket 2 upper bound (GB)</Label>
            <Input id="rc-br2" required value={br2} onChange={(e) => setBr2(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-br3">Bracket 3 upper bound (GB)</Label>
            <Input id="rc-br3" required value={br3} onChange={(e) => setBr3(e.target.value)} />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field>
            <Label htmlFor="rc-r1">Bytes rate 1 (IDR/GB) — (free, b1] GB</Label>
            <Input id="rc-r1" required value={r1} onChange={(e) => setR1(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-r2">Bytes rate 2 (IDR/GB) — (b1, b2] GB</Label>
            <Input id="rc-r2" required value={r2} onChange={(e) => setR2(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-r3">Bytes rate 3 (IDR/GB) — (b2, b3] GB</Label>
            <Input id="rc-r3" required value={r3} onChange={(e) => setR3(e.target.value)} />
          </Field>
          <Field>
            <Label htmlFor="rc-r4">Bytes rate 4 (IDR/GB) — (b3, ∞) GB</Label>
            <Input id="rc-r4" required value={r4} onChange={(e) => setR4(e.target.value)} />
          </Field>
        </div>
        <p className="text-xs text-muted-foreground">
          Bracket upper bounds and rates are editable above; only the video resolution multipliers
          are fixed by spec: {RESOLUTION_MULTIPLIERS}.
        </p>
        <FieldError>{error}</FieldError>
        <div>
          <Button type="submit" isDisabled={busy}>
            Save as new version
          </Button>
        </div>
      </form>
      {cards && cards.length > 1 && (
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Version history (read-only)
          </p>
          <ul className="space-y-1">
            {cards.map((c) => (
              <li
                key={c.version}
                className="flex flex-wrap gap-3 rounded border border-border/60 px-2 py-1 text-xs text-muted-foreground"
              >
                <Badge>v{c.version}</Badge>
                <span>fee {formatIdr(c.fixedJobFeeIdr)}</span>
                <span>≤12MP {formatIdr(c.photoBucket1Idr)}</span>
                <span>≤50MP {formatIdr(c.photoBucket2Idr)}</span>
                <span>&gt;50MP {formatIdr(c.photoBucket3Idr)}</span>
                <span>video/min {formatIdr(c.videoPerMinuteIdr)}</span>
                <span>ceiling/GB {formatIdr(c.videoCeilingPerGbIdr)}</span>
                <span>
                  free {c.bytesFreeGb} GB · b {c.bytesBracket1Gb}/{c.bytesBracket2Gb}/
                  {c.bytesBracket3Gb}
                </span>
                <span>
                  rates {formatIdr(c.bytesRate1Idr)}/{formatIdr(c.bytesRate2Idr)}/
                  {formatIdr(c.bytesRate3Idr)}/{formatIdr(c.bytesRate4Idr)}
                </span>
                {isZeroed(c) && (
                  <span className="text-amber-600 dark:text-amber-500">
                    zeros disable fee/ceiling/bytes on this version
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
