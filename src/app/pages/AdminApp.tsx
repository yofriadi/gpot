import { FormEvent, useEffect, useRef, useState } from "react";
import type {
  AuditEntry,
  LinkRow,
  Me,
  PendingSeparateBackupDownloadDTO,
  SourceStatus,
  UserRow,
} from "../api";
import { api, ApiError } from "../api";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, NativeSelect } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { SignOutButton } from "../components/SignOutButton";
import {
  BillingPanelDialog,
  InspectionControls,
  InspectionPauseBanner,
  RateCardEditor,
  SeparateBackupRateCardEditor,
} from "../components/billing";
import { SeparateBackupDialog } from "../components/separate-backup";
import { useI18n } from "../i18n";

export interface AdminSearchParams {
  status?: SourceStatus;
  customer?: number;
  cancelled?: boolean;
}

interface Props {
  me: Me;
  onLogout: () => void;
  /** URL search params (source of truth for link-list filters). */
  search?: AdminSearchParams;
  onSearchChange?: (next: AdminSearchParams) => void;
}

type Tab = "links" | "users" | "ratecard" | "audit";

const STATUS_FLOW: SourceStatus[] = ["backing_up", "backed_up", "cancelled"];

export function AdminApp({ me, onLogout, search, onSearchChange }: Props) {
  const [tab, setTab] = useState<Tab>("links");
  const { t } = useI18n();

  return (
    // `viewport-fit=cover` is a document-level meta (see `routes/__root.tsx`),
    // so it applies here too — and this page manages no insets of its own. The
    // padding keeps the last audit row and the "Load more links" control off the
    // home indicator. Resolves to 0 where `env()` is 0, so desktop is unchanged.
    <div className="min-h-screen bg-muted/40 pb-[max(4rem,calc(env(safe-area-inset-bottom)+3.5rem))]">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-4">
          <h1 className="text-lg font-semibold text-foreground">{t.admin.headerTitle}</h1>
          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground">{me.name}</span>
            <SignOutButton onDone={onLogout} />
          </div>
        </div>
        <div className="mx-auto flex max-w-5xl gap-1 px-4">
          {(["links", "users", "ratecard", "audit"] as Tab[]).map((tabKey) => (
            <Button
              key={tabKey}
              variant="ghost"
              onClick={() => setTab(tabKey)}
              className={`h-auto rounded-t-lg rounded-b-none px-4 py-2 ${
                tab === tabKey
                  ? "border-b-2 border-foreground text-foreground"
                  : "text-muted-foreground hover:text-foreground/80"
              }`}
            >
              {t.admin.tabs[tabKey]}
            </Button>
          ))}
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">
        <div className="mb-4">
          <InspectionPauseBanner />
        </div>
        {tab === "links" && <LinksTab urlSearch={search} onUrlSearchChange={onSearchChange} />}
        {tab === "users" && <UsersTab />}
        {tab === "ratecard" && (
          <div className="space-y-10">
            <RateCardEditor />
            <hr className="border-border" />
            <SeparateBackupRateCardEditor />
          </div>
        )}
        {tab === "audit" && <AuditTab />}
      </main>
      <div className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-4 z-40">
        <LanguageSwitcher className="bg-background/85 shadow-sm backdrop-blur-md" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

function UsersTab() {
  const { t } = useI18n();
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const fallbackErrorRef = useRef(t.common.somethingWentWrong);
  fallbackErrorRef.current = t.common.somethingWentWrong;

  const load = () =>
    api
      .users()
      .then((r) => setUsers(r.users))
      .catch((e) => setError(msg(e, fallbackErrorRef.current)));

  useEffect(() => {
    load();
  }, []);

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold text-foreground">{t.admin.users.heading}</h2>
        <Button onClick={() => setCreating(true)}>{t.admin.users.addCustomer}</Button>
      </div>
      <FieldError>{error}</FieldError>
      {users === null && !error && (
        <p className="text-sm text-muted-foreground">{t.common.loading}</p>
      )}
      {users !== null && (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-4 py-3">{t.admin.users.colEmail}</th>
                <th className="px-4 py-3">{t.admin.users.colName}</th>
                <th className="px-4 py-3">{t.admin.users.colCreated}</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-b border-border/60 last:border-0">
                  <td className="px-4 py-3 text-foreground">{u.email}</td>
                  <td className="px-4 py-3 text-foreground/80">{u.name}</td>
                  <td className="px-4 py-3 text-muted-foreground">{u.createdAt}</td>
                  <td className="px-4 py-3 text-right">
                    <Button variant="outline" onClick={() => setEditing(u)}>
                      {t.admin.users.editName}
                    </Button>
                  </td>
                </tr>
              ))}
              {users.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-6 text-center text-muted-foreground">
                    {t.admin.users.empty}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {creating && (
        <CreateUserDialog
          onClose={() => setCreating(false)}
          onDone={() => {
            setCreating(false);
            load();
          }}
        />
      )}
      {editing && (
        <EditUserDialog
          user={editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </section>
  );
}

function CreateUserDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.createUser(email, name);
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
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      aria-describedby={error ? "create-user-error" : undefined}
    >
      <DialogHeader>
        <DialogTitle>{t.admin.users.createTitle}</DialogTitle>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        <Field describedById={error ? "create-user-error" : undefined} invalid={Boolean(error)}>
          <Label htmlFor="create-user-email">{t.admin.users.colEmail}</Label>
          <Input
            id="create-user-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field>
          <Label htmlFor="create-user-name">{t.admin.users.colName}</Label>
          <Input
            id="create-user-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <FieldError id="create-user-error">{error}</FieldError>
        <p className="text-xs text-muted-foreground/70">{t.admin.users.emailImmutableNote}</p>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onClose();
            }}
          >
            {t.common.cancel}
          </Button>
          <Button type="submit" disabled={busy}>
            {t.common.create}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function EditUserDialog({
  user,
  onClose,
  onDone,
}: {
  user: UserRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(user.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.updateUser(user.id, name);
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
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      aria-describedby={error ? "edit-user-error" : undefined}
    >
      <DialogHeader>
        <DialogTitle>{t.admin.users.editTitle(user.email)}</DialogTitle>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        <Field describedById={error ? "edit-user-error" : undefined} invalid={Boolean(error)}>
          <Label htmlFor="edit-user-name">{t.admin.users.colName}</Label>
          <Input
            id="edit-user-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <FieldError id="edit-user-error">{error}</FieldError>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onClose();
            }}
          >
            {t.common.cancel}
          </Button>
          <Button type="submit" disabled={busy}>
            {t.common.save}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Links (source-centric: the source link is the source of truth for a backup)
// ---------------------------------------------------------------------------

function LinksTab({
  urlSearch,
  onUrlSearchChange,
}: {
  urlSearch?: AdminSearchParams;
  onUrlSearchChange?: (next: AdminSearchParams) => void;
}) {
  const { t, localeTag } = useI18n();
  const [links, setLinks] = useState<LinkRow[] | null>(null);
  const [nextLinksCursor, setNextLinksCursor] = useState<string | null>(null);
  const [loadingMoreLinks, setLoadingMoreLinks] = useState(false);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Filters live in the URL (validateSearch on /admin): shareable, survive
  // reload/back/forward. Local setters push to the router.
  const statusFilter: "" | SourceStatus = urlSearch?.status ?? "";
  const customerFilter: "" | number = urlSearch?.customer ?? "";
  // Cancelled rows always stay in the list (they retire in place); the
  // status filter is the only way to narrow.
  const includeCancelled = true;

  const setStatusFilter = (v: "" | SourceStatus) =>
    onUrlSearchChange?.({ ...urlSearch, status: v || undefined });
  const setCustomerFilter = (v: "" | number) =>
    onUrlSearchChange?.({ ...urlSearch, customer: v === "" ? undefined : v });

  const [addingLink, setAddingLink] = useState(false);
  const [editingSource, setEditingSource] = useState<LinkRow | null>(null);
  // Parent source for the "Add GP share link" action (id injected, no picker).
  const [addingShareFor, setAddingShareFor] = useState<LinkRow | null>(null);
  // Source whose billing panel (quote/payment/review) is open.
  const [billingSource, setBillingSource] = useState<{ id: number; title: string } | null>(null);
  // Source whose separate backup management dialog (archive/download links) is open.
  const [separateBackupSource, setSeparateBackupSource] = useState<{
    id: number;
    title: string;
  } | null>(null);
  const [pendingDownloads, setPendingDownloads] = useState<PendingSeparateBackupDownloadDTO[]>([]);

  // Request-generation guard: a slow response for stale filters must never
  // overwrite the newest result. Filters live in a ref so that ANY caller —
  // including mutation callbacks (status stepper, dialogs) captured before a
  // filter change — always reloads with the CURRENT filters rather than
  // resurrecting stale ones as the newest generation.
  const loadRef = useRef(0);
  const filtersRef = useRef({ statusFilter, customerFilter, includeCancelled });
  filtersRef.current = { statusFilter, customerFilter, includeCancelled };
  const fallbackErrorRef = useRef(t.common.somethingWentWrong);
  fallbackErrorRef.current = t.common.somethingWentWrong;
  const failedLoadCustomersRef = useRef(t.admin.links.failedLoadCustomers);
  failedLoadCustomersRef.current = t.admin.links.failedLoadCustomers;

  const load = () => {
    const gen = ++loadRef.current;
    const f = filtersRef.current;
    api
      .links({
        status: f.statusFilter || undefined,
        customer: f.customerFilter === "" ? undefined : Number(f.customerFilter),
        includeCancelled: f.includeCancelled,
      })
      .then((r) => {
        if (gen !== loadRef.current) return; // stale response — ignore
        setLinks(r.links);
        setNextLinksCursor(r.nextCursor);
        setError(null);
      })
      .catch((e) => {
        if (gen !== loadRef.current) return;
        setError(msg(e, fallbackErrorRef.current));
      });
  };

  const loadPendingDownloads = () => {
    api
      .pendingSeparateBackupDownloads()
      .then((r) => setPendingDownloads(r.requests))
      .catch(() => {});
  };

  useEffect(() => {
    // A silent failure here would leave the customer picker and the
    // customer picker empty with no explanation — surface it instead.
    api
      .users()
      .then((r) => setUsers(r.users))
      .catch((e) =>
        setError(failedLoadCustomersRef.current(msg(e, fallbackErrorRef.current))),
      );
    loadPendingDownloads();
  }, []);

  useEffect(() => {
    // Invalidate anything in flight under the old filters before fetching.
    loadRef.current += 1;
    setLinks(null);
    setNextLinksCursor(null);
    load();
  }, [statusFilter, customerFilter, includeCancelled]);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-foreground">{t.admin.links.heading}</h2>
        <Button onClick={() => setAddingLink(true)}>{t.admin.links.addLink}</Button>
      </div>

      {pendingDownloads.length > 0 && (
        <div
          className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4"
          role="region"
          aria-label={t.admin.links.pendingDownloadsHeading(pendingDownloads.length)}
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
            {t.admin.links.pendingDownloadsHeading(pendingDownloads.length)}
          </p>
          <ul className="space-y-1.5">
            {pendingDownloads.map((req) => (
              <li
                key={req.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-card px-3 py-2 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="font-medium text-foreground">
                    {req.sourceTitle}{" "}
                    <span className="font-normal text-muted-foreground">
                      · {req.customerName ?? req.customerEmail ?? `#${req.customerId}`}
                    </span>
                    {req.usedBonusCredit && (
                      <Badge variant="outline" className="ml-1.5 text-[10px]">
                        {t.admin.links.pendingDownloadsBonusTag}
                      </Badge>
                    )}
                  </p>
                  {req.customerNote && (
                    <p className="text-muted-foreground">{req.customerNote}</p>
                  )}
                </div>
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() =>
                    setSeparateBackupSource({ id: req.sourceLinkId, title: req.sourceTitle })
                  }
                >
                  {t.admin.links.pendingDownloadsManage}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-4">
        <Field>
          <Label htmlFor="status-filter">{t.admin.links.filterStatus}</Label>
          <NativeSelect
            id="status-filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "" | SourceStatus)}
          >
            <option value="">{t.common.all}</option>
            {STATUS_FLOW.map((s) => (
              <option key={s} value={s}>
                {t.admin.statuses[s]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <Label htmlFor="customer-filter">{t.admin.links.filterCustomer}</Label>
          <NativeSelect
            id="customer-filter"
            value={customerFilter}
            onChange={(e) => setCustomerFilter(e.target.value === "" ? "" : Number(e.target.value))}
          >
            <option value="">{t.common.all}</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.email})
              </option>
            ))}
          </NativeSelect>
        </Field>
      </div>

      <FieldError>{error}</FieldError>
      {links === null && !error && (
        <p className="text-sm text-muted-foreground">{t.common.loading}</p>
      )}
      {links !== null && (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-4 py-3">{t.admin.links.colSource}</th>
                <th className="px-4 py-3">{t.admin.links.colStatus}</th>
                <th className="px-4 py-3">{t.admin.links.colCustomer}</th>
                <th className="px-4 py-3">{t.admin.links.colDeliverables}</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {links.map((link) => (
                <tr key={link.id} className="border-b border-border/60 align-top last:border-0">
                  <td className="px-4 py-3">
                    <a
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-foreground underline decoration-border underline-offset-2"
                    >
                      {link.title}
                    </a>
                    <p className="mt-0.5 break-all text-xs text-muted-foreground/70">{link.url}</p>
                    {link.description && (
                      <p className="mt-1 text-xs text-muted-foreground">{link.description}</p>
                    )}
                    {link.type === "source" && (
                      <InspectionControls sourceId={link.id} url={link.url} onChanged={load} />
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <Badge
                      variant={link.status === "cancelled" ? "outline" : undefined}
                      className={
                        link.status === "cancelled"
                          ? "text-destructive border-destructive/40"
                          : undefined
                      }
                    >
                      {t.admin.statuses[link.status ?? "backing_up"]}
                    </Badge>
                    {link.type === "source" && link.billingUnsettled && (
                      <Badge variant="outline" className="ml-1 border-amber-500/40 text-amber-600">
                        {t.admin.links.unsettledBadge}
                      </Badge>
                    )}
                    {link.type === "source" && link.quotationState && (
                      <Badge
                        variant="outline"
                        className={
                          link.quotationState === "holding" || link.quotationState === "awaiting_review"
                            ? "ml-1 border-amber-500/40 text-amber-600"
                            : link.quotationState === "awaiting_updated_quote" ||
                                link.quotationState === "awaiting_quote"
                              ? "ml-1 border-sky-500/40 text-sky-600"
                              : "ml-1"
                        }
                      >
                        {t.admin.quotationStates[link.quotationState]}
                      </Badge>
                    )}
                    {link.type === "source" &&
                      link.quotationState === "holding" &&
                      (link.pendingCount ?? 0) > 0 && (
                        <p className="mt-1 text-xs text-amber-600 dark:text-amber-500">
                          {t.admin.links.holdingDetail(
                            link.pendingCount!,
                            link.holdBound ? new Date(link.holdBound).toLocaleString(localeTag) : null,
                          )}
                        </p>
                      )}
                    {link.type === "source" &&
                      link.quotationState === "awaiting_review" &&
                      (link.needsReviewCount ?? 0) > 0 && (
                        <p className="mt-1 text-xs text-amber-600 dark:text-amber-500">
                          {t.admin.links.awaitingReviewDetail(link.needsReviewCount!)}
                        </p>
                      )}
                    {link.type === "source" && link.separateBackupStatus && (
                      <Badge
                        variant={link.separateBackupStatus === "completed" ? "default" : "secondary"}
                        className="ml-1"
                      >
                        {link.separateBackupStatus === "completed"
                          ? t.admin.links.separateBackupCompletedBadge
                          : t.admin.links.separateBackupPaidBadge}
                      </Badge>
                    )}
                    {link.type === "source" && link.separateBackupDownloadStatus && (
                      <Badge
                        variant={
                          link.separateBackupDownloadStatus === "requested"
                            ? "outline"
                            : "secondary"
                        }
                        className={
                          link.separateBackupDownloadStatus === "requested"
                            ? "ml-1 border-amber-500/40 text-amber-600"
                            : "ml-1"
                        }
                      >
                        {link.separateBackupDownloadStatus === "requested"
                          ? t.admin.links.separateBackupDownloadRequestedBadge
                          : t.admin.links.separateBackupDownloadReadyBadge}
                      </Badge>
                    )}
                    {link.type === "source" && link.status === "cancelled" && !link.billingOk && (
                      <Badge
                        variant="outline"
                        className="ml-1 border-destructive/40 text-destructive"
                      >
                        {t.admin.links.gateBadge}
                      </Badge>
                    )}
                  </td>
                  <td className="px-4 py-3 text-foreground/80">
                    {link.customer ? `${link.customer.name} (${link.customer.email})` : "—"}
                  </td>
                  <td className="px-4 py-3">
                    <ul className="space-y-1">
                      {link.shareLinks.map((s) => (
                        <li key={s.id}>
                          <a
                            href={s.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            // A button-styled anchor, so it declares a
                            // `data-slot` and the base layer treats it as a
                            // control. This is the exact analogue of the album
                            // detail page's "Open in Google Photos" pill;
                            // without the attribute the two identical controls
                            // would be treated oppositely by `a[data-slot]`.
                            data-slot="admin-share-link"
                            className={buttonVariants({ variant: "outline" })}
                          >
                            {t.common.openInGooglePhotos}
                          </a>
                        </li>
                      ))}
                      {link.status !== "cancelled" && link.shareLinks.length === 0 && (
                        <li>
                          <Button variant="ghost" size="sm" onClick={() => setAddingShareFor(link)}>
                            {t.admin.links.addGpShareLink}
                          </Button>
                        </li>
                      )}
                      {link.type === "source" && link.separateBackupStatus && (
                        <li>
                          <Button
                            size="sm"
                            variant="outline"
                            className={
                              link.separateBackupDownloadStatus === "requested"
                                ? "border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-400"
                                : undefined
                            }
                            onClick={() =>
                              setSeparateBackupSource({ id: link.id, title: link.title })
                            }
                          >
                            {link.separateBackupDownloadStatus === "requested"
                              ? t.admin.links.separateBackupFulfillAction
                              : link.separateBackupDownloadStatus === "ready"
                                ? t.admin.links.separateBackupManageLinkAction
                                : link.separateBackupStatus === "paid"
                                  ? t.admin.links.separateBackupArchiveAction
                                  : t.admin.links.separateBackupManageAction}
                          </Button>
                        </li>
                      )}
                    </ul>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex flex-wrap justify-end gap-1">
                      {link.status !== "cancelled" && link.shareLinks.length === 0 && (
                        <StatusCancel link={link} onDone={load} onError={(m) => setError(m)} />
                      )}
                      <Button variant="outline" onClick={() => setEditingSource(link)}>
                        {t.common.edit}
                      </Button>
                      {link.type === "source" && (
                        <Button variant="outline" onClick={() => setBillingSource(link)}>
                          {t.admin.links.billing}
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {links.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-muted-foreground">
                    {t.admin.links.empty}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {nextLinksCursor !== null && (
        <div className="flex justify-center">
          <Button
            variant="outline"
            disabled={loadingMoreLinks}
            onClick={() => {
              if (!nextLinksCursor || loadingMoreLinks) return;
              setLoadingMoreLinks(true);
              const gen = loadRef.current;
              api
                .links({
                  status: statusFilter || undefined,
                  customer: customerFilter === "" ? undefined : Number(customerFilter),
                  includeCancelled,
                  before: nextLinksCursor,
                })
                .then((r) => {
                  if (gen !== loadRef.current) return;
                  setLinks((prev) => [...(prev ?? []), ...r.links]);
                  setNextLinksCursor(r.nextCursor);
                  setError(null);
                })
                .catch((e) => {
                  if (gen !== loadRef.current) return; // stale failure — ignore
                  setError(msg(e, t.common.somethingWentWrong));
                })
                .finally(() => setLoadingMoreLinks(false));
            }}
          >
            {loadingMoreLinks ? t.common.loading : t.admin.links.loadMore}
          </Button>
        </div>
      )}

      {addingLink && (
        <AddLinkDialog
          users={users}
          onClose={() => setAddingLink(false)}
          onDone={() => {
            setAddingLink(false);
            load();
          }}
        />
      )}
      {editingSource && (
        <EditSourceDialog
          link={editingSource}
          onClose={() => setEditingSource(null)}
          onDone={() => {
            setEditingSource(null);
            load();
          }}
        />
      )}
      {addingShareFor && (
        <AddShareDialog
          source={addingShareFor}
          onClose={() => setAddingShareFor(null)}
          onDone={() => {
            setAddingShareFor(null);
            load();
          }}
        />
      )}
      {billingSource && (
        <BillingPanelDialog
          sourceId={billingSource.id}
          title={billingSource.title}
          onClose={() => setBillingSource(null)}
          onChanged={() => {
            load();
            loadPendingDownloads();
          }}
        />
      )}
      {separateBackupSource && (
        <SeparateBackupDialog
          sourceId={separateBackupSource.id}
          title={separateBackupSource.title}
          onClose={() => setSeparateBackupSource(null)}
          onChanged={() => {
            load();
            loadPendingDownloads();
          }}
        />
      )}
    </section>
  );
}

/**
 * Cancel a source: the append-only retire path (no delete). Status moves to
 * `cancelled` via PATCH; the backend audits it as `link.status_change`.
 */
function StatusCancel({
  link,
  onDone,
  onError,
}: {
  link: LinkRow;
  onDone: () => void;
  onError: (message: string) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);

  async function cancel() {
    if (busy) return;
    setBusy(true);
    try {
      await api.updateLink(link.id, { status: "cancelled" });
      onError("");
      onDone();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : t.admin.links.cancelFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      variant="ghost"
      onClick={cancel}
      disabled={busy}
      className="text-destructive hover:text-destructive"
    >
      {busy ? t.admin.links.cancelling : t.common.cancel}
    </Button>
  );
}

/**
 * The unified "Add link" form: files a `source` on a customer's behalf — the
 * same fields as the customer's own "share a folder" form, covering customers
 * who can't come to the platform themselves.
 */
function AddLinkDialog({
  users,
  onClose,
  onDone,
}: {
  users: UserRow[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [customerId, setCustomerId] = useState("");
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.createLink({
        type: "source",
        customer_id: Number(customerId),
        url,
        title,
        description: description || null,
      });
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
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      aria-describedby={error ? "add-link-error" : undefined}
    >
      <DialogHeader>
        <DialogTitle>{t.admin.links.addDialogTitle}</DialogTitle>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        <Field>
          <Label htmlFor="add-link-customer">{t.admin.links.colCustomer}</Label>
          <NativeSelect
            id="add-link-customer"
            required
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
          >
            <option value="">{t.admin.links.selectCustomer}</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.email})
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field describedById={error ? "add-link-error" : undefined} invalid={Boolean(error)}>
          <Label htmlFor="add-link-url">{t.admin.links.driveUrlLabel}</Label>
          <Input
            id="add-link-url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://drive.google.com/drive/folders/…"
          />
        </Field>
        <Field>
          <Label htmlFor="add-link-title">{t.admin.links.titleLabel}</Label>
          <Input
            id="add-link-title"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field>
          <Label htmlFor="add-link-description">{t.admin.links.descriptionOptionalLabel}</Label>
          <Input id="add-link-description" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <FieldError id="add-link-error">{error}</FieldError>
        <p className="text-xs text-muted-foreground/70">
          {t.admin.links.ownershipImmutableCreate}
        </p>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onClose();
            }}
          >
            {t.common.cancel}
          </Button>
          <Button type="submit" disabled={busy}>
            {t.common.create}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Edit a source link: title, URL, description. The owning customer is immutable. */
function EditSourceDialog({
  link,
  onClose,
  onDone,
}: {
  link: LinkRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [title, setTitle] = useState(link.title);
  const [url, setUrl] = useState(link.url);
  const [description, setDescription] = useState(link.description ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.updateLink(link.id, { title, url, description: description || null });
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
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      aria-describedby={error ? "edit-source-error" : undefined}
    >
      <DialogHeader>
        <DialogTitle>{t.admin.links.editDialogTitle(link.title)}</DialogTitle>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        <Field describedById={error ? "edit-source-error" : undefined} invalid={Boolean(error)}>
          <Label htmlFor="edit-source-title">{t.admin.links.titleLabel}</Label>
          <Input
            id="edit-source-title"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field>
          <Label htmlFor="edit-source-url">{t.admin.links.urlLabel}</Label>
          <Input
            id="edit-source-url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>
        <Field>
          <Label htmlFor="edit-source-description">{t.admin.links.descriptionOptionalLabel}</Label>
          <Input id="edit-source-description" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <FieldError id="edit-source-error">{error}</FieldError>
        {link.customer && (
          <p className="text-xs text-muted-foreground/70">
            {t.admin.links.ownedByImmutable(link.customer.name, link.customer.email)}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onClose();
            }}
          >
            {t.common.cancel}
          </Button>
          <Button type="submit" disabled={busy}>
            {t.common.save}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Add a GP share link FROM a source: the parent source id is injected (no
 * source picker — traceability is required and immutable).
 */
function AddShareDialog({
  source,
  onClose,
  onDone,
}: {
  source: LinkRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.createLink({
        type: "gp_share",
        source_link_id: source.id,
        url,
      });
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
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      aria-describedby={error ? "add-share-error" : undefined}
    >
      <DialogHeader>
        <DialogTitle>{t.admin.links.addShareTitle(source.title)}</DialogTitle>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        <div className="rounded-lg bg-muted/40 p-3">
          <p className="text-xs uppercase tracking-wide text-muted-foreground/70">
            {t.admin.links.backsUpSource}
          </p>
          <p className="text-sm font-medium text-foreground">{source.title}</p>
          <p className="break-all text-xs text-muted-foreground">{source.url}</p>
        </div>
        <Field describedById={error ? "add-share-error" : undefined} invalid={Boolean(error)}>
          <Label htmlFor="add-share-url">{t.admin.links.googlePhotosUrlLabel}</Label>
          <Input
            id="add-share-url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://photos.app.goo.gl/…"
          />
        </Field>
        <FieldError id="add-share-error">{error}</FieldError>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onClose();
            }}
          >
            {t.common.cancel}
          </Button>
          <Button type="submit" disabled={busy}>
            {t.common.create}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

function AuditTab() {
  const { t } = useI18n();
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const fallbackErrorRef = useRef(t.common.somethingWentWrong);
  fallbackErrorRef.current = t.common.somethingWentWrong;

  useEffect(() => {
    api
      .audit()
      .then((r) => {
        setEntries(r.entries);
        setNextCursor(r.nextCursor);
      })
      .catch((e) => setError(msg(e, fallbackErrorRef.current)));
  }, []);

  async function loadMore() {
    if (nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await api.audit(nextCursor);
      setEntries((prev) => {
        // Defensive merge by id: never render the same entry twice.
        const seen = new Set((prev ?? []).map((e) => e.id));
        return [...(prev ?? []), ...r.entries.filter((e) => !seen.has(e.id))];
      });
      setNextCursor(r.nextCursor);
    } catch (e) {
      setError(msg(e, t.common.somethingWentWrong));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <section className="space-y-4">
      <h2 className="text-base font-semibold text-foreground">{t.admin.audit.heading}</h2>
      <FieldError>{error}</FieldError>
      {entries === null && !error && (
        <p className="text-sm text-muted-foreground">{t.common.loading}</p>
      )}
      {entries !== null && (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-4 py-3">{t.admin.audit.colWhen}</th>
                <th className="px-4 py-3">{t.admin.audit.colActor}</th>
                <th className="px-4 py-3">{t.admin.audit.colAction}</th>
                <th className="px-4 py-3">{t.admin.audit.colEntity}</th>
                <th className="px-4 py-3">{t.admin.audit.colDetail}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id} className="border-b border-border/60 align-top last:border-0">
                  <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">
                    {e.createdAt}
                  </td>
                  <td className="px-4 py-3 text-foreground/80">
                    {e.actorEmail ?? t.common.unknown}
                  </td>
                  <td className="px-4 py-3">
                    <Badge>{e.action}</Badge>
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {e.entityType} #{e.entityId}
                  </td>
                  <td className="max-w-md px-4 py-3">
                    <pre className="overflow-x-auto whitespace-pre-wrap break-all text-xs text-muted-foreground">
                      {formatDetail(e.detail)}
                    </pre>
                  </td>
                </tr>
              ))}
              {entries.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-muted-foreground">
                    {t.admin.audit.empty}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {nextCursor !== null && entries !== null && (
        <div className="flex justify-center">
          <Button variant="outline" onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? t.common.loading : t.admin.audit.loadOlder}
          </Button>
        </div>
      )}
    </section>
  );
}

function formatDetail(detail: string | null): string {
  if (!detail) return "";
  try {
    return JSON.stringify(JSON.parse(detail), null, 2);
  } catch {
    return detail;
  }
}

function msg(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}
