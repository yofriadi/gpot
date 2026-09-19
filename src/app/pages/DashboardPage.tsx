import { FormEvent, useEffect, useState } from "react";
import type { CustomerBillingEntry, Me, MySource } from "../api";
import { api, ApiError } from "../api";
import { createBillingRefresh, watchBillingRefresh } from "../billing-refresh";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SignOutButton } from "../components/SignOutButton";
import { LoadingBar } from "../components/LoadingBar";

interface Props {
  me: Me;
  onLogout: () => void;
}

const STATUS_LABELS: Record<MySource["status"], string> = {
  backing_up: "Backing up",
  backed_up: "Backed up",
  cancelled: "Cancelled",
};

const BILLING_STATE: Record<
  CustomerBillingEntry["state"],
  { label: string; variant: "default" | "secondary" | "outline" | "ghost"; className?: string }
> = {
  not_quoted_yet: { label: "Not quoted yet", variant: "outline" },
  unpaid: { label: "Awaiting payment", variant: "secondary" },
  awaiting_updated_quote: {
    label: "Awaiting updated quote",
    variant: "outline",
    className: "border-amber-500/40 text-amber-600",
  },
  paid: { label: "Paid", variant: "default" },
};

/** Billing state badge (derived, customer-facing). */
function BillingStateBadge({ state }: { state: CustomerBillingEntry["state"] }) {
  const s = BILLING_STATE[state];
  return (
    <Badge variant={s.variant} className={s.className}>
      {s.label}
    </Badge>
  );
}

/**
 * Customer portal. The customer pastes a Google Drive folder link ("Back up a
 * folder"); the admin backs it up into the platform's Google Photos account
 * (which does not consume the customer's own storage quota). Each shared
 * folder shows its current status and — once the admin has provided them —
 * the Google Photos share links of its backed-up photos and videos, opened
 * in Google Photos' own UI.
 */
export function DashboardPage({ me, onLogout }: Props) {
  const [sources, setSources] = useState<MySource[] | null>(null);
  const [billing, setBilling] = useState<CustomerBillingEntry[] | null>(null);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [billingRefresh] = useState(() => createBillingRefresh(
    () => api.myBilling(),
    (res) => setBilling(res.entries),
    setBillingError,
  ));
  const refreshBilling = billingRefresh.refresh;

  useEffect(() => {
    api
      .mySources()
      .then((res) => setSources(res.sources))
      .catch(() => setError("Could not load your shared folders"));
  }, []);

  useEffect(() => watchBillingRefresh(refreshBilling, document, window), [refreshBilling]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setSubmitting(true);
    let submitted = false;
    try {
      const created = await api.submitSource({
        url: url.trim(),
        title: title.trim(),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setSources((prev) => [{ ...created, shareLinks: [] }, ...(prev ?? [])]);
      setUrl("");
      setTitle("");
      setNote("");
      submitted = true;
    } catch (err) {
      setSubmitError(err instanceof ApiError ? err.message : "Could not submit your folder link");
    } finally {
      setSubmitting(false);
    }
    if (submitted) void billingRefresh.afterSubmission();
  };

  return (
    <div className="min-h-screen bg-muted/40">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
          <h1 className="text-lg font-semibold text-foreground">Your photos</h1>
          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground">{me.name}</span>
            <SignOutButton onDone={onLogout} />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-8 px-4 py-8">
        <section className="rounded-xl border border-border bg-card p-5">
          <h2 className="text-base font-semibold text-foreground">Back up a folder</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Share a Google Drive folder link and we will upload its photos and videos to our Google
            Photos storage — it does not use your own Google storage quota. Once the backup is done,
            the Google Photos links appear below.
          </p>
          <form onSubmit={submit} className="mt-4 space-y-3">
            <Field>
              <Label htmlFor="source-url">Google Drive folder link</Label>
              <Input
                id="source-url"
                type="url"
                required
                placeholder="https://drive.google.com/drive/folders/…"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                aria-invalid={Boolean(submitError)}
                aria-describedby={submitError ? "dashboard-submit-error" : undefined}
              />
            </Field>
            <Field>
              <Label htmlFor="source-title">Title</Label>
              <Input
                id="source-title"
                type="text"
                required
                placeholder="e.g. Wedding photos — raw"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </Field>
            <Field>
              <Label htmlFor="source-note">Note (optional)</Label>
              <Input
                id="source-note"
                type="text"
                placeholder="Anything we should know about this folder"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </Field>
            <FieldError id="dashboard-submit-error">{submitError}</FieldError>
            <Button type="submit" isDisabled={submitting}>
              {submitting ? "Sharing…" : "Share folder for backup"}
            </Button>
          </form>
        </section>

        <section>
          <h2 className="mb-3 text-base font-semibold text-foreground">Your shared folders</h2>
          <FieldError className="mb-3">{error}</FieldError>
          {sources === null && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
          {sources !== null && sources.length === 0 && (
            <p className="text-sm text-muted-foreground">
              You have not shared any folders yet. Paste a Google Drive folder link above to start a
              backup.
            </p>
          )}
          {sources !== null && sources.length > 0 && (
            <ul className="space-y-3">
              {sources.map((src) => (
                <li key={src.id} className="rounded-xl border border-border bg-card p-4">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-base font-medium text-foreground">{src.title}</p>
                    <Badge>{STATUS_LABELS[src.status]}</Badge>
                  </div>
                  <p className="mt-1 break-all text-xs text-muted-foreground/70">{src.url}</p>
                  {src.status === "backing_up" && <LoadingBar className="mt-2" />}
                  {src.note && <p className="mt-1 text-sm text-muted-foreground">{src.note}</p>}
                  {src.shareLinks.length > 0 && (
                    <ul className="mt-2 space-y-1 border-t border-border/60 pt-2">
                      {src.shareLinks.map((link) => (
                        <li key={link.id}>
                          {/* Link-button (D3): a real anchor carrying the button's
                              variant classes — middle-click/open-in-new-tab stay native. */}
                          <a
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={buttonVariants({ variant: "outline" })}
                          >
                            Open in Google Photos
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h2 className="mb-3 text-base font-semibold text-foreground">Billing</h2>
          {billingError && (
            <div className="mb-3 flex items-center gap-3">
              <FieldError>{billingError}</FieldError>
              <Button variant="outline" onPress={() => { void refreshBilling(); }}>Retry</Button>
            </div>
          )}
          {billing === null && !billingError && <p className="text-sm text-muted-foreground">Loading…</p>}
          {billing !== null && billing.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Nothing to bill yet — your shared folders will appear here once a quote is prepared.
            </p>
          )}
          {billing !== null && billing.length > 0 && (
            <ul className="space-y-3">
              {billing.map((b) => (
                <li key={b.sourceId} className="rounded-xl border border-border bg-card p-4">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-base font-medium text-foreground">{b.title}</p>
                    <BillingStateBadge state={b.state} />
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {b.photoCount} photos · {b.videoCount} videos
                    {b.latestIssuedAmountIdr !== null && (
                      <span className="ml-2 font-medium text-foreground">
                        Rp {b.latestIssuedAmountIdr.toLocaleString("id-ID")}
                      </span>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
