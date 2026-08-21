import { FormEvent, useEffect, useState } from "react";
import type { Me, MySource } from "../api";
import { api, ApiError } from "../api";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SignOutButton } from "../components/SignOutButton";

interface Props {
  me: Me;
  onLogout: () => void;
}

const STATUS_LABELS: Record<MySource["status"], string> = {
  backing_up: "Backing up",
  backed_up: "Backed up",
  cancelled: "Cancelled",
};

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
  const [error, setError] = useState<string | null>(null);

  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    api
      .mySources()
      .then((res) => setSources(res.sources))
      .catch(() => setError("Could not load your shared folders"));
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setSubmitting(true);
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
    } catch (err) {
      setSubmitError(err instanceof ApiError ? err.message : "Could not submit your folder link");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
          <h1 className="text-lg font-semibold text-slate-900">Your photos</h1>
          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-500">{me.name}</span>
            <SignOutButton onDone={onLogout} />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-8 px-4 py-8">
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-base font-semibold text-slate-900">Back up a folder</h2>
          <p className="mt-1 text-sm text-slate-500">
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
            <Button type="submit" disabled={submitting}>
              {submitting ? "Sharing…" : "Share folder for backup"}
            </Button>
          </form>
        </section>

        <section>
          <h2 className="mb-3 text-base font-semibold text-slate-900">Your shared folders</h2>
          <FieldError className="mb-3">{error}</FieldError>
          {sources === null && !error && <p className="text-sm text-slate-500">Loading…</p>}
          {sources !== null && sources.length === 0 && (
            <p className="text-sm text-slate-500">
              You have not shared any folders yet. Paste a Google Drive folder link above to start a
              backup.
            </p>
          )}
          {sources !== null && sources.length > 0 && (
            <ul className="space-y-3">
              {sources.map((src) => (
                <li key={src.id} className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-base font-medium text-slate-900">{src.title}</p>
                    <Badge>{STATUS_LABELS[src.status]}</Badge>
                  </div>
                  <p className="mt-1 break-all text-xs text-slate-400">{src.url}</p>
                  {src.note && <p className="mt-1 text-sm text-slate-500">{src.note}</p>}
                  {src.shareLinks.length > 0 && (
                    <ul className="mt-2 space-y-1 border-t border-slate-100 pt-2">
                      {src.shareLinks.map((link) => (
                        <li key={link.id}>
                          <Button asChild variant="outline">
                            <a href={link.url} target="_blank" rel="noopener noreferrer">
                              Open in Google Photos
                            </a>
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
