/**
 * Isolated YouTube repository — own pg pool, workspace-scoped queries only.
 *
 * Never imports the Meta repository. Every read/write is constrained by
 * workspace_id (IDOR protection). For tests, pass an explicit client
 * ({ query }) to any function instead of using the live pool.
 */
import crypto from 'crypto';
import { Pool } from 'pg';
import {
  YOUTUBE_SCHEMA_SQL,
  type YoutubeAccountRecord,
  type YoutubeAnalyticsCacheRecord,
  type YoutubeUploadRecord,
} from './youtubeSchema.ts';

export interface YoutubeDbClient {
  query(
    text: string,
    params?: unknown[]
  ): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
}

let ytPool: Pool | null = null;

function getYoutubePool(): Pool {
  if (!ytPool) {
    const connectionString = (process.env.DATABASE_URL || '').trim();
    if (!connectionString) {
      throw new Error(
        'DATABASE_URL is not configured. YouTube persistence requires PostgreSQL.'
      );
    }
    const requiresSsl =
      connectionString.includes('sslmode=require') ||
      connectionString.includes('neon.tech') ||
      connectionString.includes('supabase.co');
    ytPool = new Pool({
      connectionString,
      max: 4,
      connectionTimeoutMillis: 15000,
      ssl: requiresSsl
        ? { rejectUnauthorized: process.env.PGSSLREJECTUNAUTHORIZED !== 'false' }
        : undefined,
    });
    ytPool.on('error', () => {
      // Prevent unhandled pool errors from crashing the process; individual
      // query failures still propagate to callers.
    });
  }
  return ytPool;
}

function clientOrPool(client?: YoutubeDbClient): YoutubeDbClient {
  return client || getYoutubePool();
}

export function generateYoutubeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

export async function ensureYoutubeSchema(
  client?: YoutubeDbClient
): Promise<void> {
  await clientOrPool(client).query(YOUTUBE_SCHEMA_SQL);
}

export async function closeYoutubePool(): Promise<void> {
  if (ytPool) {
    const pool = ytPool;
    ytPool = null;
    await pool.end().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export interface UpsertYoutubeAccountInput {
  workspaceId: string;
  channelId: string;
  channelTitle: string;
  channelThumbnail: string;
  encryptedAccessToken: string;
  encryptedRefreshToken: string;
  tokenExpiresAt: Date | null;
  scopes: string;
}

export async function upsertYoutubeAccount(
  input: UpsertYoutubeAccountInput,
  client?: YoutubeDbClient
): Promise<YoutubeAccountRecord> {
  const db = clientOrPool(client);
  const id = generateYoutubeId('yta');
  const { rows } = await db.query(
    `INSERT INTO youtube_accounts
       (id, workspace_id, channel_id, channel_title, channel_thumbnail,
        encrypted_access_token, encrypted_refresh_token, token_expires_at,
        scopes, connection_status, last_error, connected_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'connected',NULL,NOW(),NOW())
     ON CONFLICT (workspace_id, channel_id) DO UPDATE SET
       channel_title = EXCLUDED.channel_title,
       channel_thumbnail = EXCLUDED.channel_thumbnail,
       encrypted_access_token = EXCLUDED.encrypted_access_token,
       encrypted_refresh_token = EXCLUDED.encrypted_refresh_token,
       token_expires_at = EXCLUDED.token_expires_at,
       scopes = EXCLUDED.scopes,
       connection_status = 'connected',
       last_error = NULL,
       connected_at = NOW(),
       updated_at = NOW()
     RETURNING *`,
    [
      id,
      input.workspaceId,
      input.channelId,
      input.channelTitle,
      input.channelThumbnail,
      input.encryptedAccessToken,
      input.encryptedRefreshToken,
      input.tokenExpiresAt ? input.tokenExpiresAt.toISOString() : null,
      input.scopes,
    ]
  );
  return rows[0] as unknown as YoutubeAccountRecord;
}

export async function listYoutubeAccounts(
  workspaceId: string,
  client?: YoutubeDbClient
): Promise<YoutubeAccountRecord[]> {
  const { rows } = await clientOrPool(client).query(
    'SELECT * FROM youtube_accounts WHERE workspace_id = $1 ORDER BY connected_at DESC',
    [workspaceId]
  );
  return rows as unknown as YoutubeAccountRecord[];
}

export async function getYoutubeAccountById(
  workspaceId: string,
  accountId: string,
  client?: YoutubeDbClient
): Promise<YoutubeAccountRecord | null> {
  const { rows } = await clientOrPool(client).query(
    'SELECT * FROM youtube_accounts WHERE workspace_id = $1 AND id = $2 LIMIT 1',
    [workspaceId, accountId]
  );
  return (rows[0] as unknown as YoutubeAccountRecord) || null;
}

export async function updateYoutubeAccountTokens(
  workspaceId: string,
  accountId: string,
  patch: {
    encryptedAccessToken: string;
    encryptedRefreshToken?: string;
    tokenExpiresAt: Date | null;
    scopes?: string;
  },
  client?: YoutubeDbClient
): Promise<void> {
  await clientOrPool(client).query(
    `UPDATE youtube_accounts SET
       encrypted_access_token = $3,
       encrypted_refresh_token = COALESCE($4, encrypted_refresh_token),
       token_expires_at = $5,
       scopes = COALESCE($6, scopes),
       connection_status = 'connected',
       last_error = NULL,
       updated_at = NOW()
     WHERE workspace_id = $1 AND id = $2`,
    [
      workspaceId,
      accountId,
      patch.encryptedAccessToken,
      patch.encryptedRefreshToken || null,
      patch.tokenExpiresAt ? patch.tokenExpiresAt.toISOString() : null,
      patch.scopes || null,
    ]
  );
}

export async function markYoutubeAccountStatus(
  workspaceId: string,
  accountId: string,
  status: string,
  lastError: string | null,
  client?: YoutubeDbClient
): Promise<void> {
  await clientOrPool(client).query(
    `UPDATE youtube_accounts SET connection_status = $3, last_error = $4, updated_at = NOW()
     WHERE workspace_id = $1 AND id = $2`,
    [workspaceId, accountId, status, lastError]
  );
}

export async function deleteYoutubeAccount(
  workspaceId: string,
  accountId: string,
  client?: YoutubeDbClient
): Promise<boolean> {
  const result = await clientOrPool(client).query(
    'DELETE FROM youtube_accounts WHERE workspace_id = $1 AND id = $2',
    [workspaceId, accountId]
  );
  return (result.rowCount || 0) > 0;
}

// ---------------------------------------------------------------------------
// Uploads
// ---------------------------------------------------------------------------

export interface CreateYoutubeUploadInput {
  workspaceId: string;
  youtubeAccountId: string;
  channelId: string;
  channelTitle: string;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacyStatus: string;
  publishAt: Date | null;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
}

export async function createYoutubeUpload(
  input: CreateYoutubeUploadInput,
  client?: YoutubeDbClient
): Promise<YoutubeUploadRecord> {
  const id = generateYoutubeId('ytu');
  const { rows } = await clientOrPool(client).query(
    `INSERT INTO youtube_uploads
       (id, workspace_id, youtube_account_id, channel_id, channel_title,
        title, description, tags_json, category_id, privacy_status, publish_at,
        file_name, mime_type, file_size_bytes, duration_seconds, width, height,
        upload_status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'queued')
     RETURNING *`,
    [
      id,
      input.workspaceId,
      input.youtubeAccountId,
      input.channelId,
      input.channelTitle,
      input.title,
      input.description,
      JSON.stringify(input.tags),
      input.categoryId,
      input.privacyStatus,
      input.publishAt ? input.publishAt.toISOString() : null,
      input.fileName,
      input.mimeType,
      input.fileSizeBytes,
      input.durationSeconds,
      input.width,
      input.height,
    ]
  );
  return rows[0] as unknown as YoutubeUploadRecord;
}

export async function listYoutubeUploads(
  workspaceId: string,
  options?: { status?: string; limit?: number; offset?: number },
  client?: YoutubeDbClient
): Promise<YoutubeUploadRecord[]> {
  const limit = Math.max(1, Math.min(100, Math.floor(options?.limit ?? 25)));
  const offset = Math.max(0, Math.floor(options?.offset ?? 0));
  if (options?.status) {
    const { rows } = await clientOrPool(client).query(
      `SELECT * FROM youtube_uploads WHERE workspace_id = $1 AND upload_status = $2
       ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
      [workspaceId, options.status, limit, offset]
    );
    return rows as unknown as YoutubeUploadRecord[];
  }
  const { rows } = await clientOrPool(client).query(
    `SELECT * FROM youtube_uploads WHERE workspace_id = $1
     ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
    [workspaceId, limit, offset]
  );
  return rows as unknown as YoutubeUploadRecord[];
}

export async function getYoutubeUploadById(
  workspaceId: string,
  uploadId: string,
  client?: YoutubeDbClient
): Promise<YoutubeUploadRecord | null> {
  const { rows } = await clientOrPool(client).query(
    'SELECT * FROM youtube_uploads WHERE workspace_id = $1 AND id = $2 LIMIT 1',
    [workspaceId, uploadId]
  );
  return (rows[0] as unknown as YoutubeUploadRecord) || null;
}

export interface UpdateYoutubeUploadPatch {
  uploadStatus?: string;
  processingStatus?: string | null;
  sessionUriEncrypted?: string | null;
  bytesReceived?: number;
  youtubeVideoId?: string | null;
  youtubeUrl?: string | null;
  thumbnailUrl?: string | null;
  attemptCount?: number;
  nextRetryAt?: Date | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  publishedAt?: Date | null;
  title?: string;
  description?: string;
  tags?: string[];
  categoryId?: string;
  privacyStatus?: string;
  publishAt?: Date | null;
}

const UPLOAD_PATCH_COLUMNS: Record<string, string> = {
  uploadStatus: 'upload_status',
  processingStatus: 'processing_status',
  sessionUriEncrypted: 'session_uri_encrypted',
  bytesReceived: 'bytes_received',
  youtubeVideoId: 'youtube_video_id',
  youtubeUrl: 'youtube_url',
  thumbnailUrl: 'thumbnail_url',
  attemptCount: 'attempt_count',
  nextRetryAt: 'next_retry_at',
  errorCode: 'error_code',
  errorMessage: 'error_message',
  publishedAt: 'published_at',
  title: 'title',
  description: 'description',
  categoryId: 'category_id',
  privacyStatus: 'privacy_status',
  publishAt: 'publish_at',
};

export async function updateYoutubeUpload(
  workspaceId: string,
  uploadId: string,
  patch: UpdateYoutubeUploadPatch,
  client?: YoutubeDbClient
): Promise<YoutubeUploadRecord | null> {
  const sets: string[] = [];
  const params: unknown[] = [workspaceId, uploadId];
  let index = 3;
  for (const [key, column] of Object.entries(UPLOAD_PATCH_COLUMNS)) {
    const value = (patch as Record<string, unknown>)[key];
    if (value === undefined) continue;
    sets.push(`${column} = $${index}`);
    params.push(value instanceof Date ? value.toISOString() : value);
    index += 1;
  }
  if (patch.tags !== undefined) {
    sets.push(`tags_json = $${index}`);
    params.push(JSON.stringify(patch.tags));
    index += 1;
  }
  if (sets.length === 0) {
    return getYoutubeUploadById(workspaceId, uploadId, client);
  }
  sets.push('updated_at = NOW()');
  const { rows } = await clientOrPool(client).query(
    `UPDATE youtube_uploads SET ${sets.join(', ')}
     WHERE workspace_id = $1 AND id = $2 RETURNING *`,
    params
  );
  return (rows[0] as unknown as YoutubeUploadRecord) || null;
}

// ---------------------------------------------------------------------------
// Analytics cache
// ---------------------------------------------------------------------------

export async function getYoutubeAnalyticsCache(
  workspaceId: string,
  accountId: string | null,
  cacheKey: string,
  client?: YoutubeDbClient
): Promise<YoutubeAnalyticsCacheRecord | null> {
  const { rows } = await clientOrPool(client).query(
    `SELECT * FROM youtube_analytics_cache
     WHERE workspace_id = $1
       AND ((youtube_account_id = $2) OR (youtube_account_id IS NULL AND $2 IS NULL))
       AND cache_key = $3
       AND expires_at > NOW()
     LIMIT 1`,
    [workspaceId, accountId, cacheKey]
  );
  return (rows[0] as unknown as YoutubeAnalyticsCacheRecord) || null;
}

export async function setYoutubeAnalyticsCache(
  workspaceId: string,
  accountId: string | null,
  reportType: string,
  cacheKey: string,
  payloadJson: string,
  ttlSeconds: number,
  client?: YoutubeDbClient
): Promise<void> {
  const id = generateYoutubeId('ytc');
  await clientOrPool(client).query(
    `INSERT INTO youtube_analytics_cache
       (id, workspace_id, youtube_account_id, report_type, cache_key, payload_json, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6, NOW() + ($7 || ' seconds')::interval)
     ON CONFLICT (workspace_id, youtube_account_id, cache_key) DO UPDATE SET
       payload_json = EXCLUDED.payload_json,
       fetched_at = NOW(),
       expires_at = EXCLUDED.expires_at`,
    [id, workspaceId, accountId, reportType, cacheKey, payloadJson, String(ttlSeconds)]
  );
}
