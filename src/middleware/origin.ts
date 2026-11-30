import { Context, Next } from "hono";
import { Env } from "../types";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const REJECT = { error: "Cross-site request rejected" } as const;

/**
 * Validates that every mutating /api request originates from the deployed
 * origin. Layer 1 against CSRF; SameSite=Lax cookies are layer 2.
 *
 * The expected origin comes from APP_ORIGIN (set it in production with
 * `wrangler secret put APP_ORIGIN`). In local development APP_ORIGIN is unset
 * — or deliberately empty (`APP_ORIGIN=""` in the hermetic test env) — and the
 * request's own origin is used, which keeps `wrangler dev` and the Vite proxy
 * working. Google sign-in does NOT share this fallback: it validates
 * APP_ORIGIN strictly and fails closed when it is missing.
 *
 * Rules (any failure → 403, before the handler runs):
 * - `Sec-Fetch-Site` (browsers attach it to every fetch/XHR) must be
 *   `same-origin`.
 * - `Origin`, when present, must parse and match the expected origin exactly.
 *   An unparsable/opaque value (`Origin: null`, malformed URL) is rejected,
 *   not treated as absent.
 * - At least one of the two headers must be present: same-origin browsers
 *   always send them on mutating requests.
 */
export function originValidation() {
  return async (c: Context<{ Bindings: Env }>, next: Next) => {
    if (!MUTATING.has(c.req.method)) return next();

    const expected = (c.env.APP_ORIGIN?.trim() || undefined) ?? new URL(c.req.url).origin;
    const secFetchSite = c.req.header("sec-fetch-site");
    const rawOrigin = c.req.header("origin");

    if (!secFetchSite && !rawOrigin) return c.json(REJECT, 403);
    if (secFetchSite && secFetchSite !== "same-origin") return c.json(REJECT, 403);

    if (rawOrigin !== undefined) {
      let origin: string | null = null;
      try {
        origin = new URL(rawOrigin).origin;
      } catch {
        origin = null;
      }
      // Unparsable or opaque origin (e.g. "null") → reject.
      if (!origin || origin !== expected) return c.json(REJECT, 403);
    }

    return next();
  };
}
