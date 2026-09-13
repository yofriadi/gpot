import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

import { oauthUnset } from "./test/oauth-unset";

export default defineConfig(async () => {
  // Read all migrations in `migrations/` so the setup file can apply them
  // against the isolated per-test-file D1 storage.
  const migrationsPath = path.join(import.meta.dirname, "migrations");
  const migrations = await readD1Migrations(migrationsPath);

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.test.toml" },
        miniflare: {
          compatibilityFlags: ["nodejs_compat"],
          // Test-only binding: migrations applied in test/setup.ts.
          // oauthUnset pins GOOGLE_* to empty strings so the suite stays
          // hermetic even when the developer has a real .dev.vars next to
          // wrangler.test.toml (wrangler's dev-vars loader auto-loads it).
          bindings: { TEST_MIGRATIONS: migrations, ...oauthUnset },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/setup.ts"],
    },
  };
});
