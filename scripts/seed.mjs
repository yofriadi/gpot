#!/usr/bin/env node
/**
 * Seeds the admin account. Idempotent: exits without change when an admin
 * already exists (there is exactly one admin — design D6).
 *
 * Usage:
 *   pnpm run db:seed                   # local D1 (wrangler --local)
 *   pnpm run db:seed:remote            # production D1
 *   node scripts/seed.mjs --local --email a@b.c --name "Admin"
 *   node scripts/seed.mjs --local --persist-to /tmp/gpot-seed-check \
 *     --email a@b.c --name "Admin"     # isolated local D1 state dir
 *
 * `--persist-to <dir>` is forwarded verbatim to every `wrangler d1 execute`
 * invocation, so the seed can be rehearsed against a throwaway D1 state
 * directory without reading from or writing to the default `.wrangler/state`.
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

const args = process.argv.slice(2);
const remote = args.includes("--remote");
const flagArgs = (name) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : null;
};

const emailArg = flagArgs("email");
const nameArg = flagArgs("name");
const persistToArg = flagArgs("persist-to");
// Forwarded to every wrangler d1 invocation: rehearsing the seed against a
// throwaway state directory must never touch the default `.wrangler/state`.
const persistArgs = persistToArg ? ["--persist-to", persistToArg] : [];

function prompt(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return rl.question(question).finally(() => rl.close());
}

/** Runs SQL against D1 via wrangler; returns parsed rows (SELECT) or null. */
function d1(sql) {
  const run = spawnSync(
    "npx",
    [
      "wrangler",
      "d1",
      "execute",
      "gpot",
      remote ? "--remote" : "--local",
      ...persistArgs,
      "--json",
      "--command",
      sql,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (run.status !== 0) {
    throw new Error(`wrangler d1 execute failed:\n${run.stderr || run.stdout}`);
  }
  try {
    const parsed = JSON.parse(run.stdout);
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    return first?.results ?? null;
  } catch {
    return null; // non-JSON output (plain success message for writes)
  }
}

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const email = (emailArg ?? (await prompt("Admin email: "))).trim().toLowerCase();
if (email.length === 0) fail("Email is required.");
if (email.length > EMAIL_MAX) fail(`Email must be at most ${EMAIL_MAX} characters.`);
if (!EMAIL_RE.test(email)) fail("Invalid email.");

const name = (nameArg ?? (await prompt("Admin name: "))).trim();
if (name.length === 0) fail("Name is required.");
if (name.length > NAME_MAX) fail(`Name must be at most ${NAME_MAX} characters.`);

// Idempotency: skip when an admin already exists.
const rows = d1(`SELECT id, email FROM users WHERE role = 'admin' LIMIT 1;`);
if (Array.isArray(rows) && rows.length > 0) {
  console.log(`Admin already exists (${rows[0].email}, id ${rows[0].id}) — nothing to do.`);
  process.exit(0);
}

const q = (s) => `'${s.replace(/'/g, "''")}'`;
d1(`INSERT INTO users (email, name, role) VALUES (${q(email)}, ${q(name)}, 'admin');`);

// Verify the seeded admin exists (catches silent write failures).
const verify = d1(`SELECT id FROM users WHERE email = ${q(email)} AND role = 'admin' LIMIT 1;`);
if (!Array.isArray(verify) || verify.length === 0) {
  fail("Seed verification failed — admin row not found after insert.");
}

console.log(`Seeded admin ${email}.`);
