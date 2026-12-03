/**
 * Standalone Unified Publisher schema migration CLI (mirrors migrateYoutube.ts).
 *
 * Usage:
 *   npm run db:migrate:unified            # apply (idempotent)
 *   npm run db:migrate:unified -- --dry-run
 *
 * Creates ONLY the three unified_* tables. Never touches schema.sql, Meta
 * tables, or YouTube tables. Rollback: DROP TABLE IF EXISTS
 * unified_publish_legs, unified_platform_content, unified_publish_groups
 * (loses only unified-publisher drafts/history).
 */
import { Pool } from 'pg';
import {
  UNIFIED_SCHEMA_SQL,
  UNIFIED_SCHEMA_VERSION,
} from './unifiedSchema.ts';

const UNIFIED_MIGRATION_LOCK_KEY = 428190443;

export async function runUnifiedMigrations(options?: {
  dryRun?: boolean;
}): Promise<{ applied: boolean; version: string }> {
  const dryRun = Boolean(options?.dryRun);
  if (dryRun) {
    if (
      !UNIFIED_SCHEMA_SQL.trim() ||
      !UNIFIED_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS unified_publish_groups') ||
      !UNIFIED_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS unified_platform_content') ||
      !UNIFIED_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS unified_publish_legs') ||
      /ALTER TABLE|DROP TABLE/i.test(UNIFIED_SCHEMA_SQL)
    ) {
      throw new Error('Unified schema SQL is empty, invalid, or not purely additive.');
    }
    return { applied: false, version: UNIFIED_SCHEMA_VERSION };
  }

  const databaseUrl = (process.env.DATABASE_URL || '').trim();
  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL is not configured. Set DATABASE_URL before running Unified migrations.'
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
    await client.query('SELECT pg_advisory_lock($1)', [UNIFIED_MIGRATION_LOCK_KEY]);
    await client.query('BEGIN');
    await client.query(UNIFIED_SCHEMA_SQL);
    await client.query('COMMIT');
    return { applied: true, version: UNIFIED_SCHEMA_VERSION };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await client
      .query('SELECT pg_advisory_unlock($1)', [UNIFIED_MIGRATION_LOCK_KEY])
      .catch(() => undefined);
    client.release();
    await pool.end();
  }
}

const invokedDirectly =
  process.argv[1] &&
  (process.argv[1].endsWith('migrateUnified.ts') ||
    process.argv[1].endsWith('migrateUnified.js'));

if (invokedDirectly) {
  const dryRun = process.argv.includes('--dry-run');
  runUnifiedMigrations({ dryRun })
    .then((result) => {
      console.log(
        dryRun
          ? `[DB Migrate:Unified] Dry run validated unified schema (${result.version}).`
          : `[DB Migrate:Unified] Successfully applied unified schema (${result.version}).`
      );
      process.exit(0);
    })
    .catch((err) => {
      console.error(
        '[DB Migrate:Unified] Migration failed:',
        err instanceof Error ? err.message : String(err)
      );
      process.exit(1);
    });
}
