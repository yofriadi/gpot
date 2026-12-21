#!/usr/bin/env node
/**
 * Runs SQL against the local dev D1 database — the arbitrary-SQL counterpart
 * to `cf d1 migrations apply --local` (the cf CLI's `d1 query` is remote-only).
 * Opens the same miniflare-backed instance that `pnpm run dev` uses, so this
 * sees exactly the local dev database (or the state root given via
 * --persist-to, for isolated rehearsals).
 *
 * Usage:
 *   node scripts/d1-local.mjs --sql "SELECT COUNT(*) AS n FROM users;"
 *   node scripts/d1-local.mjs --file backup.sql
 *   node scripts/d1-local.mjs --persist-to /tmp/gpot-restore-check --file backup.sql
 *   node scripts/d1-local.mjs --persist-to /tmp/gpot-restore-check \
 *     --restore pre-cutover-rows.json --tables users,ledger_entries,quotes,payments
 *
 * SELECTs print JSON rows; other statements run silently (exit 0 on success,
 * nonzero on any failure). Multiple semicolon-separated statements run as a
 * D1 batch. --restore replays a `cf d1 query` JSON snapshot (billing runbook
 * §7.3) into the given tables, in statement order.
 */
import { readFileSync } from "node:fs";
import process from "node:process";

import { openLocalD1 } from "./lib/local-d1.mjs";

const args = process.argv.slice(2);
const flagArgs = (name) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : null;
};

const sqlFlag = flagArgs("sql");
const fileFlag = flagArgs("file");
const restoreFlag = flagArgs("restore");
const tablesFlag = flagArgs("tables");
const persistTo = flagArgs("persist-to") ?? ".cloudflare/state";

if (!sqlFlag && !fileFlag && !restoreFlag) {
  console.error("Provide --sql <statement>, --file <path>, or --restore <snapshot>.");
  process.exit(1);
}
if (Boolean(sqlFlag) + Boolean(fileFlag) + Boolean(restoreFlag) > 1) {
  console.error("Provide only one of --sql, --file, --restore.");
  process.exit(1);
}
if (restoreFlag && !tablesFlag) {
  console.error("--restore requires --tables <comma-separated names in snapshot order>.");
  process.exit(1);
}

const sql = sqlFlag ?? (fileFlag ? readFileSync(fileFlag, "utf8") : null);

/** Escapes a JS value as a SQLite literal. */
const lit = (v) =>
  v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`;

const { db, dispose } = await openLocalD1({ persistTo });
try {
  if (restoreFlag) {
    const tables = tablesFlag.split(",").map((t) => t.trim()).filter(Boolean);
    const parsed = JSON.parse(readFileSync(restoreFlag, "utf8"));
    // Accepts both snapshot shapes: cf d1 query's [{results: [...], success,
    // meta}] wrapper (zipped with --tables in statement order) and d1-local's
    // plain row array (single table = tables[0]).
    const groups = Array.isArray(parsed) && parsed[0] && !Array.isArray(parsed[0]) && "results" in parsed[0]
      ? parsed.map((res, i) => ({ rows: res?.results ?? [], table: tables[i] }))
      : [{ rows: Array.isArray(parsed) ? parsed : [parsed], table: tables[0] }];
    const statements = groups.flatMap(({ rows, table }) => {
      if (!table) throw new Error("Snapshot has more statements than --tables entries.");
      return rows.map((row) => {
        const cols = Object.keys(row);
        return `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map((c) => lit(row[c])).join(", ")});`;
      });
    });
    console.error(`Restoring ${statements.length} rows into ${tables.join(", ")}…`);
    for (let i = 0; i < statements.length; i += 50) {
      await db.batch(statements.slice(i, i + 50).map((s) => db.prepare(s)));
    }
    console.error("Restore complete.");
  } else {
    const statements = sql
      .split(/;\s*(?:$|\n)/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.startsWith("--"));
    if (statements.length === 0) {
      console.error("No SQL statements found.");
      process.exit(1);
    }
    if (statements.length === 1) {
      const stmt = db.prepare(statements[0]);
      const isSelect = /^\s*(SELECT|WITH|PRAGMA|EXPLAIN)/i.test(statements[0]);
      const result = isSelect ? await stmt.all() : await stmt.run();
      if (isSelect) console.log(JSON.stringify(result.results, null, 2));
    } else {
      await db.batch(statements.map((s) => db.prepare(s)));
    }
  }
} finally {
  await dispose();
}
