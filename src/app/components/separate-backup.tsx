/**
 * Admin separate backup management UI: archive completion ("Mark archived"),
 * download quota & extra download credits, temporary HTTPS download link
 * fulfillment/update/revocation, and request cancellation.
 */

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  api,
  type AdminSeparateBackupDownloadRequestDTO,
  type AdminSeparateBackupPanelDTO,
  type SeparateBackupDownloadQuotaDTO,
  type SeparateBackupOrderDTO,
} from "../api";
import { useI18n } from "../i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function msg(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

function formatAdminStamp(value: string | null | undefined, localeTag: string): string | null {
  if (!value) return null;
  const iso = /^\d{4}-\d{2}-\d{2} /.test(value) ? `${value.replace(" ", "T")}Z` : value;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString(localeTag);
}

/** Dedicated dialog for managing a source's separate backup archive & download links. */
export function SeparateBackupDialog({
  sourceId,
  title,
  onClose,
  onChanged,
}: {
  sourceId: number;
  title: string;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const { t, localeTag } = useI18n();
  const sb = t.admin.billing.separateBackup;
  const [data, setData] = useState<AdminSeparateBackupPanelDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);
  const fallbackErrorRef = useRef(t.common.somethingWentWrong);
  fallbackErrorRef.current = t.common.somethingWentWrong;

  const load = useCallback(() => {
    api
      .separateBackupPanel(sourceId)
      .then((next) => {
        setData(next);
        setError(null);
      })
      .catch((e) => setError(msg(e, fallbackErrorRef.current)));
  }, [sourceId]);

  useEffect(load, [load]);

  const activeOrder = data?.activeOrder ?? null;

  async function markArchived() {
    if (!activeOrder || completing) return;
    setCompleting(true);
    setError(null);
    try {
      await api.completeSeparateBackup(activeOrder.id);
      load();
      onChanged?.();
    } catch (err) {
      setError(msg(err, t.common.somethingWentWrong));
    } finally {
      setCompleting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} className="sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{sb.dialogTitle(title)}</DialogTitle>
      </DialogHeader>

      {data === null && !error && (
        <p className="text-sm text-muted-foreground">{t.common.loading}</p>
      )}
      <FieldError>{error}</FieldError>

      {data && !activeOrder && (
        <p className="text-sm text-muted-foreground">{sb.noActiveOrder}</p>
      )}

      {data && activeOrder && (
        <div className="space-y-4">
          <div className="space-y-2 rounded-lg border border-border p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <p className="font-medium uppercase tracking-wide text-muted-foreground">
                {sb.sectionHeading}
              </p>
              <Badge variant={activeOrder.status === "completed" ? "default" : "secondary"}>
                {activeOrder.status === "completed" ? sb.statusCompleted : sb.statusPaid}
              </Badge>
            </div>

            {activeOrder.paidAt && (
              <p className="text-muted-foreground">
                {sb.paidAt(formatAdminStamp(activeOrder.paidAt, localeTag) ?? activeOrder.paidAt)}
                {activeOrder.paymentNote ? ` · ${activeOrder.paymentNote}` : ""}
              </p>
            )}

            {activeOrder.completedAt && (
              <p className="text-muted-foreground">
                {sb.completedAt(
                  formatAdminStamp(activeOrder.completedAt, localeTag) ?? activeOrder.completedAt,
                )}
              </p>
            )}

            {activeOrder.status === "paid" && (
              <div className="space-y-2 pt-1">
                <p className="text-muted-foreground">{sb.archivePendingHint}</p>
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={completing}
                  onClick={() => void markArchived()}
                >
                  {completing ? sb.markingCompleted : sb.markCompleted}
                </Button>
              </div>
            )}

            <SeparateBackupDownloadsAdminSection
              order={activeOrder}
              quota={data.downloadQuota}
              requests={data.downloadRequests}
              onUpdated={() => {
                load();
                onChanged?.();
              }}
              onError={setError}
            />
          </div>
        </div>
      )}
    </Dialog>
  );
}

function SeparateBackupDownloadsAdminSection({
  order,
  quota,
  requests,
  onUpdated,
  onError,
}: {
  order: SeparateBackupOrderDTO;
  quota: SeparateBackupDownloadQuotaDTO | null;
  requests: AdminSeparateBackupDownloadRequestDTO[];
  onUpdated: () => void;
  onError: (message: string | null) => void;
}) {
  const { t, localeTag } = useI18n();
  const sb = t.admin.billing.separateBackup;
  const orderRequests = requests.filter((r) => r.orderRowId === order.id);
  const active =
    orderRequests.find((r) => r.status === "requested" || r.status === "ready") ?? null;
  const history = orderRequests.filter((r) => r.id !== active?.id);

  const [granting, setGranting] = useState(false);
  const [editingReady, setEditingReady] = useState(false);
  const [downloadUrl, setDownloadUrl] = useState(active?.downloadUrl ?? "");
  const [ttlDays, setTtlDays] = useState("7");
  const [operatorNote, setOperatorNote] = useState(active?.operatorNote ?? "");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  useEffect(() => {
    setDownloadUrl(active?.downloadUrl ?? "");
    setOperatorNote(active?.operatorNote ?? "");
    setEditingReady(false);
  }, [active?.id, active?.downloadUrl, active?.operatorNote]);

  async function grantCredit() {
    if (granting) return;
    setGranting(true);
    onError(null);
    try {
      await api.grantSeparateBackupDownloadCredit(order.id, 1);
      onUpdated();
    } catch (err) {
      onError(msg(err, t.common.somethingWentWrong));
    } finally {
      setGranting(false);
    }
  }

  async function submitFulfill(e: FormEvent) {
    e.preventDefault();
    if (!active || busyAction) return;
    const days = Number(ttlDays);
    if (!Number.isInteger(days) || days < 1 || days > 30) {
      onError(sb.fulfillTtlInvalid);
      return;
    }
    setBusyAction("fulfill");
    onError(null);
    try {
      await api.fulfillSeparateBackupDownload(active.id, {
        download_url: downloadUrl.trim(),
        expires_in_days: days,
        note: operatorNote.trim() || undefined,
      });
      setEditingReady(false);
      onUpdated();
    } catch (err) {
      onError(msg(err, t.common.somethingWentWrong));
    } finally {
      setBusyAction(null);
    }
  }

  async function cancelActive() {
    if (!active || busyAction) return;
    setBusyAction("cancel");
    onError(null);
    try {
      await api.cancelSeparateBackupDownload(active.id);
      onUpdated();
    } catch (err) {
      onError(msg(err, t.common.somethingWentWrong));
    } finally {
      setBusyAction(null);
    }
  }

  async function revokeActive() {
    if (!active || busyAction) return;
    setBusyAction("expire");
    onError(null);
    try {
      await api.expireSeparateBackupDownload(active.id);
      onUpdated();
    } catch (err) {
      onError(msg(err, t.common.somethingWentWrong));
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div className="mt-2 space-y-2 border-t border-border/60 pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            {sb.downloadsHeading}
          </p>
          {quota && (
            <p className="text-xs text-muted-foreground">
              {sb.quotaSummary(
                quota.usedInWindow,
                quota.maxPerWindow,
                quota.windowDays,
                quota.extraDownloadCredits,
              )}
            </p>
          )}
          {quota?.nextAvailableAt && (
            <p className="text-[11px] text-muted-foreground/80">
              {sb.quotaNextReset(
                formatAdminStamp(quota.nextAvailableAt, localeTag) ?? quota.nextAvailableAt,
              )}
            </p>
          )}
        </div>
        <Button size="xs" variant="outline" disabled={granting} onClick={() => void grantCredit()}>
          {granting ? sb.grantingCredit : sb.grantCreditButton}
        </Button>
      </div>

      {active && (
        <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Badge variant={active.status === "ready" ? "default" : "secondary"}>
                {sb.downloadStatuses[active.status]}
              </Badge>
              {active.usedBonusCredit && (
                <Badge variant="outline" className="text-[10px]">
                  {sb.usedBonusCreditBadge}
                </Badge>
              )}
            </div>
            <span className="text-[11px] text-muted-foreground">
              {formatAdminStamp(active.createdAt, localeTag) ?? active.createdAt}
            </span>
          </div>

          {active.customerNote && (
            <p className="text-xs text-foreground/85">
              <span className="font-medium">{sb.customerNotePrefix}</span> {active.customerNote}
            </p>
          )}

          {active.status === "ready" && !editingReady && (
            <div className="space-y-1 text-xs">
              {active.downloadUrl && (
                <a
                  href={active.downloadUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block break-all text-primary underline underline-offset-2"
                >
                  {active.downloadUrl}
                </a>
              )}
              {active.expiresAt && (
                <p className="text-muted-foreground">
                  {sb.expiresAtLabel(
                    formatAdminStamp(active.expiresAt, localeTag) ?? active.expiresAt,
                  )}
                </p>
              )}
              <p className="text-muted-foreground">
                {sb.downloadCountLabel(
                  active.downloadCount,
                  formatAdminStamp(active.lastDownloadedAt, localeTag),
                )}
              </p>
              {active.operatorNote && (
                <p className="text-muted-foreground">
                  <span className="font-medium">{sb.operatorNotePrefix}</span> {active.operatorNote}
                </p>
              )}
              <div className="flex flex-wrap gap-1.5 pt-1">
                <Button size="xs" variant="outline" onClick={() => setEditingReady(true)}>
                  {sb.updateLinkButton}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  className="text-destructive hover:text-destructive"
                  disabled={busyAction !== null}
                  onClick={() => void revokeActive()}
                >
                  {sb.revokeLinkButton}
                </Button>
              </div>
            </div>
          )}

          {(active.status === "requested" || editingReady) && (
            <form onSubmit={submitFulfill} className="space-y-2 pt-1">
              <Field>
                <Label htmlFor={`sb-fulfill-url-${active.id}`} className="text-xs">
                  {sb.fulfillUrlLabel}
                </Label>
                <Input
                  id={`sb-fulfill-url-${active.id}`}
                  type="url"
                  required
                  value={downloadUrl}
                  onChange={(e) => setDownloadUrl(e.target.value)}
                  placeholder="https://..."
                />
              </Field>
              <div className="grid grid-cols-3 gap-2">
                <Field>
                  <Label htmlFor={`sb-fulfill-ttl-${active.id}`} className="text-xs">
                    {sb.fulfillTtlLabel}
                  </Label>
                  <Input
                    id={`sb-fulfill-ttl-${active.id}`}
                    type="number"
                    min={1}
                    max={30}
                    required
                    value={ttlDays}
                    onChange={(e) => setTtlDays(e.target.value)}
                  />
                </Field>
                <div className="col-span-2">
                  <Field>
                    <Label htmlFor={`sb-fulfill-note-${active.id}`} className="text-xs">
                      {sb.fulfillNoteLabel}
                    </Label>
                    <Input
                      id={`sb-fulfill-note-${active.id}`}
                      type="text"
                      maxLength={500}
                      value={operatorNote}
                      onChange={(e) => setOperatorNote(e.target.value)}
                      placeholder={sb.fulfillNotePlaceholder}
                    />
                  </Field>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button type="submit" size="xs" disabled={busyAction !== null}>
                  {busyAction === "fulfill" ? sb.fulfillingButton : sb.fulfillButton}
                </Button>
                {active.status === "requested" ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    disabled={busyAction !== null}
                    onClick={() => void cancelActive()}
                  >
                    {sb.cancelRequestButton}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setEditingReady(false)}
                  >
                    {t.common.cancel}
                  </Button>
                )}
              </div>
            </form>
          )}
        </div>
      )}

      {!active && history.length === 0 && (
        <p className="text-xs text-muted-foreground">{sb.noDownloadRequests}</p>
      )}

      {history.length > 0 && (
        <ul className="space-y-1">
          {history.slice(0, 5).map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/60 px-2 py-1 text-[11px] text-muted-foreground"
            >
              <span>
                {formatAdminStamp(r.createdAt, localeTag) ?? r.createdAt}
                {r.downloadCount > 0 ? ` · ${sb.downloadCountLabel(r.downloadCount, null)}` : ""}
              </span>
              <div className="flex items-center gap-1">
                {r.usedBonusCredit && (
                  <Badge variant="outline" className="text-[10px]">
                    {sb.usedBonusCreditBadge}
                  </Badge>
                )}
                <Badge variant="outline" className="text-[10px]">
                  {sb.downloadStatuses[r.status]}
                </Badge>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
