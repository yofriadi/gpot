/**
 * Build-time app config (design D5 of add-empty-state-example-flow).
 *
 * `VITE_*` env vars are statically inlined into the client bundle by
 * `vite build` — they are NOT `wrangler` runtime secrets. Setting or
 * rotating one requires exporting it in the deploy build environment and a
 * rebuild+redeploy. See the README's "Optional config" section.
 */

declare global {
  interface ImportMetaEnv {
    /** Owner-configured example Google Photos album URL for the empty state. */
    readonly VITE_EXAMPLE_ALBUM_URL?: string;
  }
}

/** Default example Google Photos album link configured by the owner. */
export const DEFAULT_EXAMPLE_ALBUM_URL = "https://photos.app.goo.gl/6tAMy6efHRPZu8RK6";

/**
 * The example album the no-albums empty state links to, trimmed. Defaults to
 * the owner's example album URL, and can be overridden at build time via
 * `VITE_EXAMPLE_ALBUM_URL`.
 */
export const EXAMPLE_ALBUM_URL = (
  import.meta.env?.VITE_EXAMPLE_ALBUM_URL || DEFAULT_EXAMPLE_ALBUM_URL
).trim();
