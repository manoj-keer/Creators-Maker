/**
 * Standalone YouTube schema migration CLI (mirrors migrate.ts conventions).
 *
 * Usage:
 *   npm run db:migrate:youtube            # apply (idempotent)
 *   npm run db:migrate:youtube -- --dry-run
 *
 * The YouTube router also self-ensures this schema at startup, so this CLI
 * is for explicit/CI use. Never touches schema.sql or Meta tables.
 */
import { Pool } from 'pg';
import {
  YOUTUBE_SCHEMA_SQL,
  YOUTUBE_SCHEMA_VERSION,
} from './youtubeSchema.ts';

const YOUTUBE_MIGRATION_LOCK_KEY = 428190442;

export async function runYoutubeMigrations(options?: {
  dryRun?: boolean;
}): Promise<{ applied: boolean; version: string }> {
  const dryRun = Boolean(options?.dryRun);
  if (dryRun) {
    if (
      !YOUTUBE_SCHEMA_SQL.trim() ||
      !YOUTUBE_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS youtube_accounts') ||
      !YOUTUBE_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS youtube_uploads') ||
      !YOUTUBE_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS youtube_analytics_cache')
    ) {
      throw new Error('YouTube schema SQL is empty or invalid.');
    }
    return { applied: false, version: YOUTUBE_SCHEMA_VERSION };
  }

  const databaseUrl = (process.env.DATABASE_URL || '').trim();
  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL is not configured. Set DATABASE_URL before running YouTube migrations.'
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
    await client.query('SELECT pg_advisory_lock($1)', [YOUTUBE_MIGRATION_LOCK_KEY]);
    await client.query('BEGIN');
    await client.query(YOUTUBE_SCHEMA_SQL);
    await client.query('COMMIT');
    return { applied: true, version: YOUTUBE_SCHEMA_VERSION };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await client
      .query('SELECT pg_advisory_unlock($1)', [YOUTUBE_MIGRATION_LOCK_KEY])
      .catch(() => undefined);
    client.release();
    await pool.end();
  }
}

const invokedDirectly =
  process.argv[1] &&
  (process.argv[1].endsWith('migrateYoutube.ts') ||
    process.argv[1].endsWith('migrateYoutube.js'));

if (invokedDirectly) {
  const dryRun = process.argv.includes('--dry-run');
  runYoutubeMigrations({ dryRun })
    .then((result) => {
      console.log(
        dryRun
          ? `[DB Migrate:YouTube] Dry run validated YouTube schema (${result.version}).`
          : `[DB Migrate:YouTube] Successfully applied YouTube schema (${result.version}).`
      );
      process.exit(0);
    })
    .catch((err) => {
      console.error(
        '[DB Migrate:YouTube] Migration failed:',
        err instanceof Error ? err.message : String(err)
      );
      process.exit(1);
    });
}
