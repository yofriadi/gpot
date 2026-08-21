import { useState } from "react";
import { api, ApiError } from "../api";
import { Button } from "@/components/ui/button";

/**
 * Signs out and only then hands control back. A failed logout (network,
 * origin rejection, KV error) keeps the authenticated view alive and shows a
 * retryable error — never a silent fake logout on a still-valid session.
 */
export function SignOutButton({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.logout();
      onDone();
    } catch (err) {
      setBusy(false);
      setError(err instanceof ApiError ? err.message : "Sign out failed — please retry");
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      {error && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
      <Button variant="outline" onClick={handleClick} isDisabled={busy}>
        {busy ? "Signing out…" : "Sign out"}
      </Button>
    </span>
  );
}
