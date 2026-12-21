/**
 * Opens the local miniflare-backed D1 instance that `pnpm run dev` and
 * `pnpm run db:migrate` (cf d1 migrations apply --local) use, so utility
 * scripts see exactly the local dev database.
 *
 * Same layout `cf dev` / the Vite plugin use: <state root>/v3.
 */
import path from "node:path";

export const D1_DATABASE_ID = "93ba45de-ded8-469c-9fd4-98ada48932a4";

/**
 * @param {{ persistTo?: string }} [opts] Local state root (default `.cloudflare/state`).
 * @returns {Promise<{ db: import("miniflare").D1Database, dispose: () => Promise<void> }>}
 */
export async function openLocalD1({ persistTo = ".cloudflare/state" } = {}) {
  const { Miniflare } = await import("miniflare");
  const mf = new Miniflare({
    resourcePersistencePath: path.resolve(persistTo, "v3"),
    workers: [
      {
        config: {
          name: "gpot-local-d1",
          compatibilityDate: "2026-08-01",
          manifest: {
            mainModule: "local-d1.mjs",
            modules: {
              "local-d1.mjs": {
                type: "esm",
                contents:
                  "export default { fetch() { return new Response(null, { status: 404 }); } };",
              },
            },
          },
          env: { DB: { type: "d1", id: D1_DATABASE_ID } },
        },
      },
    ],
  });
  const db = await mf.getD1Database("DB");
  return { db, dispose: () => mf.dispose() };
}
