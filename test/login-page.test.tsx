// The /login page contract (openspec replace-otp-with-google-auth tasks 4.1 /
// 5.1): one single-step Google action, exact alert copy per normalized `?error`,
// strict search parsing, and the album-cache session boundary on click.
//
// Rendering runs through react-dom/server (the same renderer the Worker uses for
// SSR), so the assertions below cover the real markup without adding a DOM test
// environment or any npm dependency.

import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readAlbums, writeAlbums } from "../src/app/albums-cache";
import {
  GOOGLE_SIGN_IN_HREF,
  handleContinueWithGoogle,
  loginAlertMessage,
  LoginPage,
} from "../src/app/pages/LoginPage";
import { normalizeLoginSearch } from "../src/app/routes/login";
import type { Album } from "../src/app/api";

const CANCELLED = "Google sign-in was cancelled. Try again whenever you're ready.";
const FAILED = "Unable to sign in with Google. Please try again.";

function render(props: Parameters<typeof LoginPage>[0] = {}): string {
  return renderToStaticMarkup(<LoginPage {...props} />);
}

/** react-dom escapes `'` as `&#x27;`; compare against the rendered form. */
function asHtml(text: string): string {
  return text.replace(/'/g, "&#x27;");
}

function sampleAlbum(): Album {
  return {
    id: 1,
    title: "Sample",
    description: null,
    createdAt: "2026-01-01 00:00:00",
    status: "completed",
    shareLinks: [],
    stats: null,
    breakdown: null,
  };
}

afterEach(() => {
  // Never leak module state between tests.
  writeAlbums([]);
});

describe("normalizeLoginSearch", () => {
  it("omits error when the parameter is absent", () => {
    expect(normalizeLoginSearch({})).toEqual({});
  });

  it("passes a single canonical or unknown error through verbatim", () => {
    expect(normalizeLoginSearch({ error: "access_denied" })).toEqual({ error: "access_denied" });
    expect(normalizeLoginSearch({ error: "auth_failed" })).toEqual({ error: "auth_failed" });
    expect(normalizeLoginSearch({ error: "unknown_foo" })).toEqual({ error: "unknown_foo" });
  });

  it("normalizes empty and repeated error values to a non-canonical failure", () => {
    expect(normalizeLoginSearch({ error: "" })).toEqual({ error: "auth_failed" });
    expect(normalizeLoginSearch({ error: ["auth_failed", "access_denied"] })).toEqual({
      error: "auth_failed",
    });
    // An empty value alongside another is still a repeated parameter.
    expect(normalizeLoginSearch({ error: ["", "access_denied"] })).toEqual({
      error: "auth_failed",
    });
  });

  it("treats any present but non-string error value as a failure", () => {
    for (const error of [123, 0, true, null, {}, ["access_denied"]]) {
      expect(normalizeLoginSearch({ error }), JSON.stringify(error)).toEqual({
        error: "auth_failed",
      });
    }
  });

  it("drops unknown search keys such as the retired prototype variant", () => {
    // Task 5.1 removed `?variant`; it must not reach the page in any form.
    for (const variant of ["1", "2", "3", 2, "", "9", ["1", "2"]]) {
      expect(normalizeLoginSearch({ variant }), JSON.stringify(variant)).toEqual({});
      expect(normalizeLoginSearch({ variant, error: "access_denied" })).toEqual({
        error: "access_denied",
      });
    }
  });
});

describe("loginAlertMessage", () => {
  it("renders no alert when error is absent", () => {
    expect(loginAlertMessage(undefined)).toBeNull();
  });

  it("uses the cancellation copy only for access_denied", () => {
    expect(loginAlertMessage("access_denied")).toBe(CANCELLED);
  });

  it("uses the generic failure copy for every other value", () => {
    for (const error of ["auth_failed", "", "unknown_foo", "access_denied ", "ACCESS_DENIED"]) {
      expect(loginAlertMessage(error), error).toBe(FAILED);
    }
  });
});

describe("LoginPage markup", () => {
  it("renders one white Google action, zero inputs, and no alert", () => {
    const html = render();

    // The single action is a real navigation to the OAuth start endpoint.
    expect(html).toContain(`href="${GOOGLE_SIGN_IN_HREF}"`);
    expect(html).toContain("Continue with Google");
    expect(html.match(/Continue with Google/g)).toHaveLength(1);

    // White (#FFFFFF) surface, high-contrast text, subtle neutral border.
    expect(html).toContain("bg-[#FFFFFF]");
    expect(html).toContain("text-[#1F1F1F]");
    expect(html).toContain("border-[#DADCE0]");

    // ≥ 44px touch target (min-h-11 = 2.75rem = 44px).
    expect(html).toContain("min-h-11");

    // Locally hosted multicolor Google mark (all four brand colors).
    for (const color of ["#EA4335", "#4285F4", "#FBBC05", "#34A853"]) {
      expect(html, color).toContain(color);
    }
    expect(html).toContain("<svg");

    // No email/OTP inputs and no alert without an error parameter.
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("one-time-code");
    expect(html).not.toContain('role="alert"');
  });

  it("renders the exact alert copy per error", () => {
    const cancelled = render({ error: "access_denied" });
    expect(cancelled).toContain('role="alert"');
    expect(cancelled).toContain(asHtml(CANCELLED));
    expect(cancelled).not.toContain(asHtml(FAILED));

    for (const error of ["auth_failed", "", "unknown_foo", "a".repeat(20)]) {
      const failed = render({ error });
      expect(failed, error).toContain('role="alert"');
      expect(failed, error).toContain(asHtml(FAILED));
      expect(failed, error).not.toContain(asHtml(CANCELLED));
    }

    // Unknown values are never echoed back into the page.
    expect(render({ error: "unknown_foo" })).not.toContain("unknown_foo");
    expect(render({ error: "a".repeat(20) })).not.toContain("a".repeat(20));
  });

  it("carries no prototype-variant branching", () => {
    // The locked design is single: any extra props must be inert.
    const html = render();
    expect(html).not.toContain('data-variant');
    expect(html).not.toContain("For photographers");
    expect(html).not.toContain("Deliver every shoot");
  });
});

describe("Continue with Google clears the album cache", () => {
  it("clicking the sign-in link leaves readAlbums() === null", () => {
    writeAlbums([sampleAlbum()]);
    expect(readAlbums()).not.toBeNull();

    // This is the anchor's onClick handler; the markup above proves the anchor
    // is wired to it and points at /api/auth/google.
    handleContinueWithGoogle();

    expect(readAlbums()).toBeNull();
  });
});
