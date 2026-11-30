import { useState } from "react";
import { api, ApiError } from "../api";
import { useI18n } from "../i18n";
import { Button } from "@/components/ui/button";

/**
 * Signs out and only then hands control back. A failed logout (network,
 * origin rejection, KV error) keeps the authenticated view alive and shows a
 * retryable error — never a silent fake logout on a still-valid session.
 */
export function SignOutButton({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handlePress() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.logout();
      onDone();
    } catch (err) {
      setBusy(false);
      setError(err instanceof ApiError ? err.message : t.common.signOutFailed);
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      {error && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
      <Button variant="outline" onClick={handlePress} disabled={busy}>
        {busy ? t.common.signingOut : t.common.signOut}
      </Button>
    </span>
  );
}
