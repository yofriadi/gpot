/// <reference path="../node_modules/@cloudflare/vitest-pool-workers/types/cloudflare-test.d.ts" />
// Migration 0015 (`users.google_sub`) + 0016 (drop login codes) — both paths.
//
// The main suite applies ALL migrations to an empty database, which proves the
// resulting schema but never exercises 0015/0016 as an UPGRADE over real data.
// These tests replay the real migration files verbatim (TEST_MIGRATIONS) and
// assert two properties:
//
//   1. UPGRADE PATH: replay `0000…0014` to reconstruct the exact pre-0015
//      schema, seed the shapes that must survive (users, links, audit_log, the
//      OTP tables), then apply `0015` and `0016`. Existing ids/references must
//      survive, `google_sub` must default to NULL, and the dropped OTP tables
//      must be gone.
//   2. FRESH PATH: replay `0000…0016` on a dynamically reset database. The
//      resulting schema must be byte-identical (after whitespace/quote
//      normalization) to the upgraded one, and both must satisfy the canonical
//      final DDL and empty `PRAGMA foreign_key_check`.
//
// The reset is dynamic (driven by `sqlite_master`), so adding a table later
// cannot leave stale state behind between paths.

import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";

type MigrationsEnv = { TEST_MIGRATIONS: { name: string; queries: string[] }[] };
const testEnv = env as unknown as MigrationsEnv;

/** Names of the two tables 0016 drops (the only pre-existing OTP state). */
const OTP_TABLES = ["login_codes", "login_code_sends"];

/** sqlite_master rows that neither path is allowed to leave behind differences in. */
const SCHEMA_ALLOWLIST_PREFIXES = ["sqlite_", "_cf_"];
const SCHEMA_ALLOWLIST_NAMES = new Set(["d1_migrations"]);

interface SchemaRow {
  type: string;
  name: string;
  tbl_name: string;
  sql: string | null;
}

/**
 * Drop every trigger, view, and table in the database — except SQLite's own
 * `sqlite_%` objects and D1's `_cf_%` internals — so a path can start from a
 * genuinely empty database.
 *
 * `PRAGMA defer_foreign_keys = ON` defers FK enforcement to the end of the
 * batch transaction (D1 batch = one transaction), so the drops are legal even
 * while child rows still reference parent tables. On top of that the tables are
 * dropped in FK-safe order (children before the tables they reference), which
 * keeps the reset working on connections where deferral is unavailable.
 */
async function resetDatabase(): Promise<void> {
  const objects = await env.DB.prepare(
    `SELECT type, name FROM sqlite_master
      WHERE type IN ('trigger', 'view', 'table')
        AND name NOT LIKE 'sqlite_%'
        AND name NOT LIKE '_cf_%'`,
  ).all<{ type: string; name: string }>();

  // Triggers and views first: a table drop would take its triggers with it, but
  // a view left pointing at a dropped table breaks later DDL re-parsing.
  const drops: string[] = [];
  for (const { type, name } of objects.results) {
    if (type === "trigger") drops.push(`DROP TRIGGER IF EXISTS "${name}"`);
  }
  for (const { type, name } of objects.results) {
    if (type === "view") drops.push(`DROP VIEW IF EXISTS "${name}"`);
  }

  const tables = objects.results.filter((o) => o.type === "table").map((o) => o.name);
  const parents = new Map<string, Set<string>>();
  for (const table of tables) {
    const fks = await env.DB.prepare(`PRAGMA foreign_key_list("${table}")`).all<{
      table: string;
    }>();
    parents.set(
      table,
      new Set(
        fks.results
          .map((fk) => fk.table)
          .filter((parent) => parent !== table && tables.includes(parent)),
      ),
    );
  }

  // Child-first: a table may be dropped only once no remaining table references it.
  const remaining = new Set(tables);
  while (remaining.size > 0) {
    let progressed = false;
    for (const table of [...remaining]) {
      const referencedByRemaining = [...remaining].some(
        (other) => other !== table && (parents.get(other)?.has(table) ?? false),
      );
      if (referencedByRemaining) continue;
      drops.push(`DROP TABLE IF EXISTS "${table}"`);
      remaining.delete(table);
      progressed = true;
    }
    // Mutual references cannot be ordered away; deferral covers that case.
    if (!progressed) {
      for (const table of [...remaining]) drops.push(`DROP TABLE IF EXISTS "${table}"`);
      remaining.clear();
    }
  }

  if (drops.length === 0) return;
  await env.DB.prepare("PRAGMA defer_foreign_keys = ON").run();
  await env.DB.batch(drops.map((sql) => env.DB.prepare(sql)));
}

/** Apply exactly one real migration file, verbatim. */
async function applyMigration(migrationPrefix: string): Promise<void> {
  const migration = testEnv.TEST_MIGRATIONS.find((m) => m.name.startsWith(migrationPrefix));
  if (!migration) throw new Error(`migration ${migrationPrefix} not found`);
  // Exactly like applyD1Migrations: one D1 batch per migration file.
  await env.DB.batch(migration.queries.map((q) => env.DB.prepare(q)));
}

/** Replay the real migration files, in order, through the named migration. */
async function replayThrough(migrationPrefix: string): Promise<void> {
  const end = testEnv.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith(migrationPrefix));
  if (end === -1) throw new Error(`migration ${migrationPrefix} not found`);
  for (const migration of testEnv.TEST_MIGRATIONS.slice(0, end + 1)) {
    await applyMigration(migration.name);
  }
}

/** Seed the pre-0015 data shapes that must survive the cutover. */
async function seedPre0015Data(): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO users (id, email, name, role, created_at, updated_at) VALUES
      (1, 'admin@x.test', 'Admin', 'admin', '2020-01-01 00:00:00', '2020-01-01 00:00:00'),
      (2, 'customer@x.test', 'Customer', 'customer', '2020-01-02 00:00:00', '2020-01-02 00:00:00')`,
  ).run();
  await env.DB.prepare(
    `INSERT INTO links (id, type, url, title, status, customer_id, source_link_id, created_at, updated_at) VALUES
      (1, 'source', 'https://x.test/source', 'Source A', 'backed_up', 2, NULL, '2020-01-03 00:00:00', '2020-01-03 00:00:00'),
      (2, 'gp_share', 'https://x.test/share', 'Share of A', NULL, NULL, 1, '2020-01-04 00:00:00', '2020-01-04 00:00:00')`,
  ).run();
  await env.DB.prepare(
    `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail, created_at)
     VALUES (1, 'link.create', 'link', '1', '{"title":"Source A"}', '2020-01-05 00:00:00')`,
  ).run();
  await env.DB.prepare(
    `INSERT INTO login_codes
      (email, code_hash, salt, attempts, expires_at, sent_at, window_started_at, window_count, daily_started_at, daily_count)
     VALUES ('customer@x.test', 'hash', 'salt', 0, 1700000000000, 1699999940000, 1699999940000, 1, 1699999940000, 1)`,
  ).run();
  await env.DB.prepare(
    `INSERT INTO login_code_sends (email, code, sent_at) VALUES ('customer@x.test', '123456', 1699999940000)`,
  ).run();
}

/** Rebuild the exact pre-0015 (0014) database with seed data. */
async function buildPre0015(): Promise<void> {
  await resetDatabase();
  await replayThrough("0014_");
  await seedPre0015Data();
}

/** Upgrade path: pre-0015 state -> 0015 -> 0016. */
async function buildUpgradePath(): Promise<void> {
  await buildPre0015();
  await applyMigration("0015_");
  await applyMigration("0016_");
}

/** Fresh path: 0000…0016 on an empty database. */
async function buildFreshPath(): Promise<void> {
  await resetDatabase();
  await replayThrough("0016_");
}

/** Whitespace/quote-insensitive SQL text, so replayed DDL compares stably. */
function normalizeSql(sql: string | null): string {
  if (sql === null) return "";
  return sql
    .replace(/["`]/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([(),])\s*/g, "$1")
    .trim();
}

/** Normalized sqlite_master snapshot of the whole database (allowlist applied). */
async function schemaSnapshot(): Promise<SchemaRow[]> {
  const rows = await env.DB.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_master",
  ).all<SchemaRow>();
  return rows.results
    .filter(
      (row) =>
        !SCHEMA_ALLOWLIST_PREFIXES.some((prefix) => row.name.startsWith(prefix)) &&
        !SCHEMA_ALLOWLIST_NAMES.has(row.name),
    )
    .map((row) => ({
      type: row.type,
      name: row.name,
      tbl_name: row.tbl_name,
      sql: normalizeSql(row.sql),
    }))
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type.localeCompare(b.type)));
}

async function tableNames(): Promise<string[]> {
  const rows = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  ).all<{ name: string }>();
  return rows.results.map((row) => row.name).sort();
}

async function indexNames(table: string): Promise<string[]> {
  const rows = await env.DB.prepare(`PRAGMA index_list("${table}")`).all<{ name: string }>();
  return rows.results.map((row) => row.name).sort();
}

async function columnNames(table: string): Promise<string[]> {
  const rows = await env.DB.prepare(`PRAGMA table_info("${table}")`).all<{ name: string }>();
  return rows.results.map((row) => row.name);
}

async function foreignKeyViolations(): Promise<unknown[]> {
  const rows = await env.DB.prepare("PRAGMA foreign_key_check").all();
  return rows.results;
}

const expectReject = async (stmt: string, ...params: unknown[]) => {
  await expect(
    env.DB.prepare(stmt)
      .bind(...params)
      .run(),
  ).rejects.toThrow();
};

/** Canonical final DDL: what BOTH paths must produce after 0016. */
async function expectCanonicalFinalSchema(): Promise<void> {
  // `users` columns in ALTER TABLE order: the pre-0015 columns, then google_sub.
  expect(await columnNames("users")).toEqual([
    "id",
    "email",
    "name",
    "role",
    "created_at",
    "updated_at",
    "google_sub",
  ]);

  // Unique indexes on email and google_sub survive, plus the single-admin index.
  const usersIndexes = await indexNames("users");
  expect(usersIndexes).toContain("users_email_unique");
  expect(usersIndexes).toContain("users_google_sub_unique");
  expect(usersIndexes).toContain("users_single_admin");

  // users_google_sub_unique really is UNIQUE and really is on google_sub.
  const indexList = await env.DB.prepare("PRAGMA index_list(users)").all<{
    name: string;
    unique: number;
  }>();
  expect(indexList.results.find((row) => row.name === "users_google_sub_unique")?.unique).toBe(1);
  const indexInfo = await env.DB.prepare("PRAGMA index_info(users_google_sub_unique)").all<{
    name: string;
  }>();
  expect(indexInfo.results.map((row) => row.name)).toEqual(["google_sub"]);

  // The role CHECK and the role-immutability trigger survive the upgrade.
  const usersRow = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'",
  ).first<{ sql: string }>();
  expect(usersRow!.sql).toContain("users_role_check");
  expect(
    await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'users_role_immutable'",
    ).first(),
  ).toBeTruthy();

  // The OTP tables (and their indexes) are gone exactly.
  const tables = await tableNames();
  for (const table of OTP_TABLES) expect(tables).not.toContain(table);
  expect(
    await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE name LIKE 'login_code%'",
    ).first(),
  ).toBeNull();

  expect(await foreignKeyViolations()).toEqual([]);
}

describe("0015/0016 upgrade path (data-bearing)", () => {
  it("reconstructs the exact pre-0015 baseline before the cutover", async () => {
    await buildPre0015();

    // users: the 0014 shape, with no google_sub yet.
    expect(await columnNames("users")).toEqual([
      "id",
      "email",
      "name",
      "role",
      "created_at",
      "updated_at",
    ]);
    expect(await indexNames("users")).toEqual(
      expect.arrayContaining(["users_email_unique", "users_single_admin"]),
    );
    expect(await indexNames("users")).not.toContain("users_google_sub_unique");

    // The OTP tables exist with their pre-drop shape and rows.
    const tables = await tableNames();
    for (const table of OTP_TABLES) expect(tables).toContain(table);
    expect(await indexNames("login_code_sends")).toContain("login_code_sends_email_idx");
    expect(
      (await env.DB.prepare("SELECT COUNT(*) n FROM login_codes").first<{ n: number }>())!.n,
    ).toBe(1);
    expect(
      (await env.DB.prepare("SELECT COUNT(*) n FROM login_code_sends").first<{ n: number }>())!.n,
    ).toBe(1);

    // Seed data is in place and the pre-cutover schema is internally consistent.
    expect(
      (await env.DB.prepare("SELECT COUNT(*) n FROM users").first<{ n: number }>())!.n,
    ).toBe(2);
    expect(
      (await env.DB.prepare("SELECT COUNT(*) n FROM links").first<{ n: number }>())!.n,
    ).toBe(2);
    expect(await foreignKeyViolations()).toEqual([]);
  });

  it("produces the canonical final schema and drops the OTP tables", async () => {
    await buildUpgradePath();
    await expectCanonicalFinalSchema();
  });

  it("preserves existing users, links, and audit references with google_sub NULL", async () => {
    await buildUpgradePath();

    const users = await env.DB.prepare(
      "SELECT id, email, name, role, google_sub FROM users ORDER BY id",
    ).all();
    expect(users.results).toEqual([
      { id: 1, email: "admin@x.test", name: "Admin", role: "admin", google_sub: null },
      {
        id: 2,
        email: "customer@x.test",
        name: "Customer",
        role: "customer",
        google_sub: null,
      },
    ]);

    const links = await env.DB.prepare(
      "SELECT id, type, status, customer_id, source_link_id FROM links ORDER BY id",
    ).all();
    expect(links.results).toEqual([
      { id: 1, type: "source", status: "backed_up", customer_id: 2, source_link_id: null },
      { id: 2, type: "gp_share", status: null, customer_id: null, source_link_id: 1 },
    ]);

    const audit = await env.DB.prepare(
      "SELECT actor_user_id, action, entity_type, entity_id FROM audit_log",
    ).all();
    expect(audit.results).toEqual([
      { actor_user_id: 1, action: "link.create", entity_type: "link", entity_id: "1" },
    ]);

    // FK graph still resolves after both migrations.
    expect(await foreignKeyViolations()).toEqual([]);
  });

  it("enforces the google_sub unique index: many NULLs, no duplicate subjects", async () => {
    await buildUpgradePath();

    // Both seeded rows carry NULL google_sub — multiple NULLs are allowed.
    expect(
      (await env.DB.prepare("SELECT COUNT(*) n FROM users WHERE google_sub IS NULL").first<{
        n: number;
      }>())!.n,
    ).toBe(2);

    // Bind distinct subjects (the one-time linking path).
    await env.DB.prepare("UPDATE users SET google_sub = 'sub-admin' WHERE id = 1").run();
    await env.DB.prepare("UPDATE users SET google_sub = 'sub-customer' WHERE id = 2").run();

    // A duplicate non-null subject is rejected on insert…
    await expectReject(
      "INSERT INTO users (email, name, role, google_sub) VALUES ('other@x.test', 'Other', 'customer', 'sub-admin')",
    );
    // …and on update.
    await expectReject("UPDATE users SET google_sub = 'sub-admin' WHERE id = 2");

    // A brand-new NULL row is still allowed (admin pre-created customer).
    await env.DB.prepare(
      "INSERT INTO users (email, name, role) VALUES ('precreated@x.test', 'Pre', 'customer')",
    ).run();
    expect(
      (await env.DB.prepare("SELECT COUNT(*) n FROM users WHERE google_sub IS NULL").first<{
        n: number;
      }>())!.n,
    ).toBe(1);
  });

  it("keeps role_check, single_admin, and role_immutable enforced at runtime", async () => {
    await buildUpgradePath();

    // users_role_check survives the ALTER TABLE.
    await expectReject(
      "INSERT INTO users (email, name, role) VALUES ('owner@x.test', 'Owner', 'owner')",
    );
    // Only one admin may exist.
    await expectReject(
      "INSERT INTO users (email, name, role) VALUES ('second-admin@x.test', 'Second', 'admin')",
    );
    // Roles are immutable once set.
    await expectReject("UPDATE users SET role = 'admin' WHERE id = 2");

    // Legitimate writes still work.
    await env.DB.prepare(
      "INSERT INTO users (email, name, role, google_sub) VALUES ('new@x.test', 'New', 'customer', 'sub-new')",
    ).run();
    await env.DB.prepare("UPDATE users SET name = 'Renamed' WHERE id = 2").run();
  });
});

describe("0000…0016 fresh path", () => {
  it("reaches the same canonical final schema", async () => {
    await buildFreshPath();
    await expectCanonicalFinalSchema();
  });

  it("is schema-identical to the upgraded database", async () => {
    await buildFreshPath();
    const fresh = await schemaSnapshot();
    const freshTables = await tableNames();

    await buildUpgradePath();
    const upgraded = await schemaSnapshot();
    const upgradedTables = await tableNames();

    expect(upgradedTables).toEqual(freshTables);
    expect(upgraded).toEqual(fresh);
    // Guard against a trivially empty comparison.
    expect(fresh.length).toBeGreaterThan(20);
    expect(await foreignKeyViolations()).toEqual([]);
  });

  it("enforces the same google_sub and role invariants", async () => {
    await buildFreshPath();

    await env.DB.prepare(
      "INSERT INTO users (email, name, role) VALUES ('admin@x.test', 'Admin', 'admin')",
    ).run();
    await env.DB.prepare(
      "INSERT INTO users (email, name, role) VALUES ('c1@x.test', 'C1', 'customer')",
    ).run();
    await env.DB.prepare(
      "INSERT INTO users (email, name, role) VALUES ('c2@x.test', 'C2', 'customer')",
    ).run();

    // Multiple NULLs are allowed; a duplicate non-null subject is not.
    expect(
      (await env.DB.prepare("SELECT COUNT(*) n FROM users WHERE google_sub IS NULL").first<{
        n: number;
      }>())!.n,
    ).toBe(3);
    await env.DB.prepare("UPDATE users SET google_sub = 'sub-1' WHERE id = 2").run();
    await expectReject("UPDATE users SET google_sub = 'sub-1' WHERE id = 3");
    await expectReject(
      "INSERT INTO users (email, name, role, google_sub) VALUES ('dup@x.test', 'Dup', 'customer', 'sub-1')",
    );

    await expectReject(
      "INSERT INTO users (email, name, role) VALUES ('bad@x.test', 'Bad', 'owner')",
    );
    await expectReject(
      "INSERT INTO users (email, name, role) VALUES ('admin2@x.test', 'Admin 2', 'admin')",
    );
    await expectReject("UPDATE users SET role = 'admin' WHERE id = 2");
  });
});
