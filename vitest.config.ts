import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { configDefaults, defineConfig } from "vitest/config";

import { oauthUnset } from "./test/oauth-unset";

export default defineConfig(async () => {
  // Read all migrations in `migrations/` so the setup file can apply them
  // against the isolated per-test-file D1 storage.
  const migrationsPath = path.join(import.meta.dirname, "migrations");
  const migrations = await readD1Migrations(migrationsPath);

  return {
    // Mirrors vite.config.ts so component modules that use the `@/` alias can
    // be imported by tests (e.g. the /login page check).
    resolve: {
      alias: {
        "@": path.join(import.meta.dirname, "src/app"),
      },
    },
    plugins: [
      cloudflareTest({
        // Test-only cf config (cloudflare.config.test.ts) — separate from the
        // deploy config so the pool runs src/index.ts, not src/worker.ts.
        config: "./cloudflare.config.test.ts",
        miniflare: {
          compatibilityFlags: ["nodejs_compat"],
          // Test-only binding: migrations applied in test/setup.ts.
          // oauthUnset pins GOOGLE_*, GOOGLE_AUTH_*, and APP_ORIGIN to empty
          // strings so the suite stays hermetic even when the developer has a
          // real .dev.vars next to cloudflare.config.test.ts (the pool's
          // dev-vars loader auto-loads it and would otherwise leak live
          // credentials and a local APP_ORIGIN into the suite).
          bindings: {
            TEST_MIGRATIONS: migrations,
            ...oauthUnset,
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/setup.ts"],
      // The pool's cf config is not a test file, despite the .test.ts suffix.
      exclude: [...configDefaults.exclude, "cloudflare.config.test.ts"],
    },
  };
});
