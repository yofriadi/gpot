// Per-file setup: applies D1 migrations and seeds the admin account into the
// isolated test storage before tests run.
import { applyD1Migrations, env } from "cloudflare:test";

await applyD1Migrations(
  env.DB,
  (env as unknown as { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }).TEST_MIGRATIONS,
);
{
  const existing = await env.DB.prepare(
    "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
  ).first();
  if (!existing) {
    await env.DB.prepare(
      "INSERT INTO users (email, name, role) VALUES ('admin@gpot.test', 'Admin', 'admin')",
    ).run();
  }
}
