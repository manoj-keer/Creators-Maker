/**
 * Isolated YouTube database schema.
 *
 * Applied idempotently via ensureYoutubeSchema() (CREATE TABLE / INDEX IF
 * NOT EXISTS) — the same convention as the main schema.sql. No existing
 * table is altered. Rollback: DROP TABLE IF EXISTS youtube_analytics_cache,
 * youtube_uploads, youtube_accounts (in that order); see docs.
 */

export const YOUTUBE_SCHEMA_VERSION = '2026_12_youtube_shorts_v1';

export const YOUTUBE_SCHEMA_SQL = `
-- 1. Connected YouTube channels (OAuth accounts). Tokens are AES-GCM
-- ciphertexts produced by the shared cryptoService (imported, not modified).
CREATE TABLE IF NOT EXISTS youtube_accounts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  channel_title TEXT NOT NULL DEFAULT '',
  channel_thumbnail TEXT NOT NULL DEFAULT '',
  encrypted_access_token TEXT NOT NULL DEFAULT '',
  encrypted_refresh_token TEXT NOT NULL DEFAULT '',
  token_expires_at TIMESTAMPTZ NULL,
  scopes TEXT NOT NULL DEFAULT '',
  connection_status TEXT NOT NULL DEFAULT 'connected',
  last_error TEXT NULL,
  connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, channel_id)
);
CREATE INDEX IF NOT EXISTS idx_youtube_accounts_workspace ON youtube_accounts(workspace_id);

-- 2. Shorts uploads with embedded resumable-session + job state.
-- youtube_account_id is SET NULL on disconnect so publishing history survives
-- account removal; channel_id/channel_title snapshots preserve attribution.
CREATE TABLE IF NOT EXISTS youtube_uploads (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  youtube_account_id TEXT NULL REFERENCES youtube_accounts(id) ON DELETE SET NULL,
  channel_id TEXT NOT NULL DEFAULT '',
  channel_title TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  category_id TEXT NOT NULL DEFAULT '22',
  privacy_status TEXT NOT NULL DEFAULT 'unlisted',
  publish_at TIMESTAMPTZ NULL,
  file_name TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT '',
  file_size_bytes BIGINT NOT NULL DEFAULT 0,
  duration_seconds DOUBLE PRECISION NULL,
  width INTEGER NULL,
  height INTEGER NULL,
  session_uri_encrypted TEXT NULL,
  bytes_received BIGINT NOT NULL DEFAULT 0,
  youtube_video_id TEXT NULL,
  youtube_url TEXT NULL,
  thumbnail_url TEXT NULL,
  upload_status TEXT NOT NULL DEFAULT 'draft',
  processing_status TEXT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TIMESTAMPTZ NULL,
  error_code TEXT NULL,
  error_message TEXT NULL,
  published_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_youtube_uploads_workspace ON youtube_uploads(workspace_id);
CREATE INDEX IF NOT EXISTS idx_youtube_uploads_account ON youtube_uploads(youtube_account_id);
CREATE INDEX IF NOT EXISTS idx_youtube_uploads_status ON youtube_uploads(workspace_id, upload_status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_youtube_uploads_video ON youtube_uploads(youtube_video_id);

-- 3. Analytics report cache (quota protection: reports are cached, never
-- polled; TTL enforced at read time).
CREATE TABLE IF NOT EXISTS youtube_analytics_cache (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  youtube_account_id TEXT NULL REFERENCES youtube_accounts(id) ON DELETE CASCADE,
  report_type TEXT NOT NULL,
  cache_key TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  UNIQUE (workspace_id, youtube_account_id, cache_key)
);
CREATE INDEX IF NOT EXISTS idx_youtube_analytics_cache_lookup
  ON youtube_analytics_cache(workspace_id, youtube_account_id, report_type);
`;

export type YoutubeConnectionStatus =
  | 'connected'
  | 'expired'
  | 'revoked'
  | 'error';

export type YoutubeUploadStatus =
  | 'draft'
  | 'queued'
  | 'uploading'
  | 'paused'
  | 'uploaded'
  | 'processing'
  | 'scheduled'
  | 'published'
  | 'failed'
  | 'cancelled';

export type YoutubePrivacyStatus = 'public' | 'unlisted' | 'private';

export interface YoutubeAccountRecord {
  id: string;
  workspace_id: string;
  channel_id: string;
  channel_title: string;
  channel_thumbnail: string;
  encrypted_access_token: string;
  encrypted_refresh_token: string;
  token_expires_at: string | null;
  scopes: string;
  connection_status: string;
  last_error: string | null;
  connected_at: string;
  created_at: string;
  updated_at: string;
}

export interface YoutubeUploadRecord {
  id: string;
  workspace_id: string;
  youtube_account_id: string | null;
  channel_id: string;
  channel_title: string;
  title: string;
  description: string;
  tags_json: string;
  category_id: string;
  privacy_status: string;
  publish_at: string | null;
  file_name: string;
  mime_type: string;
  file_size_bytes: string | number;
  duration_seconds: number | null;
  width: number | null;
  height: number | null;
  session_uri_encrypted: string | null;
  bytes_received: string | number;
  youtube_video_id: string | null;
  youtube_url: string | null;
  thumbnail_url: string | null;
  upload_status: string;
  processing_status: string | null;
  attempt_count: number;
  next_retry_at: string | null;
  error_code: string | null;
  error_message: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface YoutubeAnalyticsCacheRecord {
  id: string;
  workspace_id: string;
  youtube_account_id: string | null;
  report_type: string;
  cache_key: string;
  payload_json: string;
  fetched_at: string;
  expires_at: string;
}
