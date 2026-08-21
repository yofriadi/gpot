/// <reference path="../node_modules/@cloudflare/vitest-pool-workers/types/cloudflare-test.d.ts" />
// Upgrade-path tests for migration 0002 (source-of-truth invariants).
//
// The main suite applies ALL migrations to an empty database — it proves the
// resulting schema but never exercises 0002 as an UPGRADE over real data.
// These tests build the pre-0002 state by hand (original 0000/0001 schema:
// set-null self-FK, optional source_link_id, no append-only trigger), seed
// the awkward data shapes (standalone shares holding the HIGHEST ids,
// surviving shares + assignments + audit history), then run 0002's queries
// verbatim from the migrations folder and assert:
//   * remediation: standalone shares + their assignments are discarded
//   * preservation: surviving sources/shares/assignments/ids/audit rows
//   * sequence: the AUTOINCREMENT high-water mark survives (no id reuse
//     that would repoint historical audit_log.entity_id values)
//   * invariants: strengthened CHECK + all new triggers are live
//   * idempotent extras: users_single_admin re-asserted for DBs that ran
//     the original 0001 (before the index was added to that file)

import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";

type MigrationsEnv = { TEST_MIGRATIONS: { name: string; queries: string[] }[] };
const testEnv = env as unknown as MigrationsEnv;

/** The pre-0002 `links` shape: optional source_link_id, set-null self-FK. */
const LEGACY_LINKS_DDL = `
CREATE TABLE \`links\` (
  \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  \`type\` text NOT NULL,
  \`url\` text NOT NULL,
  \`title\` text NOT NULL,
  \`note\` text,
  \`status\` text,
  \`customer_id\` integer,
  \`source_link_id\` integer,
  \`created_at\` text DEFAULT (datetime('now')) NOT NULL,
  \`updated_at\` text DEFAULT (datetime('now')) NOT NULL,
  FOREIGN KEY (\`customer_id\`) REFERENCES \`users\`(\`id\`),
  FOREIGN KEY (\`source_link_id\`) REFERENCES \`links\`(\`id\`) ON UPDATE no action ON DELETE set null
)`;

const LEGACY_CHECKS = [
  "CREATE TRIGGER links_source_status_required_insert BEFORE INSERT ON links WHEN NEW.type = 'source' AND NEW.status IS NULL BEGIN SELECT RAISE(ABORT, 'source links require a status'); END",
  "CREATE TRIGGER links_source_status_required_update BEFORE UPDATE ON links WHEN NEW.type = 'source' AND NEW.status IS NULL BEGIN SELECT RAISE(ABORT, 'source links require a status'); END",
  "CREATE TRIGGER links_type_immutable BEFORE UPDATE ON links WHEN NEW.type <> OLD.type BEGIN SELECT RAISE(ABORT, 'link type is immutable'); END",
];

async function seedLegacyDb() {
  // Reset the database to a PRE-0002 state. setup.ts already applied all
  // migrations (including 0002) and seeded the admin; drop everything it
  // created so this file can build the legacy schema from scratch.
  await env.DB.batch([
    env.DB.prepare("DROP TRIGGER IF EXISTS links_no_delete"),
    env.DB.prepare("DROP TRIGGER IF EXISTS links_source_link_id_immutable"),
    env.DB.prepare("DROP TRIGGER IF EXISTS links_customer_id_immutable"),
    env.DB.prepare("DROP TRIGGER IF EXISTS links_source_status_required_insert"),
    env.DB.prepare("DROP TRIGGER IF EXISTS links_source_status_required_update"),
    env.DB.prepare("DROP TRIGGER IF EXISTS links_source_ref_type_insert"),
    env.DB.prepare("DROP TRIGGER IF EXISTS links_source_ref_type_update"),
    env.DB.prepare("DROP TRIGGER IF EXISTS links_type_immutable"),
    env.DB.prepare("DROP TRIGGER IF EXISTS links_customer_role_insert"),
    env.DB.prepare("DROP TRIGGER IF EXISTS links_customer_role_update"),
    env.DB.prepare("DROP TRIGGER IF EXISTS user_links_target_check_insert"),
    env.DB.prepare("DROP TRIGGER IF EXISTS user_links_target_check_update"),
    env.DB.prepare("DROP TRIGGER IF EXISTS users_role_immutable"),
    env.DB.prepare("DROP TABLE IF EXISTS links_migration_links"),
    env.DB.prepare("DROP TABLE IF EXISTS links_migration_assignments"),
    env.DB.prepare("DROP TABLE IF EXISTS links_migration_sequence"),
    // Order matters under FK enforcement: children first.
    env.DB.prepare("DROP TABLE IF EXISTS audit_log"),
    env.DB.prepare("DROP TABLE IF EXISTS user_links"),
    env.DB.prepare("DROP TABLE IF EXISTS links"),
    env.DB.prepare("DROP TABLE IF EXISTS users"),
  ]);
  // users + user_links + audit_log (as in 0000).
  await env.DB.prepare(
    `CREATE TABLE \`users\` (
      \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      \`email\` text NOT NULL,
      \`name\` text NOT NULL,
      \`role\` text DEFAULT 'customer' NOT NULL,
      \`created_at\` text DEFAULT (datetime('now')) NOT NULL,
      \`updated_at\` text DEFAULT (datetime('now')) NOT NULL
    )`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE \`user_links\` (
      \`user_id\` integer NOT NULL,
      \`link_id\` integer NOT NULL,
      PRIMARY KEY (\`user_id\`, \`link_id\`),
      FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade,
      FOREIGN KEY (\`link_id\`) REFERENCES \`links\`(\`id\`) ON UPDATE no action ON DELETE cascade
    )`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE \`audit_log\` (
      \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      \`actor_user_id\` integer NOT NULL,
      \`action\` text NOT NULL,
      \`entity_type\` text NOT NULL,
      \`entity_id\` text NOT NULL,
      \`detail\` text,
      \`created_at\` text DEFAULT (datetime('now')) NOT NULL,
      FOREIGN KEY (\`actor_user_id\`) REFERENCES \`users\`(\`id\`)
    )`,
  ).run();
  await env.DB.prepare(LEGACY_LINKS_DDL).run();
  for (const ddl of LEGACY_CHECKS) await env.DB.prepare(ddl).run();

  // Users: one admin, two customers.
  await env.DB.prepare(
    "INSERT INTO users (id, email, name, role) VALUES (1, 'admin@x.test', 'Admin', 'admin'), (2, 'c1@x.test', 'C1', 'customer'), (3, 'c2@x.test', 'C2', 'customer')",
  ).run();

  // Legacy link data. IMPORTANT SHAPE: the standalone shares hold the
  // HIGHEST ids (13, 15) — above every surviving row — so the remediation
  // discards the max ids and only the preserved sequence high-water mark
  // can stop them from being handed out again.
  await env.DB.prepare(
    `INSERT INTO links (id, type, url, title, status, customer_id, source_link_id, created_at, updated_at) VALUES
      (1, 'source', 'https://x.test/s1', 'Source A', 'backed_up', 2, NULL, '2020-01-01 00:00:00', '2020-01-01 00:00:00'),
      (2, 'source', 'https://x.test/s2', 'Source B', 'new', 3, NULL, '2020-01-02 00:00:00', '2020-01-02 00:00:00'),
      (3, 'gp_share', 'https://x.test/g1', 'Share of A', NULL, NULL, 1, '2020-01-03 00:00:00', '2020-01-03 00:00:00'),
      (12, 'source', 'https://x.test/s3', 'Source C', 'new', 3, NULL, '2020-01-04 00:00:00', '2020-01-04 00:00:00'),
      (13, 'gp_share', 'https://x.test/g2', 'Standalone high id', NULL, NULL, NULL, '2020-01-05 00:00:00', '2020-01-05 00:00:00'),
      (15, 'gp_share', 'https://x.test/g3', 'Standalone highest id', NULL, NULL, NULL, '2020-01-06 00:00:00', '2020-01-06 00:00:00')`,
  ).run();
  // Sequence high-water mark = 15 (the highest legacy id, a standalone
  // share). sqlite_sequence has no unique constraint on name and survives
  // table drops — clear any stale row from a previous seed before inserting.
  await env.DB.prepare("DELETE FROM sqlite_sequence WHERE name = 'links'").run();
  await env.DB.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('links', 15)").run();

  // Assignments: one to a SURVIVING share (id 3), one to a standalone share
  // (id 13) that must be discarded with it.
  await env.DB.prepare("INSERT INTO user_links (user_id, link_id) VALUES (2, 3), (2, 13)").run();

  // Audit history referencing the standalone share id (entity_id 13) — the
  // reason id reuse would be dangerous.
  await env.DB.prepare(
    "INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, detail) VALUES (1, 'link.create', 'link', '13', '{}')",
  ).run();
}

async function apply0002() {
  const migration = testEnv.TEST_MIGRATIONS.find((m) => m.name.startsWith("0002_"));
  if (!migration) throw new Error("migration 0002 not found");
  // Exactly like applyD1Migrations: one D1 batch per migration file.
  await env.DB.batch(migration.queries.map((q) => env.DB.prepare(q)));
}

const expectReject = async (stmt: string, ...params: unknown[]) => {
  await expect(
    env.DB.prepare(stmt)
      .bind(...params)
      .run(),
  ).rejects.toThrow();
};

beforeEach(seedLegacyDb);

describe("0002 upgrade path (data-bearing)", () => {
  it("remediates standalone shares and preserves everything else", async () => {
    await apply0002();

    // Standalone shares gone; their assignments gone with them.
    expect(
      (await env.DB.prepare(
        "SELECT COUNT(*) n FROM links WHERE type='gp_share' AND source_link_id IS NULL",
      ).first<{ n: number }>())!.n,
    ).toBe(0);
    const assignments = await env.DB.prepare("SELECT user_id, link_id FROM user_links").all<{
      user_id: number;
      link_id: number;
    }>();
    expect(assignments.results).toEqual([{ user_id: 2, link_id: 3 }]);

    // Surviving rows keep their exact ids and shapes.
    const rows = await env.DB.prepare(
      "SELECT id, type, source_link_id, customer_id, status FROM links ORDER BY id",
    ).all();
    expect(rows.results).toEqual([
      { id: 1, type: "source", source_link_id: null, customer_id: 2, status: "backed_up" },
      { id: 2, type: "source", source_link_id: null, customer_id: 3, status: "new" },
      { id: 3, type: "gp_share", source_link_id: 1, customer_id: null, status: null },
      { id: 12, type: "source", source_link_id: null, customer_id: 3, status: "new" },
    ]);

    // Audit history untouched.
    expect(
      (await env.DB.prepare("SELECT COUNT(*) n FROM audit_log WHERE entity_id = '13'").first<{
        n: number;
      }>())!.n,
    ).toBe(1);
  });

  it("never reuses discarded ids: the sequence high-water mark survives", async () => {
    await apply0002();

    // The high-water mark is still 15 even though the surviving max id is
    // only 12 — every id above it belonged to discarded standalone shares.
    const seq = await env.DB.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'links'").first<{
      seq: number;
    }>();
    expect(seq!.seq).toBe(15);

    // The next inserted link gets id 16 — never 13 or 15, which historical
    // audit rows already reference.
    const next = await env.DB.prepare(
      "INSERT INTO links (type, url, title, status, customer_id) VALUES ('source', 'https://x.test/next', 'Next', 'new', 2) RETURNING id",
    ).first<{ id: number }>();
    expect(next!.id).toBe(16);
  });

  it("leaves every new invariant live after the upgrade", async () => {
    await apply0002();

    // Strengthened CHECK: standalone gp_share insert rejected.
    await expectReject(
      "INSERT INTO links (type, url, title) VALUES ('gp_share', 'https://x.test/x', 'X')",
    );

    // Restrictive self-FK shape verified via triggers:
    // append-only (no DELETE), immutable source reference, immutable
    // ownership, immutable type, source status required.
    await expectReject("DELETE FROM links WHERE id = 1");
    await expectReject("UPDATE links SET source_link_id = 2 WHERE id = 3");
    await expectReject("UPDATE links SET customer_id = 3 WHERE id = 1");
    await expectReject("UPDATE links SET type = 'gp_share' WHERE id = 1");
    await expectReject("UPDATE links SET status = NULL WHERE id = 2");

    // Valid writes still work.
    await env.DB.prepare(
      "INSERT INTO links (type, url, title, status, customer_id) VALUES ('source', 'https://x.test/ok', 'Ok', 'new', 2)",
    ).run();
    await env.DB.prepare(
      "INSERT INTO links (type, url, title, source_link_id) VALUES ('gp_share', 'https://x.test/ok2', 'Ok2', 1)",
    ).run();
  });

  it("re-asserts users_single_admin for databases that ran the original 0001", async () => {
    // Legacy seed deliberately does NOT create the index (original 0001).
    expect(
      await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name='users_single_admin'",
      ).first(),
    ).toBeNull();

    await apply0002();

    // Now present, and enforcing.
    expect(
      await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name='users_single_admin'",
      ).first(),
    ).toBeTruthy();
    await expectReject(
      "INSERT INTO users (email, name, role) VALUES ('second@x.test', 'Second', 'admin')",
    );
  });

  it("preserves user_links rows through the 0002 restore", async () => {
    // The rebuild stashes and restores user_links verbatim; the legacy table
    // and its rows survive 0002 intact (0003 drops them later, by design).
    await apply0002();
    const ok = await env.DB.prepare(
      "INSERT INTO user_links (user_id, link_id) VALUES (2, 1)",
    ).run();
    expect(ok).toBeTruthy();
  });

  it("is idempotent for the sequence restore (fresh empty links table)", async () => {
    // Empty the legacy rows entirely — sequence stash falls back to MAX(id)
    // of an empty table; the restore must no-op cleanly.
    await env.DB.prepare("DELETE FROM user_links").run();
    await env.DB.prepare("DROP TRIGGER links_source_status_required_insert").run();
    await env.DB.prepare("DROP TRIGGER links_source_status_required_update").run();
    await env.DB.prepare("DROP TRIGGER links_type_immutable").run();
    await env.DB.prepare("DELETE FROM links").run();
    await apply0002();

    expect((await env.DB.prepare("SELECT COUNT(*) n FROM links").first<{ n: number }>())!.n).toBe(
      0,
    );
    const seqRows = await env.DB.prepare(
      "SELECT COUNT(*) n FROM sqlite_sequence WHERE name='links'",
    ).all<{ n: number }>();
    expect(seqRows.results[0].n).toBeLessThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// 0003 upgrade path: 'new' removal, user_links drop, CHECK tightening.
// ---------------------------------------------------------------------------

async function apply0003() {
  const migration = testEnv.TEST_MIGRATIONS.find((m) => m.name.startsWith("0003_"));
  if (!migration) throw new Error("migration 0003 not found");
  await env.DB.batch(migration.queries.map((q) => env.DB.prepare(q)));
}

describe("0003 upgrade path (data-bearing)", () => {
  beforeEach(async () => {
    // Start from the post-0002 state: apply 0002 over the legacy seed so
    // the 'new' sources, traced shares, and assignments all exist.
    await apply0002();
  });

  it("promotes 'new' sources to 'backing_up' and drops user_links", async () => {
    await apply0003();

    // 'new' sources became 'backing_up'; other statuses untouched.
    const rows = await env.DB.prepare(
      "SELECT id, status FROM links WHERE type = 'source' ORDER BY id",
    ).all<{ id: number; status: string }>();
    const byId = new Map(rows.results.map((r) => [r.id, r.status]));
    expect(byId.get(1)).toBe("backed_up");
    expect(byId.get(2)).toBe("backing_up"); // was 'new'
    expect(byId.get(12)).toBe("backing_up"); // was 'new'

    // user_links is gone entirely.
    expect(
      await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user_links'",
      ).first(),
    ).toBeNull();
  });

  it("keeps every link row, id, and the sequence high-water mark", async () => {
    await apply0003();

    // Same surviving rows as the 0002 test, same ids, same traceability.
    const rows = await env.DB.prepare(
      "SELECT id, type, source_link_id, customer_id, status FROM links ORDER BY id",
    ).all();
    expect(rows.results).toEqual([
      { id: 1, type: "source", source_link_id: null, customer_id: 2, status: "backed_up" },
      { id: 2, type: "source", source_link_id: null, customer_id: 3, status: "backing_up" },
      { id: 3, type: "gp_share", source_link_id: 1, customer_id: null, status: null },
      { id: 12, type: "source", source_link_id: null, customer_id: 3, status: "backing_up" },
    ]);

    const seq = await env.DB.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'links'").first<{
      seq: number;
    }>();
    expect(seq!.seq).toBe(15);
  });

  it("rejects 'new' writes after the upgrade and keeps the triggers live", async () => {
    await apply0003();

    await expectReject(
      "INSERT INTO links (type, url, title, status, customer_id) VALUES ('source', 'https://x.test/n', 'N', 'new', 2)",
    );
    await expectReject("UPDATE links SET status = 'new' WHERE id = 2");

    // Valid writes still work; append-only and immutability stay live.
    await env.DB.prepare(
      "INSERT INTO links (type, url, title, status, customer_id) VALUES ('source', 'https://x.test/ok', 'Ok', 'backing_up', 2)",
    ).run();
    await expectReject("DELETE FROM links WHERE id = 1");
    await expectReject("UPDATE links SET source_link_id = 2 WHERE id = 3");
    await expectReject("UPDATE links SET customer_id = 3 WHERE id = 1");
    await expectReject("UPDATE links SET status = NULL WHERE id = 2");
  });
});
