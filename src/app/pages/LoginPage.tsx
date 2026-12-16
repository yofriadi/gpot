import { clearAlbums } from "../albums-cache";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { DEFAULT_LOCALE, getMessages, useI18n, type Locale } from "../i18n";
import { cn } from "@/lib/utils";

/** Where the Worker starts the Google OAuth 2.0 / OIDC flow. */
export const GOOGLE_SIGN_IN_HREF = "/api/auth/google";

export interface LoginPageProps {
  /** Normalized `?error` value from the route's `validateSearch`. */
  error?: string;
}

/**
 * Alert copy for a normalized `?error` value (spec: Google OAuth login).
 *
 * Absent → no alert. `access_denied` → cancellation copy. Everything else —
 * `auth_failed`, an empty value, a repeated parameter, or an unknown code —
 * gets the generic failure copy. Raw query text is never echoed.
 */
export function loginAlertMessage(
  error: string | undefined,
  locale: Locale = DEFAULT_LOCALE,
): string | null {
  if (error === undefined) return null;
  const messages = getMessages(locale).login;
  if (error === "access_denied") return messages.cancelledError;
  return messages.failedError;
}

/**
 * Click handler for the sign-in link. It is the session boundary: any album
 * cache left over from a previous customer is dropped before the browser leaves
 * for `/api/auth/google`, so the next portal render starts empty. Client-only by
 * construction — it only ever runs from a click.
 */
export function handleContinueWithGoogle(): void {
  clearAlbums();
}

/** The multicolor Google "G", inlined so sign-in needs no third-party script. */
function GoogleMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 48 48"
      aria-hidden="true"
      focusable="false"
      className={className}
      data-google-mark="multicolor"
    >
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

/**
 * "Continue with Google" per the Google Sign-In Branding Guidelines: a white
 * (#FFFFFF) button surface, high-contrast dark text, a subtle neutral border,
 * the multicolor G mark, and a ≥ 44px touch target. Rendered as a plain anchor
 * so it is a real top-level navigation (no GIS script, no popup) — which is also
 * why it works inside the in-app webviews customers arrive from.
 */
function GoogleSignInButton({ className }: { className?: string }) {
  const { t } = useI18n();
  return (
    <a
      href={GOOGLE_SIGN_IN_HREF}
      onClick={handleContinueWithGoogle}
      className={cn(
        "inline-flex min-h-11 w-full items-center justify-center gap-3 rounded-full border border-[#DADCE0] bg-[#FFFFFF] px-6 text-[15px] font-medium text-[#1F1F1F] shadow-[0_1px_2px_rgba(60,64,67,0.18)]",
        "transition-[background-color,border-color,box-shadow,translate] duration-(--duration-press) ease-(--ease-out)",
        "hover:bg-[#F8F9FA] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40 active:translate-y-px",
        className,
      )}
    >
      <GoogleMark className="size-5 shrink-0" />
      <span>{t.login.continueWithGoogle}</span>
    </a>
  );
}

/** Accessible, exact-copy failure/cancellation banner. */
function LoginAlert({ error }: { error?: string }) {
  const { locale } = useI18n();
  const message = loginAlertMessage(error, locale);
  if (message === null) return null;
  return (
    <p
      role="alert"
      className="mt-5 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
    >
      {message}
    </p>
  );
}

/**
 * Single-step Google sign-in / sign-up (openspec replace-otp-with-google-auth).
 *
 * The old two-step email + 6-digit code form is gone: there are no inputs at
 * all. Signing in is one top-level navigation to `/api/auth/google`. The card is
 * deliberately restrained — one title, one action, one footnote — because this
 * page serves both admins and customers (customers arrive from a shared album
 * link), so it must not be framed at either role.
 */
export function LoginPage({ error }: LoginPageProps) {
  const { t } = useI18n();
  return (
    <div className="relative flex min-h-screen items-center justify-center bg-muted/40 px-4 py-16 pb-[max(4rem,env(safe-area-inset-bottom))]">
      <div className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] left-4">
        <LanguageSwitcher />
      </div>
      <div className="w-full max-w-sm rounded-3xl border border-border bg-card p-7 shadow-sm">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">{t.login.title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t.login.subtitle}</p>
        <LoginAlert error={error} />
        <GoogleSignInButton className="mt-6" />
        <p className="mt-4 text-xs leading-relaxed text-muted-foreground">{t.login.footnote}</p>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
          {t.login.legal.lead}{" "}
          <a
            className="font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
            href="/terms-of-service"
          >
            {t.login.legal.terms}
          </a>{" "}
          {t.login.legal.and}{" "}
          <a
            className="font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
            href="/privacy-policy"
          >
            {t.login.legal.privacy}
          </a>
          .
        </p>
      </div>
    </div>
  );
}
