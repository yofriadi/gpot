#!/usr/bin/env node
/**
 * Seeds the admin account. Idempotent: exits without change when an admin
 * already exists (there is exactly one admin — design D6).
 *
 * Usage:
 *   pnpm run db:seed                   # local D1 (.cloudflare/state)
 *   pnpm run db:seed:remote            # production D1
 *   node scripts/seed.mjs --local --email a@b.c --name "Admin"
 *   node scripts/seed.mjs --local --persist-to /tmp/gpot-seed-check \
 *     --email a@b.c --name "Admin"     # isolated local D1 state dir
 *
 * --remote runs SQL through the Cloudflare API (`cf d1 query`); --local opens
 * the same miniflare-backed D1 instance that `pnpm run dev` and
 * `pnpm run db:migrate` use, so the seed sees exactly the local dev database.
 *
 * `--persist-to <dir>` is the local state root (default `.cloudflare/state`),
 * letting the seed be rehearsed against a throwaway D1 state directory
 * without reading from or writing to the default one.
 *
 * Prompts for email/name when not supplied via flags. Validation mirrors the
 * application's limits (auth route: email ≤ 254; users route: name ≤ 200) so
 * a seeded admin can always actually log in. Every failure exits nonzero.
 */
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import process from "node:process";

const EMAIL_MAX = 254;
const NAME_MAX = 200;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Must match cloudflare.config.ts (the `cf d1 migrations` scripts use the
// database UUID directly, which the API accepts and names do not).
import { D1_DATABASE_ID, openLocalD1 } from "./lib/local-d1.mjs";

const args = process.argv.slice(2);
const remote = args.includes("--remote");
const flagArgs = (name) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : null;
};

const emailArg = flagArgs("email");
const nameArg = flagArgs("name");
const persistToArg = flagArgs("persist-to");
const persistRoot = persistToArg ?? ".cloudflare/state";

function prompt(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return rl.question(question).finally(() => rl.close());
}

// Lazy shared local D1 handle: one miniflare instance for the whole run
// (spinning workerd up per statement would be wasteful).
let localDbPromise = null;
function getLocalDb() {
  if (!localDbPromise) {
    localDbPromise = openLocalD1({ persistTo: persistRoot });
  }
  return localDbPromise;
}

/** Extracts the results array from cf's JSON output: [{results, success, meta}]. */
function parseCfResults(stdout) {
  const start = stdout.indexOf("[");
  if (start === -1) return null;
  try {
    const parsed = JSON.parse(stdout.slice(start));
    return Array.isArray(parsed) ? (parsed[0]?.results ?? null) : null;
  } catch {
    return null;
  }
}

/** Runs SQL against D1; returns parsed rows (SELECT) or null. */
async function d1(sql) {
  if (remote) {
    const run = spawnSync(
      "npx",
      ["cf", "d1", "query", D1_DATABASE_ID, "--sql", sql],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    if (run.status !== 0) {
      throw new Error(`cf d1 query failed:\n${run.stderr || run.stdout}`);
    }
    return parseCfResults(run.stdout);
  }
  const { db } = await getLocalDb();
  const trimmed = sql.trim().toUpperCase();
  if (trimmed.startsWith("SELECT")) {
    const { results } = await db.prepare(sql).all();
    return results;
  }
  await db.prepare(sql).run();
  return null;
}

/** Disposes the shared local miniflare instance (stops the workerd child). */
async function shutdown(code) {
  if (localDbPromise) {
    try {
      const { dispose } = await localDbPromise;
      await dispose();
    } catch {
      // dispose best-effort — exit code must reflect the seed outcome
    }
  }
  process.exit(code);
}

const fail = (message) => {
  console.error(message);
  void shutdown(1);
};

const email = (emailArg ?? (await prompt("Admin email: "))).trim().toLowerCase();
if (email.length === 0) fail("Email is required.");
if (email.length > EMAIL_MAX) fail(`Email must be at most ${EMAIL_MAX} characters.`);
if (!EMAIL_RE.test(email)) fail("Invalid email.");

const name = (nameArg ?? (await prompt("Admin name: "))).trim();
if (name.length === 0) fail("Name is required.");
if (name.length > NAME_MAX) fail(`Name must be at most ${NAME_MAX} characters.`);

// Idempotency: skip when an admin already exists.
const rows = await d1(`SELECT id, email FROM users WHERE role = 'admin' LIMIT 1;`);
if (Array.isArray(rows) && rows.length > 0) {
  console.log(`Admin already exists (${rows[0].email}, id ${rows[0].id}) — nothing to do.`);
  await shutdown(0);
}

const q = (s) => `'${s.replace(/'/g, "''")}'`;
await d1(`INSERT INTO users (email, name, role) VALUES (${q(email)}, ${q(name)}, 'admin');`);

// Verify the seeded admin exists (catches silent write failures).
const verify = await d1(`SELECT id FROM users WHERE email = ${q(email)} AND role = 'admin' LIMIT 1;`);
if (!Array.isArray(verify) || verify.length === 0) {
  fail("Seed verification failed — admin row not found after insert.");
}

console.log(`Seeded admin ${email}.`);
await shutdown(0);
