import { createFileRoute, redirect } from "@tanstack/react-router";
import { LoginPage } from "../pages/LoginPage";
import { resolveRouteMe } from "../route-auth";

/** Normalized `/login` search state (spec: Google OAuth login). */
export interface LoginSearch {
  /**
   * Canonical error code. Absent when the query had no `error`; `access_denied`
   * is the only value with distinct copy; anything else renders the generic
   * failure alert.
   */
  error?: string;
}

/**
 * Strict `?error` parsing.
 *
 * The router JSON-parses search values, so `?error=` arrives as `""`, a repeated
 * `?error=a&error=b` as an array, and `?error=null` as `null` — the checks below
 * therefore test the *value*, never the raw query string.
 *
 * - key absent → omitted entirely, so the page renders no alert.
 * - a single non-empty string is kept verbatim (the page decides the copy, and
 *   never echoes it).
 * - empty (`?error=`), repeated, `null`, or non-string → `auth_failed`, i.e. the
 *   generic failure copy.
 *
 * Unknown search keys are simply not returned, so they can never influence the
 * page; the router canonicalizes such URLs by dropping them.
 *
 * Note on quoted values: the router JSON-parses each value, so
 * `?error=%22access_denied%22` (a JSON-quoted string) arrives as the bare string
 * `access_denied` and is indistinguishable from the bare query. That is the
 * accepted behavior — the spec's "unknown value" letter applies to values the
 * *server* could emit (`auth_failed`, `access_denied`); a hand-crafted quoted
 * URL renders the same copy as its unquoted twin and echoes nothing.
 */
export function normalizeLoginSearch(search: Record<string, unknown>): LoginSearch {
  if (!Object.hasOwn(search, "error")) return {};
  const rawError = search.error;
  return { error: typeof rawError === "string" && rawError.length > 0 ? rawError : "auth_failed" };
}

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>) => normalizeLoginSearch(search),
  beforeLoad: async (options) => {
    const me = await resolveRouteMe(
      options as Parameters<typeof resolveRouteMe>[0] & { serverContext?: { me?: null } },
    );
    // A signed-in user never sees the sign-in page, including on an SSR reload.
    if (me) {
      throw redirect({ to: me.role === "admin" ? "/admin" : "/dashboard" });
    }
  },
  component: LoginRoute,
});

function LoginRoute() {
  const { error } = Route.useSearch();
  return <LoginPage error={error} />;
}
