# Creator's Maker (CM Studio) — Database Migrations & Integrity Guide

## 1. Schema & Migration Strategy
Creator's Maker uses **Neon PostgreSQL** (`server/db/schema.sql`) with an idempotent, non-destructive migration runner (`server/db/migrate.ts`).

### Safety Guarantees
- **Non-Destructive DDL**: Every table, column, constraint, and index uses `CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, and `DO $$ IF NOT EXISTS (...) THEN ALTER TABLE ... ADD CONSTRAINT ... END IF; $$`.
- **No Destructive Boot Resets**: `server/db/schema.sql` never drops tables, truncates rows, or drops/recreates constraints on boot.
- **Advisory Locking**: `npm run db:migrate` acquires a PostgreSQL transaction-safe advisory lock (`pg_advisory_lock`) and wraps execution in `BEGIN ... COMMIT` (with automatic `ROLLBACK` on error), preventing concurrent deploys from racing on DDL.
- **Migration Tracking**: Applied migrations are recorded in `schema_migrations (id, description, applied_at)`.
- **Case-Insensitive Unique Emails**: `idx_users_email_lower` enforces uniqueness on `LOWER(email)` alongside the `UNIQUE` constraint on `email`.
- **Publishing Job Integrity**:
  - `idx_publishing_jobs_idempotency` enforces unique non-empty `idempotency_key` values.
  - `idx_publishing_jobs_processing_lock` accelerates stale lock recovery queries.
  - `claimPublishingJobForProcessing` and `claimDuePublishingJobs` use atomic `UPDATE ... WHERE status IN (...) RETURNING *` + `FOR UPDATE SKIP LOCKED` to eliminate duplicate publishing races.

---

## 2. Running Migrations

### Dry-Run Validation (Safe Anywhere — No Database Writes)
```bash
npm run db:migrate:dry-run
```
Reads `server/db/schema.sql`, parses statement boundaries, and reports the number of SQL statements ready to apply.

### Apply Migrations to Neon PostgreSQL
```bash
DATABASE_URL="postgresql://<user>:<pass>@<host>-pooler.<region>.aws.neon.tech/neondb?sslmode=require" npm run db:migrate
```

---

## 3. Adding Future Schema Changes
1. Append a new idempotent SQL block to `server/db/schema.sql` (or versioned migration file) using `IF NOT EXISTS` guards.
2. Add a corresponding `INSERT INTO schema_migrations (id, description) VALUES ('002_...', '...') ON CONFLICT (id) DO NOTHING;`.
3. Never drop or rename live columns in a single deploy—use expand-and-contract (add new column -> backfill -> deploy reader/writer -> remove old column in a later release).
4. Test locally with `npm run db:migrate:dry-run` and against a **Neon database branch** before applying to production `main`.

---

## 4. Backup & Rollback Playbook (Neon)
1. **Point-in-Time Recovery (PITR)**: Neon retains continuous WAL history so you can branch or restore to any second prior to a faulty change.
2. **Pre-Release Branching**: Before major schema changes, create a Neon branch from `main`, run `npm run db:migrate` on the branch, and run smoke tests before migrating production.
3. **Code Rollback**: Because migrations are additive and backwards-compatible, rolling back the Render backend release to the previous Git commit will continue operating cleanly against the migrated schema.
