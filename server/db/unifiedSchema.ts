/**
 * Unified Publisher schema — additive tables only.
 *
 * Applied idempotently via ensureUnifiedSchema() (CREATE TABLE / INDEX IF
 * NOT EXISTS) and via `npm run db:migrate:unified`. This module NEVER alters
 * existing tables: no Meta CHECK changes, no new columns on Meta/YouTube
 * tables. Cross-subsystem references (Meta draft/job ids, YouTube account /
 * upload ids) are deliberately LOOSE TEXT (no FK): the Meta subsystem falls
 * back to a local JSON store when DATABASE_URL is absent, and legs must
 * survive independent deletion of linked rows with a graceful error.
 *
 * Rollback strategy: these tables hold only Unified Publisher rows and are
 * referenced by nothing else. Rollback is:
 *   DROP TABLE IF EXISTS unified_publish_legs;
 *   DROP TABLE IF EXISTS unified_platform_content;
 *   DROP TABLE IF EXISTS unified_publish_groups;
 * No data migration is involved; dropping loses only unified-publisher drafts
 * and history (Meta drafts/jobs and YouTube uploads are untouched).
 */

export const UNIFIED_SCHEMA_VERSION = '2026_12_unified_publisher_v1';

export const UNIFIED_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS unified_publish_groups (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  master_title TEXT NOT NULL DEFAULT '',
  master_description TEXT NOT NULL DEFAULT '',
  master_hashtags TEXT NOT NULL DEFAULT '',
  master_first_comment TEXT NOT NULL DEFAULT '',
  media_storage_id TEXT REFERENCES media_storage_records(id) ON DELETE SET NULL,
  master_thumbnail_storage_id TEXT REFERENCES media_storage_records(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'validating', 'queued', 'scheduled', 'publishing',
                      'partially_published', 'published', 'failed', 'cancelled')),
  scheduled_for TIMESTAMPTZ,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_unified_groups_workspace
  ON unified_publish_groups(workspace_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_unified_groups_idempotency
  ON unified_publish_groups(idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS unified_platform_content (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES unified_publish_groups(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('instagram', 'facebook', 'youtube')),
  caption TEXT NOT NULL DEFAULT '',
  first_comment TEXT NOT NULL DEFAULT '',
  yt_title TEXT NOT NULL DEFAULT '',
  yt_description TEXT NOT NULL DEFAULT '',
  yt_tags TEXT[] NOT NULL DEFAULT '{}',
  yt_category_id TEXT NOT NULL DEFAULT '22',
  yt_privacy_status TEXT NOT NULL DEFAULT 'unlisted'
    CHECK (yt_privacy_status IN ('public', 'unlisted', 'private')),
  thumbnail_storage_id TEXT REFERENCES media_storage_records(id) ON DELETE SET NULL,
  overridden_fields TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (group_id, platform)
);
CREATE INDEX IF NOT EXISTS idx_unified_content_group
  ON unified_platform_content(group_id);
CREATE INDEX IF NOT EXISTS idx_unified_content_workspace
  ON unified_platform_content(workspace_id, group_id);

CREATE TABLE IF NOT EXISTS unified_publish_legs (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES unified_publish_groups(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('instagram', 'facebook', 'youtube')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'scheduled', 'processing', 'published', 'failed', 'cancelled')),
  publish_mode TEXT NOT NULL DEFAULT 'immediate'
    CHECK (publish_mode IN ('immediate', 'scheduled')),
  scheduled_for TIMESTAMPTZ,
  meta_draft_id TEXT,
  meta_job_id TEXT,
  youtube_account_id TEXT,
  youtube_upload_id TEXT,
  external_post_id TEXT,
  published_url TEXT,
  thumbnail_status TEXT NOT NULL DEFAULT 'none'
    CHECK (thumbnail_status IN ('none', 'pending', 'processing', 'published', 'failed', 'skipped', 'unsupported')),
  thumbnail_external_id TEXT,
  comment_status TEXT NOT NULL DEFAULT 'none'
    CHECK (comment_status IN ('none', 'pending', 'processing', 'published', 'failed', 'skipped', 'unsupported')),
  comment_external_id TEXT,
  error_code TEXT,
  error_message TEXT,
  retry_eligible BOOLEAN NOT NULL DEFAULT TRUE,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_retry_at TIMESTAMPTZ,
  locked_at TIMESTAMPTZ,
  idempotency_key TEXT,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (group_id, platform)
);
CREATE INDEX IF NOT EXISTS idx_unified_legs_group
  ON unified_publish_legs(group_id);
CREATE INDEX IF NOT EXISTS idx_unified_legs_workspace
  ON unified_publish_legs(workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_unified_legs_due
  ON unified_publish_legs(status, scheduled_for, next_retry_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_unified_legs_idempotency
  ON unified_publish_legs(idempotency_key) WHERE idempotency_key IS NOT NULL;
`;
