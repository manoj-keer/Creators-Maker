import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { getConfig } from '../config/env.ts';

const MIGRATION_LOCK_KEY = 428190441;

export async function runDatabaseMigrations(options?: {
  dryRun?: boolean;
}): Promise<{ applied: boolean; version: string; mode: 'postgresql' | 'dry_run' }> {
  const dryRun = Boolean(options?.dryRun);
  const schemaPath = path.resolve(process.cwd(), 'server/db/schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');

  if (dryRun) {
    if (!sql.trim() || !sql.includes('CREATE TABLE IF NOT EXISTS')) {
      throw new Error('Schema SQL file is empty or invalid.');
    }
    return {
      applied: false,
      version: '2026_01_initial_production_schema',
      mode: 'dry_run',
    };
  }

  const { databaseUrl } = getConfig();
  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL is not configured. Set DATABASE_URL to your Neon PostgreSQL connection string before running migrations.'
    );
  }

  const requiresSsl =
    databaseUrl.includes('sslmode=require') ||
    databaseUrl.includes('neon.tech') ||
    databaseUrl.includes('supabase.co');

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 15000,
    ssl: requiresSsl
      ? { rejectUnauthorized: process.env.PGSSLREJECTUNAUTHORIZED !== 'false' }
      : undefined,
  });

  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    return {
      applied: true,
      version:  '2026_01_initial_production_schema',
      mode: 'postgresql',
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await client
      .query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY])
      .catch(() => undefined);
    client.release();
    await pool.end();
  }
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(process.cwd(), 'server/db/migrate.ts');

if (invokedDirectly) {
  const dryRun = process.argv.includes('--dry-run');
  runDatabaseMigrations({ dryRun })
    .then((result) => {
      console.log(
        dryRun
          ? `[DB Migrate] Dry run validated schema.sql (${result.version}).`
          : `[DB Migrate] Successfully applied safe idempotent migrations (${result.version}).`
      );
      process.exit(0);
    })
    .catch((err) => {
      console.error(
        '[DB Migrate] Migration failed:',
        err instanceof Error ? err.message : String(err)
      );
      process.exit(1);
    });
}
