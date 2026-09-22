import { FormEvent, useEffect, useRef, useState } from "react";
import type { Me } from "../api";
import { api, ApiError } from "../api";
import { Button } from "@/components/ui/button";
import { Field, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface Props {
  onLogin: (me: Me) => void;
}

/** Server resend throttle (60s) mirrored in the UI, task 5.1. */
const RESEND_SECONDS = 60;

/**
 * Two-step login (openspec add-email-code-login): email → emailed 6-digit
 * code. The code input is paste-friendly (one field, digits only, max 6,
 * auto-focuses) and the resend button is disabled for the server's 60s
 * resend window. Every request-code failure maps to the same generic message
 * the server enforces (no enumeration).
 */
export function LoginPage({ onLogin }: Props) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resendIn, setResendIn] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);

  // Resend countdown (60s, matching the server throttle).
  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  async function requestCode() {
    setBusy(true);
    setError(null);
    try {
      await api.requestLoginCode(email);
      setStep("code");
      setResendIn(RESEND_SECONDS);
      setCode("");
      requestAnimationFrame(() => codeRef.current?.focus());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Login failed");
    } finally {
      setBusy(false);
    }
  }

  function submitEmail(e: FormEvent) {
    e.preventDefault();
    void requestCode();
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const me = await api.verifyLoginCode(email, code);
      onLogin(me);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Login failed");
    } finally {
      setBusy(false);
    }
  }

  function backToEmail() {
    setStep("email");
    setCode("");
    setError(null);
    setBusy(false);
  }

  return (
    // `viewport-fit=cover` is a document-level meta (see `routes/__root.tsx`),
    // so it applies here too — and this page manages no insets of its own. The
    // card is vertically centred, so the padding lifts it clear of the home
    // indicator rather than leaving it optically low. Resolves to 0 where
    // `env()` is 0, so desktop is unchanged.
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4 pb-[env(safe-area-inset-bottom)]">
      <form
        onSubmit={step === "code" ? verify : submitEmail}
        className="w-full max-w-sm space-y-4 rounded-xl border border-border bg-card p-6 shadow-sm"
      >
        <div>
          <h1 className="text-xl font-semibold text-foreground">Photo Backup Portal</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {step === "email" ? "Sign in with your email" : "Check your email"}
          </p>
          {step === "code" && (
            <p className="mt-1 text-sm text-muted-foreground">
              We sent a 6-digit code to <span className="text-foreground">{email}</span>.
            </p>
          )}
        </div>

        {step === "email" ? (
          <Field>
            <Label htmlFor="login-email">Email</Label>
            <Input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "login-error" : undefined}
            />
          </Field>
        ) : (
          <Field>
            <Label htmlFor="login-code">Sign-in code</Label>
            <Input
              ref={codeRef}
              id="login-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              value={code}
              onChange={(e) => {
                // Paste-friendly: digits only, capped at 6.
                const v = e.target.value.replace(/\D/g, "").slice(0, 6);
                setCode(v);
              }}
              placeholder="123456"
              className="text-center text-lg tracking-[0.5em]"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "login-error" : undefined}
            />
          </Field>
        )}
        <FieldError id="login-error">{error}</FieldError>

        {step === "email" ? (
          <Button type="submit" disabled={busy} className="w-full">
            {busy ? "Sending code…" : "Send code"}
          </Button>
        ) : (
          <>
            <Button type="submit" disabled={busy || code.length !== 6} className="w-full">
              {busy ? "Signing in…" : "Sign in"}
            </Button>
            <div className="flex items-center justify-between text-sm">
              <button
                type="button"
                onClick={backToEmail}
                className="text-muted-foreground underline-offset-4 hover:underline"
              >
                ← Back
              </button>
              <button
                type="button"
                onClick={requestCode}
                disabled={resendIn > 0 || busy}
                className="text-muted-foreground underline-offset-4 hover:underline disabled:pointer-events-none disabled:opacity-50"
              >
                {resendIn > 0 ? `Resend in ${resendIn}s` : "Resend code"}
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
