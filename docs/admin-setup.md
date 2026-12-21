# Admin Account Setup

## How admin assignment works

`gpot` enforces a single, immutable admin account at the database level ([`migrations/0000_init.sql`](../migrations/0000_init.sql)):

- **Single admin**: `users_single_admin` unique partial index (`WHERE role = 'admin'`) allows at most one `admin` row.
- **Immutable role**: `users_role_immutable` trigger rejects any `UPDATE` that changes `users.role` (`user role is immutable`).
- **Google OAuth resolution** ([`src/routes/auth.ts`](../src/routes/auth.ts)):
  - `findOrLinkAccount` matches by `google_sub` first, then by verified `email` when `google_sub IS NULL` (linking the pre-seeded admin row on first sign-in while preserving `role = 'admin'`).
  - If no matching row exists, `createSelfSignupUser` creates a new `customer` row.

Because of this, **the admin row must be seeded before signing in with that email**. Signing in first creates a `customer` row that cannot be updated to `admin` and blocks `seed` with a unique-email error.

## Why admin seeding is not a SQL migration

[`vitest.config.ts`](../vitest.config.ts) loads every `.sql` file in `migrations/`, and [`test/setup.ts`](../test/setup.ts) seeds `admin@gpot.test` only when no admin row exists yet. Putting a personal admin `INSERT` inside `migrations/` would cause tests to skip `admin@gpot.test` and fail admin test suites.

Use [`scripts/seed.mjs`](../scripts/seed.mjs) instead (`pnpm run db:seed` / `pnpm run db:seed:remote`).

## Production setup (`--remote`)

Run migrations first, then seed the admin account **before** signing in on the production domain:

```bash
pnpm run db:migrate:remote
pnpm run db:seed:remote -- --email yofriadiyahya@gmail.com --name "Yofriadi Yahya"
```

Verify the seeded row:

```bash
cf d1 query 93ba45de-ded8-469c-9fd4-98ada48932a4 --sql "SELECT id, email, name, role, google_sub FROM users WHERE role = 'admin';"
```

## Local setup (`--local`)

```bash
pnpm run db:migrate
pnpm run db:seed -- --email yofriadiyahya@gmail.com --name "Yofriadi Yahya"
```

## Recovery if you signed in before seeding

If you already signed in with Google before running the seed script, your email exists in `users` with `role = 'customer'`:

1. Check for any referencing rows (e.g., `links` or `audit_log`) for that user's `id`.
2. Delete the `audit_log` rows referencing `actor_user_id` (if it's a fresh account with only the self-signup `user.create` entry) and delete the `customer` row from `users`:
   ```bash
   cf d1 query 93ba45de-ded8-469c-9fd4-98ada48932a4 --sql "DELETE FROM audit_log WHERE actor_user_id = <USER_ID>; DELETE FROM users WHERE id = <USER_ID>;"
   ```
   *(For the local dev database, use `pnpm run db:sql --sql "…"` instead — the cf CLI's `d1 query` is remote-only.)*
3. Re-run `pnpm run db:seed` (or `pnpm run db:seed:remote`) with the admin email and name.
4. Log out and sign back in with Google so the KV session (`gpot_session`) is re-issued with `role: "admin"`.
