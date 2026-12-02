-- ==============================================================================
-- Creator's Maker (CM Studio) — PostgreSQL Database Schema (Neon Compatible)
-- ==============================================================================

-- 0. Schema Migrations Tracking Table (Idempotent, Non-Destructive)
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Users Table
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT 'Studio Creator',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));

-- 2. HTTP-Only User Sessions Table
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

-- 3. Workspaces Table
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'CM Studio',
  subtitle TEXT NOT NULL DEFAULT 'Creator''s Maker',
  creator_handle TEXT NOT NULL DEFAULT '@creator',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_workspaces_owner ON workspaces(owner_user_id);

-- 4. Workspace Preferences Table
CREATE TABLE IF NOT EXISTS workspace_preferences (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'dark' CHECK (theme IN ('dark', 'light', 'system')),
  compact_layout BOOLEAN NOT NULL DEFAULT FALSE,
  reduced_motion BOOLEAN NOT NULL DEFAULT FALSE,
  default_platforms JSONB NOT NULL DEFAULT '[]'::jsonb,
  confirm_before_reset BOOLEAN NOT NULL DEFAULT TRUE,
  show_hashtag_counter BOOLEAN NOT NULL DEFAULT TRUE,
  enforce_strict_video_check BOOLEAN NOT NULL DEFAULT TRUE,
  enable_first_comment_by_default BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Media Storage Records Table (Cloudinary & Local Dev Fallback)
CREATE TABLE IF NOT EXISTS media_storage_records (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('cloudinary', 'local_dev_fallback')),
  public_id TEXT NOT NULL UNIQUE,
  storage_url TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  media_kind TEXT NOT NULL CHECK (media_kind IN ('video', 'image')),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0),
  duration_seconds NUMERIC,
  width INTEGER,
  height INTEGER,
  is_permanent_cloud BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_media_storage_workspace ON media_storage_records(workspace_id, created_at DESC);

-- 6. Draft Posts Table
CREATE TABLE IF NOT EXISTS draft_posts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  internal_notes TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  first_comment TEXT NOT NULL DEFAULT '',
  publish_mode TEXT NOT NULL DEFAULT 'immediate' CHECK (publish_mode IN ('immediate', 'scheduled')),
  scheduled_date TEXT NOT NULL DEFAULT '',
  scheduled_time TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'processing', 'published', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'draft_posts_status_check'
  ) THEN
    ALTER TABLE draft_posts ADD CONSTRAINT draft_posts_status_check
      CHECK (status IN ('draft', 'scheduled', 'processing', 'published', 'failed'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_draft_posts_workspace ON draft_posts(workspace_id, updated_at DESC);

-- 7. Post Media Metadata Table (Links Draft Posts to Stored Media)
CREATE TABLE IF NOT EXISTS post_media_metadata (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL UNIQUE REFERENCES draft_posts(id) ON DELETE CASCADE,
  media_storage_id TEXT REFERENCES media_storage_records(id) ON DELETE SET NULL,
  media_kind TEXT NOT NULL CHECK (media_kind IN ('video', 'image')),
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL,
  storage_url TEXT NOT NULL DEFAULT '',
  public_id TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT 'local_dev_fallback',
  is_permanent_cloud BOOLEAN NOT NULL DEFAULT FALSE,
  duration_seconds NUMERIC,
  width INTEGER,
  height INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_post_media_draft ON post_media_metadata(draft_id);
CREATE INDEX IF NOT EXISTS idx_post_media_storage_id ON post_media_metadata(media_storage_id);

-- 8. Post Platform Selections Table
CREATE TABLE IF NOT EXISTS post_platform_selections (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES draft_posts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('instagram', 'facebook')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(draft_id, platform)
);
CREATE INDEX IF NOT EXISTS idx_post_platforms_draft ON post_platform_selections(draft_id);

-- 9. Connected Social Accounts Table (Tokens Encrypted at Rest with AES-256-GCM)
CREATE TABLE IF NOT EXISTS connected_social_accounts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('instagram', 'facebook')),
  status TEXT NOT NULL DEFAULT 'disconnected' CHECK (status IN ('connected', 'pending_page_selection', 'expired', 'disconnected', 'error')),
  platform_account_id TEXT,
  account_name TEXT,
  account_handle TEXT,
  account_type TEXT,
  selected_facebook_page_id TEXT,
  selected_facebook_page_name TEXT,
  available_pages_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  granted_scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
  encrypted_user_access_token TEXT,
  encrypted_page_access_token TEXT,
  token_expires_at TIMESTAMPTZ,
  token_type TEXT,
  token_issued_at TIMESTAMPTZ,
  data_access_expires_at TIMESTAMPTZ,
  meta_app_id TEXT,
  last_validated_at TIMESTAMPTZ,
  last_refresh_attempt_at TIMESTAMPTZ,
  last_refresh_result TEXT,
  connected_at TIMESTAMPTZ,
  disconnected_at TIMESTAMPTZ,
  last_error_message TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(workspace_id, platform)
);
CREATE INDEX IF NOT EXISTS idx_social_accounts_workspace ON connected_social_accounts(workspace_id);

-- 10. OAuth State Records Table (One-Time Use with Expiration)
CREATE TABLE IF NOT EXISTS oauth_state_records (
  state_token TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('instagram', 'facebook')),
  redirect_uri TEXT NOT NULL,
  consumed BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_oauth_state_expires ON oauth_state_records(expires_at);

-- 11. Publishing Jobs Table (Complete Publishing Engine & Scheduler)
CREATE TABLE IF NOT EXISTS publishing_jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  draft_id TEXT REFERENCES draft_posts(id) ON DELETE SET NULL,
  platform TEXT NOT NULL CHECK (platform IN ('instagram', 'facebook')),
  status TEXT NOT NULL DEFAULT 'pending',
  publish_mode TEXT NOT NULL DEFAULT 'immediate' CHECK (publish_mode IN ('immediate', 'scheduled')),
  scheduled_for TIMESTAMPTZ,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  title TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  first_comment TEXT NOT NULL DEFAULT '',
  media_kind TEXT NOT NULL DEFAULT 'video',
  media_name TEXT NOT NULL DEFAULT '',
  media_mime_type TEXT NOT NULL DEFAULT '',
  media_size_bytes BIGINT NOT NULL DEFAULT 0,
  media_storage_url TEXT NOT NULL DEFAULT '',
  media_provider TEXT NOT NULL DEFAULT 'local_dev_fallback',
  is_permanent_cloud BOOLEAN NOT NULL DEFAULT FALSE,
  idempotency_key TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_retry_at TIMESTAMPTZ,
  external_container_id TEXT,
  container_status_code TEXT,
  external_post_id TEXT,
  published_url TEXT,
  first_comment_id TEXT,
  platform_response_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_code TEXT,
  error_message TEXT,
  retry_eligible BOOLEAN NOT NULL DEFAULT TRUE,
  locked_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Idempotent additive migrations for pre-existing publishing_jobs tables
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS publish_mode TEXT NOT NULL DEFAULT 'immediate';
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'UTC';
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS title TEXT NOT NULL DEFAULT '';
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS caption TEXT NOT NULL DEFAULT '';
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS first_comment TEXT NOT NULL DEFAULT '';
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS media_kind TEXT NOT NULL DEFAULT 'video';
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS media_name TEXT NOT NULL DEFAULT '';
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS media_mime_type TEXT NOT NULL DEFAULT '';
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS media_size_bytes BIGINT NOT NULL DEFAULT 0;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS media_storage_url TEXT NOT NULL DEFAULT '';
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS media_provider TEXT NOT NULL DEFAULT 'local_dev_fallback';
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS is_permanent_cloud BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 3;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS container_status_code TEXT;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS published_url TEXT;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS first_comment_id TEXT;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS platform_response_json JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS error_code TEXT;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS retry_eligible BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'publishing_jobs_status_check'
  ) THEN
    ALTER TABLE publishing_jobs ADD CONSTRAINT publishing_jobs_status_check
      CHECK (status IN ('draft', 'pending', 'scheduled', 'processing', 'published', 'failed', 'cancelled'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_publishing_jobs_workspace ON publishing_jobs(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_publishing_jobs_draft ON publishing_jobs(draft_id);
CREATE INDEX IF NOT EXISTS idx_publishing_jobs_due ON publishing_jobs(status, scheduled_for, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_publishing_jobs_processing_lock ON publishing_jobs(locked_at) WHERE status = 'processing';
CREATE UNIQUE INDEX IF NOT EXISTS idx_publishing_jobs_idempotency ON publishing_jobs(idempotency_key) WHERE idempotency_key IS NOT NULL;

-- 12. Activity History Table
CREATE TABLE IF NOT EXISTS activity_history (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  activity_type TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_activity_workspace ON activity_history(workspace_id, created_at DESC);

-- 13. Caption Templates Table (Reusable Creator Productivity Toolkit)
CREATE TABLE IF NOT EXISTS caption_templates (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  caption TEXT NOT NULL DEFAULT '',
  first_comment TEXT NOT NULL DEFAULT '',
  platform_scope TEXT NOT NULL DEFAULT 'both' CHECK (platform_scope IN ('both', 'instagram', 'facebook')),
  instagram_caption_override TEXT NOT NULL DEFAULT '',
  facebook_caption_override TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_caption_templates_workspace ON caption_templates(workspace_id, updated_at DESC);

-- 14. Persistent Workspace Notifications Table
CREATE TABLE IF NOT EXISTS workspace_notifications (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('publishing_success', 'publishing_failure', 'scheduled_processing', 'media_upload', 'account_connection')),
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('success', 'warning', 'error', 'info')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  related_draft_id TEXT,
  related_job_id TEXT,
  related_media_id TEXT,
  platform TEXT,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_workspace ON workspace_notifications(workspace_id, is_read, created_at DESC);

-- 15. Token lifecycle columns (2026-12 stability audit). Idempotent: safe for
-- existing production databases where connected_social_accounts already exists.
ALTER TABLE connected_social_accounts ADD COLUMN IF NOT EXISTS token_type TEXT;
ALTER TABLE connected_social_accounts ADD COLUMN IF NOT EXISTS token_issued_at TIMESTAMPTZ;
ALTER TABLE connected_social_accounts ADD COLUMN IF NOT EXISTS data_access_expires_at TIMESTAMPTZ;
ALTER TABLE connected_social_accounts ADD COLUMN IF NOT EXISTS meta_app_id TEXT;
ALTER TABLE connected_social_accounts ADD COLUMN IF NOT EXISTS last_validated_at TIMESTAMPTZ;
ALTER TABLE connected_social_accounts ADD COLUMN IF NOT EXISTS last_refresh_attempt_at TIMESTAMPTZ;
ALTER TABLE connected_social_accounts ADD COLUMN IF NOT EXISTS last_refresh_result TEXT;
CREATE INDEX IF NOT EXISTS idx_social_accounts_token_expiry ON connected_social_accounts(status, token_expires_at);

-- Single-row lease so only one instance runs the token-lifecycle sweep at a time.
CREATE TABLE IF NOT EXISTS token_lifecycle_sweep_lease (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_by TEXT NOT NULL DEFAULT ''
);

INSERT INTO schema_migrations (version, description)
VALUES ('2026_01_initial_production_schema', 'Idempotent base schema, constraints, and indexes for CM Studio')
ON CONFLICT (version) DO NOTHING;

INSERT INTO schema_migrations (version, description)
VALUES ('2026_12_meta_token_lifecycle', 'Token lifecycle columns on connected_social_accounts (type, issued/expiry, app id, validation/refresh tracking)')
ON CONFLICT (version) DO NOTHING;

