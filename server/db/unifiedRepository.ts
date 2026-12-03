/**
 * Unified Publisher repository — additive tables only.
 *
 * Every function is workspace-scoped: reads and writes always constrain by
 * the server-derived workspace id (routes must pass req.workspace — never a
 * frontend-supplied value). Multi-row creation runs inside explicit
 * transactions; transaction boundaries live ONLY in the create* functions and
 * runUnifiedTransaction (never nested). No secrets or OAuth tokens exist in
 * these tables — content, statuses, and external platform ids only.
 */
import crypto from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { UNIFIED_SCHEMA_SQL } from './unifiedSchema.ts';
import {
  copyMasterToPlatform,
  createUnifiedContent,
  resetPlatformToMaster,
  type MetaContentField,
  type UnifiedGroupContent,
  type UnifiedMasterContent,
  type UnifiedPlatform,
  type YoutubeContentField,
} from '../../shared/unifiedContentModel.ts';

export interface UnifiedDbClient {
  query(
    text: string,
    params?: unknown[]
  ): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
}

let unifiedPool: Pool | null = null;

function getUnifiedPool(): Pool {
  if (!unifiedPool) {
    const connectionString = (process.env.DATABASE_URL || '').trim();
    if (!connectionString) {
      throw new Error(
        'DATABASE_URL is not configured. Unified Publisher persistence requires PostgreSQL.'
      );
    }
    const requiresSsl =
      connectionString.includes('sslmode=require') ||
      connectionString.includes('neon.tech') ||
      connectionString.includes('supabase.co');
    unifiedPool = new Pool({
      connectionString,
      max: 4,
      connectionTimeoutMillis: 15000,
      ssl: requiresSsl
        ? { rejectUnauthorized: process.env.PGSSLREJECTUNAUTHORIZED !== 'false' }
        : undefined,
    });
    unifiedPool.on('error', () => {
      // Prevent unhandled pool errors from crashing the process; individual
      // query failures still propagate to callers.
    });
  }
  return unifiedPool;
}

function clientOrPool(client?: UnifiedDbClient): UnifiedDbClient {
  return client || getUnifiedPool();
}

export function generateUnifiedId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

export async function ensureUnifiedSchema(client?: UnifiedDbClient): Promise<void> {
  await clientOrPool(client).query(UNIFIED_SCHEMA_SQL);
}

export async function closeUnifiedPool(): Promise<void> {
  if (unifiedPool) {
    const pool = unifiedPool;
    unifiedPool = null;
    await pool.end().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type UnifiedRepositoryErrorCode =
  | 'UNIFIED_NOT_FOUND'
  | 'UNIFIED_DUPLICATE'
  | 'UNIFIED_REFERENCE_INVALID'
  | 'UNIFIED_CONSTRAINT_VIOLATED'
  | 'UNIFIED_INVALID_INPUT';

export class UnifiedRepositoryError extends Error {
  readonly code: UnifiedRepositoryErrorCode;
  constructor(code: UnifiedRepositoryErrorCode, message: string) {
    super(message);
    this.name = 'UnifiedRepositoryError';
    this.code = code;
  }
}

function mapPgError(err: unknown): unknown {
  const code = (err as { code?: string })?.code;
  if (code === '23505') {
    return new UnifiedRepositoryError(
      'UNIFIED_DUPLICATE',
      'This record already exists (duplicate unique key).'
    );
  }
  if (code === '23503') {
    return new UnifiedRepositoryError(
      'UNIFIED_REFERENCE_INVALID',
      'Referenced group, workspace, or media record does not exist.'
    );
  }
  if (code === '23514' || code === '23502' || code === '22P02') {
    return new UnifiedRepositoryError(
      'UNIFIED_CONSTRAINT_VIOLATED',
      'Record violates a database constraint (status, platform, or value).'
    );
  }
  return err;
}

async function queryMapped(
  client: UnifiedDbClient,
  text: string,
  params: unknown[]
): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }> {
  try {
    return await client.query(text, params);
  } catch (err) {
    throw mapPgError(err);
  }
}

// ---------------------------------------------------------------------------
// Transactions (top-level only — never nested)
// ---------------------------------------------------------------------------

export async function runUnifiedTransaction<T>(
  work: (client: UnifiedDbClient) => Promise<T>,
  client?: UnifiedDbClient
): Promise<T> {
  const c = client || (await getUnifiedPool().connect());
  const owned = !client;
  try {
    await c.query('BEGIN');
    const out = await work(c);
    await c.query('COMMIT');
    return out;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    if (owned) (c as PoolClient).release();
  }
}

// ---------------------------------------------------------------------------
// Types + mappers
// ---------------------------------------------------------------------------

export type UnifiedGroupStatus =
  | 'draft'
  | 'validating'
  | 'queued'
  | 'scheduled'
  | 'publishing'
  | 'partially_published'
  | 'published'
  | 'failed'
  | 'cancelled';

export type UnifiedLegStatus =
  | 'pending'
  | 'scheduled'
  | 'processing'
  | 'published'
  | 'failed'
  | 'cancelled';

export type UnifiedSubStatus =
  | 'none'
  | 'pending'
  | 'processing'
  | 'published'
  | 'failed'
  | 'skipped'
  | 'unsupported';

export interface UnifiedGroupRecord {
  id: string;
  workspaceId: string;
  masterTitle: string;
  masterDescription: string;
  masterHashtags: string;
  masterFirstComment: string;
  mediaStorageId: string | null;
  masterThumbnailStorageId: string | null;
  status: UnifiedGroupStatus;
  scheduledFor: string | null;
  timezone: string;
  idempotencyKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UnifiedContentRecord {
  id: string;
  groupId: string;
  workspaceId: string;
  platform: UnifiedPlatform;
  caption: string;
  firstComment: string;
  ytTitle: string;
  ytDescription: string;
  ytTags: string[];
  ytCategoryId: string;
  ytPrivacyStatus: 'public' | 'unlisted' | 'private';
  thumbnailStorageId: string | null;
  overriddenFields: string[];
  createdAt: string;
  updatedAt: string;
}

export interface UnifiedLegRecord {
  id: string;
  groupId: string;
  workspaceId: string;
  platform: UnifiedPlatform;
  status: UnifiedLegStatus;
  publishMode: 'immediate' | 'scheduled';
  scheduledFor: string | null;
  metaDraftId: string | null;
  metaJobId: string | null;
  youtubeAccountId: string | null;
  youtubeUploadId: string | null;
  externalPostId: string | null;
  publishedUrl: string | null;
  thumbnailStatus: UnifiedSubStatus;
  thumbnailExternalId: string | null;
  commentStatus: UnifiedSubStatus;
  commentExternalId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  retryEligible: boolean;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  lockedAt: string | null;
  idempotencyKey: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UnifiedGroupFull {
  group: UnifiedGroupRecord;
  content: UnifiedContentRecord[];
  legs: UnifiedLegRecord[];
}

function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  return [];
}

function mapGroup(r: Record<string, unknown>): UnifiedGroupRecord {
  return {
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    masterTitle: String(r.master_title || ''),
    masterDescription: String(r.master_description || ''),
    masterHashtags: String(r.master_hashtags || ''),
    masterFirstComment: String(r.master_first_comment || ''),
    mediaStorageId: (r.media_storage_id as string) || null,
    masterThumbnailStorageId: (r.master_thumbnail_storage_id as string) || null,
    status: r.status as UnifiedGroupStatus,
    scheduledFor: toIso(r.scheduled_for),
    timezone: String(r.timezone || 'UTC'),
    idempotencyKey: (r.idempotency_key as string) || null,
    createdAt: toIso(r.created_at) || new Date(0).toISOString(),
    updatedAt: toIso(r.updated_at) || new Date(0).toISOString(),
  };
}

function mapContent(r: Record<string, unknown>): UnifiedContentRecord {
  return {
    id: String(r.id),
    groupId: String(r.group_id),
    workspaceId: String(r.workspace_id),
    platform: r.platform as UnifiedPlatform,
    caption: String(r.caption || ''),
    firstComment: String(r.first_comment || ''),
    ytTitle: String(r.yt_title || ''),
    ytDescription: String(r.yt_description || ''),
    ytTags: toStringArray(r.yt_tags),
    ytCategoryId: String(r.yt_category_id || '22'),
    ytPrivacyStatus: (r.yt_privacy_status as UnifiedContentRecord['ytPrivacyStatus']) || 'unlisted',
    thumbnailStorageId: (r.thumbnail_storage_id as string) || null,
    overriddenFields: toStringArray(r.overridden_fields),
    createdAt: toIso(r.created_at) || new Date(0).toISOString(),
    updatedAt: toIso(r.updated_at) || new Date(0).toISOString(),
  };
}

function mapLeg(r: Record<string, unknown>): UnifiedLegRecord {
  return {
    id: String(r.id),
    groupId: String(r.group_id),
    workspaceId: String(r.workspace_id),
    platform: r.platform as UnifiedPlatform,
    status: r.status as UnifiedLegStatus,
    publishMode: (r.publish_mode as 'immediate' | 'scheduled') || 'immediate',
    scheduledFor: toIso(r.scheduled_for),
    metaDraftId: (r.meta_draft_id as string) || null,
    metaJobId: (r.meta_job_id as string) || null,
    youtubeAccountId: (r.youtube_account_id as string) || null,
    youtubeUploadId: (r.youtube_upload_id as string) || null,
    externalPostId: (r.external_post_id as string) || null,
    publishedUrl: (r.published_url as string) || null,
    thumbnailStatus: (r.thumbnail_status as UnifiedSubStatus) || 'none',
    thumbnailExternalId: (r.thumbnail_external_id as string) || null,
    commentStatus: (r.comment_status as UnifiedSubStatus) || 'none',
    commentExternalId: (r.comment_external_id as string) || null,
    errorCode: (r.error_code as string) || null,
    errorMessage: (r.error_message as string) || null,
    retryEligible: r.retry_eligible !== false,
    attemptCount: Number(r.attempt_count || 0),
    maxAttempts: Number(r.max_attempts || 3),
    nextRetryAt: toIso(r.next_retry_at),
    lockedAt: toIso(r.locked_at),
    idempotencyKey: (r.idempotency_key as string) || null,
    publishedAt: toIso(r.published_at),
    createdAt: toIso(r.created_at) || new Date(0).toISOString(),
    updatedAt: toIso(r.updated_at) || new Date(0).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Input validation (allowlisted, workspace-first)
// ---------------------------------------------------------------------------

const PLATFORMS: UnifiedPlatform[] = ['instagram', 'facebook', 'youtube'];

const GROUP_STATUSES: UnifiedGroupStatus[] = [
  'draft',
  'validating',
  'queued',
  'scheduled',
  'publishing',
  'partially_published',
  'published',
  'failed',
  'cancelled',
];

const LEG_STATUSES: UnifiedLegStatus[] = [
  'pending',
  'scheduled',
  'processing',
  'published',
  'failed',
  'cancelled',
];

const SUB_STATUSES: UnifiedSubStatus[] = [
  'none',
  'pending',
  'processing',
  'published',
  'failed',
  'skipped',
  'unsupported',
];

function invalid(message: string): UnifiedRepositoryError {
  return new UnifiedRepositoryError('UNIFIED_INVALID_INPUT', message);
}

function requireWorkspaceId(workspaceId: string): void {
  if (!workspaceId || typeof workspaceId !== 'string') {
    throw invalid('workspaceId is required.');
  }
}

function requirePlatform(platform: string): asserts platform is UnifiedPlatform {
  if (!PLATFORMS.includes(platform as UnifiedPlatform)) {
    throw invalid(`Unknown platform: ${String(platform)}.`);
  }
}

function requireGroupStatus(status: string): asserts status is UnifiedGroupStatus {
  if (!GROUP_STATUSES.includes(status as UnifiedGroupStatus)) {
    throw invalid(`Unknown group status: ${String(status)}.`);
  }
}

function requireLegStatus(status: string): asserts status is UnifiedLegStatus {
  if (!LEG_STATUSES.includes(status as UnifiedLegStatus)) {
    throw invalid(`Unknown leg status: ${String(status)}.`);
  }
}

function requireSubStatus(status: string): asserts status is UnifiedSubStatus {
  if (!SUB_STATUSES.includes(status as UnifiedSubStatus)) {
    throw invalid(`Unknown sub-status: ${String(status)}.`);
  }
}

function contentRecordToModel(
  group: UnifiedGroupRecord,
  rows: UnifiedContentRecord[]
): UnifiedGroupContent {
  const byPlatform = new Map(rows.map((r) => [r.platform, r]));
  const ig = byPlatform.get('instagram');
  const fb = byPlatform.get('facebook');
  const yt = byPlatform.get('youtube');
  if (!ig || !fb || !yt) {
    throw new UnifiedRepositoryError(
      'UNIFIED_REFERENCE_INVALID',
      'Group is missing platform content rows.'
    );
  }
  return {
    master: {
      title: group.masterTitle,
      description: group.masterDescription,
      hashtags: group.masterHashtags,
      firstComment: group.masterFirstComment,
    },
    instagram: {
      caption: ig.caption,
      firstComment: ig.firstComment,
      overriddenFields: ig.overriddenFields as MetaContentField[],
    },
    facebook: {
      caption: fb.caption,
      firstComment: fb.firstComment,
      overriddenFields: fb.overriddenFields as MetaContentField[],
    },
    youtube: {
      title: yt.ytTitle,
      description: yt.ytDescription,
      tags: [...yt.ytTags],
      categoryId: yt.ytCategoryId,
      privacyStatus: yt.ytPrivacyStatus,
      firstComment: yt.firstComment,
      overriddenFields: yt.overriddenFields as YoutubeContentField[],
    },
  };
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

export interface CreateUnifiedGroupInput {
  workspaceId: string;
  master: UnifiedMasterContent;
  mediaStorageId?: string | null;
  masterThumbnailStorageId?: string | null;
  timezone?: string;
  idempotencyKey?: string | null;
}

async function insertGroupStatements(
  c: UnifiedDbClient,
  input: CreateUnifiedGroupInput
): Promise<{ record: UnifiedGroupRecord; created: boolean }> {
  requireWorkspaceId(input.workspaceId);
  const id = generateUnifiedId('upg');
  const key = input.idempotencyKey?.trim() || null;
  let groupRow: Record<string, unknown> | null = null;

  if (key) {
    const res = await queryMapped(
      c,
      `INSERT INTO unified_publish_groups
         (id, workspace_id, master_title, master_description, master_hashtags,
          master_first_comment, media_storage_id, master_thumbnail_storage_id,
          timezone, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
       RETURNING *`,
      [
        id,
        input.workspaceId,
        input.master.title || '',
        input.master.description || '',
        input.master.hashtags || '',
        input.master.firstComment || '',
        input.mediaStorageId || null,
        input.masterThumbnailStorageId || null,
        input.timezone || 'UTC',
        key,
      ]
    );
    groupRow = (res.rows[0] as Record<string, unknown>) || null;
    if (!groupRow) {
      const existing = await findGroupByIdempotencyKey(input.workspaceId, key, c);
      if (!existing) {
        throw new UnifiedRepositoryError(
          'UNIFIED_DUPLICATE',
          'A group with this idempotency key already exists.'
        );
      }
      return { record: existing, created: false };
    }
  } else {
    const res = await queryMapped(
      c,
      `INSERT INTO unified_publish_groups
         (id, workspace_id, master_title, master_description, master_hashtags,
          master_first_comment, media_storage_id, master_thumbnail_storage_id,
          timezone)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        id,
        input.workspaceId,
        input.master.title || '',
        input.master.description || '',
        input.master.hashtags || '',
        input.master.firstComment || '',
        input.mediaStorageId || null,
        input.masterThumbnailStorageId || null,
        input.timezone || 'UTC',
      ]
    );
    groupRow = res.rows[0] as Record<string, unknown>;
  }

  const record = mapGroup(groupRow);
  // Seed all three platform content rows from the master (inherited, none
  // overridden). YouTube-only columns stay NULL-equivalent on Meta rows.
  const derived = createUnifiedContent(input.master);
  const seeds: Array<{
    platform: UnifiedPlatform;
    caption: string;
    firstComment: string;
    ytTitle: string;
    ytDescription: string;
    ytTags: string[];
    ytCategoryId: string;
    ytPrivacyStatus: string;
  }> = [
    {
      platform: 'instagram',
      caption: derived.instagram.caption,
      firstComment: derived.instagram.firstComment,
      ytTitle: '',
      ytDescription: '',
      ytTags: [],
      ytCategoryId: '22',
      ytPrivacyStatus: 'unlisted',
    },
    {
      platform: 'facebook',
      caption: derived.facebook.caption,
      firstComment: derived.facebook.firstComment,
      ytTitle: '',
      ytDescription: '',
      ytTags: [],
      ytCategoryId: '22',
      ytPrivacyStatus: 'unlisted',
    },
    {
      platform: 'youtube',
      caption: '',
      firstComment: derived.youtube.firstComment,
      ytTitle: derived.youtube.title,
      ytDescription: derived.youtube.description,
      ytTags: derived.youtube.tags,
      ytCategoryId: derived.youtube.categoryId,
      ytPrivacyStatus: derived.youtube.privacyStatus,
    },
  ];
  for (const s of seeds) {
    await queryMapped(
      c,
      `INSERT INTO unified_platform_content
         (id, group_id, workspace_id, platform, caption, first_comment,
          yt_title, yt_description, yt_tags, yt_category_id, yt_privacy_status,
          overridden_fields)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        generateUnifiedId('upc'),
        record.id,
        input.workspaceId,
        s.platform,
        s.caption,
        s.firstComment,
        s.ytTitle,
        s.ytDescription,
        s.ytTags,
        s.ytCategoryId,
        s.ytPrivacyStatus,
        [],
      ]
    );
  }
  return { record, created: true };
}

/**
 * Create a group + all three platform content rows atomically. With an
 * idempotency key, a duplicate call returns the existing group with
 * created=false instead of inserting.
 */
export async function createUnifiedGroup(
  input: CreateUnifiedGroupInput,
  client?: UnifiedDbClient
): Promise<{ record: UnifiedGroupRecord; created: boolean }> {
  if (client) return insertGroupStatements(client, input);
  return runUnifiedTransaction((c) => insertGroupStatements(c, input));
}

export async function getUnifiedGroup(
  workspaceId: string,
  groupId: string,
  client?: UnifiedDbClient
): Promise<UnifiedGroupRecord | null> {
  requireWorkspaceId(workspaceId);
  const res = await queryMapped(
    clientOrPool(client),
    'SELECT * FROM unified_publish_groups WHERE workspace_id = $1 AND id = $2 LIMIT 1',
    [workspaceId, groupId]
  );
  const row = res.rows[0] as Record<string, unknown> | undefined;
  return row ? mapGroup(row) : null;
}

export async function findGroupByIdempotencyKey(
  workspaceId: string,
  key: string,
  client?: UnifiedDbClient
): Promise<UnifiedGroupRecord | null> {
  requireWorkspaceId(workspaceId);
  const res = await queryMapped(
    clientOrPool(client),
    'SELECT * FROM unified_publish_groups WHERE workspace_id = $1 AND idempotency_key = $2 LIMIT 1',
    [workspaceId, key]
  );
  const row = res.rows[0] as Record<string, unknown> | undefined;
  return row ? mapGroup(row) : null;
}

export async function getUnifiedGroupFull(
  workspaceId: string,
  groupId: string,
  client?: UnifiedDbClient
): Promise<UnifiedGroupFull | null> {
  const c = clientOrPool(client);
  const group = await getUnifiedGroup(workspaceId, groupId, c);
  if (!group) return null;
  const contentRes = await queryMapped(
    c,
    'SELECT * FROM unified_platform_content WHERE workspace_id = $1 AND group_id = $2 ORDER BY platform',
    [workspaceId, groupId]
  );
  const legsRes = await queryMapped(
    c,
    'SELECT * FROM unified_publish_legs WHERE workspace_id = $1 AND group_id = $2 ORDER BY platform',
    [workspaceId, groupId]
  );
  return {
    group,
    content: contentRes.rows.map((r) => mapContent(r)),
    legs: legsRes.rows.map((r) => mapLeg(r)),
  };
}

export interface UpdateMasterContentPatch {
  masterTitle?: string;
  masterDescription?: string;
  masterHashtags?: string;
  masterFirstComment?: string;
  mediaStorageId?: string | null;
  masterThumbnailStorageId?: string | null;
  status?: UnifiedGroupStatus;
  scheduledFor?: string | null;
  timezone?: string;
}

/**
 * Update master/group columns ONLY. Platform content rows are never touched
 * here (no silent overwrite of overrides).
 */
export async function updateMasterContent(
  workspaceId: string,
  groupId: string,
  patch: UpdateMasterContentPatch,
  client?: UnifiedDbClient
): Promise<UnifiedGroupRecord> {
  requireWorkspaceId(workspaceId);
  const sets: string[] = [];
  const params: unknown[] = [];
  const push = (col: string, value: unknown) => {
    params.push(value);
    sets.push(`${col} = $${params.length}`);
  };
  if (patch.masterTitle !== undefined) push('master_title', patch.masterTitle);
  if (patch.masterDescription !== undefined) push('master_description', patch.masterDescription);
  if (patch.masterHashtags !== undefined) push('master_hashtags', patch.masterHashtags);
  if (patch.masterFirstComment !== undefined) push('master_first_comment', patch.masterFirstComment);
  if (patch.mediaStorageId !== undefined) push('media_storage_id', patch.mediaStorageId);
  if (patch.masterThumbnailStorageId !== undefined)
    push('master_thumbnail_storage_id', patch.masterThumbnailStorageId);
  if (patch.status !== undefined) {
    requireGroupStatus(patch.status);
    push('status', patch.status);
  }
  if (patch.scheduledFor !== undefined) push('scheduled_for', patch.scheduledFor);
  if (patch.timezone !== undefined) push('timezone', patch.timezone);
  if (sets.length === 0) {
    const current = await getUnifiedGroup(workspaceId, groupId, client);
    if (!current) {
      throw new UnifiedRepositoryError('UNIFIED_NOT_FOUND', 'Group not found in your workspace.');
    }
    return current;
  }
  params.push(workspaceId, groupId);
  const res = await queryMapped(
    clientOrPool(client),
    `UPDATE unified_publish_groups SET ${sets.join(', ')}, updated_at = NOW()
     WHERE workspace_id = $${params.length - 1} AND id = $${params.length}
     RETURNING *`,
    params
  );
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    throw new UnifiedRepositoryError('UNIFIED_NOT_FOUND', 'Group not found in your workspace.');
  }
  return mapGroup(row);
}

export async function listUnifiedGroups(
  workspaceId: string,
  options?: { status?: UnifiedGroupStatus; limit?: number; offset?: number },
  client?: UnifiedDbClient
): Promise<{ groups: UnifiedGroupRecord[]; total: number }> {
  requireWorkspaceId(workspaceId);
  const c = clientOrPool(client);
  const limit = Math.min(Math.max(options?.limit ?? 20, 1), 100);
  const offset = Math.max(options?.offset ?? 0, 0);
  const params: unknown[] = [workspaceId];
  let where = 'workspace_id = $1';
  if (options?.status !== undefined) {
    requireGroupStatus(options.status);
    params.push(options.status);
    where += ` AND status = $${params.length}`;
  }
  const countRes = await queryMapped(
    c,
    `SELECT COUNT(*) AS total FROM unified_publish_groups WHERE ${where}`,
    params
  );
  const total = Number((countRes.rows[0] as Record<string, unknown>)?.total || 0);
  params.push(limit, offset);
  const res = await queryMapped(
    c,
    `SELECT * FROM unified_publish_groups WHERE ${where}
     ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { groups: res.rows.map((r) => mapGroup(r)), total };
}

// ---------------------------------------------------------------------------
// Platform content
// ---------------------------------------------------------------------------

export interface UpdatePlatformContentPatch {
  caption?: string;
  firstComment?: string;
  ytTitle?: string;
  ytDescription?: string;
  ytTags?: string[];
  ytCategoryId?: string;
  ytPrivacyStatus?: 'public' | 'unlisted' | 'private';
  thumbnailStorageId?: string | null;
  overriddenFields?: string[];
}

/**
 * Update ONE platform's content row. Other platforms are never touched.
 * Meta rows reject YouTube-only fields (defense in depth: YouTube metadata
 * must never be written into Meta records).
 */
export async function updatePlatformContent(
  workspaceId: string,
  groupId: string,
  platform: UnifiedPlatform,
  patch: UpdatePlatformContentPatch,
  client?: UnifiedDbClient
): Promise<UnifiedContentRecord> {
  requireWorkspaceId(workspaceId);
  requirePlatform(platform);
  const isMeta = platform === 'instagram' || platform === 'facebook';
  if (
    isMeta &&
    (patch.ytTitle !== undefined ||
      patch.ytDescription !== undefined ||
      patch.ytTags !== undefined ||
      patch.ytCategoryId !== undefined ||
      patch.ytPrivacyStatus !== undefined)
  ) {
    throw invalid(`YouTube-only fields cannot be written to ${platform} content.`);
  }
  if (!isMeta && patch.caption !== undefined) {
    throw invalid('Meta caption cannot be written to youtube content.');
  }
  if (patch.ytPrivacyStatus !== undefined) {
    const p = patch.ytPrivacyStatus;
    if (p !== 'public' && p !== 'unlisted' && p !== 'private') {
      throw invalid(`Unknown yt_privacy_status: ${String(p)}.`);
    }
  }
  if (patch.ytTags !== undefined) {
    if (!Array.isArray(patch.ytTags) || patch.ytTags.some((t) => typeof t !== 'string')) {
      throw invalid('yt_tags must be an array of strings.');
    }
    if (patch.ytTags.length > 30) throw invalid('yt_tags accepts at most 30 tags.');
  }
  if (patch.overriddenFields !== undefined) {
    if (
      !Array.isArray(patch.overriddenFields) ||
      patch.overriddenFields.some((f) => typeof f !== 'string')
    ) {
      throw invalid('overridden_fields must be an array of strings.');
    }
  }

  const sets: string[] = [];
  const params: unknown[] = [];
  const push = (col: string, value: unknown) => {
    params.push(value);
    sets.push(`${col} = $${params.length}`);
  };
  if (patch.caption !== undefined) push('caption', patch.caption);
  if (patch.firstComment !== undefined) push('first_comment', patch.firstComment);
  if (patch.ytTitle !== undefined) push('yt_title', patch.ytTitle);
  if (patch.ytDescription !== undefined) push('yt_description', patch.ytDescription);
  if (patch.ytTags !== undefined) push('yt_tags', patch.ytTags);
  if (patch.ytCategoryId !== undefined) push('yt_category_id', patch.ytCategoryId);
  if (patch.ytPrivacyStatus !== undefined) push('yt_privacy_status', patch.ytPrivacyStatus);
  if (patch.thumbnailStorageId !== undefined) push('thumbnail_storage_id', patch.thumbnailStorageId);
  if (patch.overriddenFields !== undefined) push('overridden_fields', patch.overriddenFields);
  if (sets.length === 0) {
    const full = await getUnifiedGroupFull(workspaceId, groupId, client);
    const row = full?.content.find((r) => r.platform === platform);
    if (!row) {
      throw new UnifiedRepositoryError('UNIFIED_NOT_FOUND', 'Platform content not found.');
    }
    return row;
  }
  params.push(workspaceId, groupId, platform);
  const res = await queryMapped(
    clientOrPool(client),
    `UPDATE unified_platform_content SET ${sets.join(', ')}, updated_at = NOW()
     WHERE workspace_id = $${params.length - 2} AND group_id = $${params.length - 1}
       AND platform = $${params.length}
     RETURNING *`,
    params
  );
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    throw new UnifiedRepositoryError('UNIFIED_NOT_FOUND', 'Platform content not found.');
  }
  return mapContent(row);
}

function persistModelPlatform(
  model: UnifiedGroupContent,
  platform: UnifiedPlatform
): UpdatePlatformContentPatch {
  if (platform === 'youtube') {
    const yt = model.youtube;
    return {
      firstComment: yt.firstComment,
      ytTitle: yt.title,
      ytDescription: yt.description,
      ytTags: [...yt.tags],
      ytCategoryId: yt.categoryId,
      ytPrivacyStatus: yt.privacyStatus,
      overriddenFields: [...yt.overriddenFields],
    };
  }
  const meta = model[platform];
  return {
    caption: meta.caption,
    firstComment: meta.firstComment,
    overriddenFields: [...meta.overriddenFields],
  };
}

async function copyResetStatements(
  c: UnifiedDbClient,
  workspaceId: string,
  groupId: string,
  platform: UnifiedPlatform,
  fields: MetaContentField[] | YoutubeContentField[] | undefined,
  mode: 'copy' | 'reset'
): Promise<UnifiedContentRecord> {
  const full = await getUnifiedGroupFull(workspaceId, groupId, c);
  if (!full) {
    throw new UnifiedRepositoryError('UNIFIED_NOT_FOUND', 'Group not found in your workspace.');
  }
  const model = contentRecordToModel(full.group, full.content);
  const next =
    mode === 'reset' || fields === undefined
      ? platform === 'youtube'
        ? copyMasterToPlatform(model, 'youtube')
        : copyMasterToPlatform(model, platform)
      : platform === 'youtube'
        ? copyMasterToPlatform(model, 'youtube', fields as YoutubeContentField[])
        : copyMasterToPlatform(model, platform, fields as MetaContentField[]);
  return updatePlatformContent(
    workspaceId,
    groupId,
    platform,
    persistModelPlatform(next, platform),
    c
  );
}

/** Explicit copy-from-master persisted for one platform (optionally scoped to fields). */
export async function copyMasterToPlatformPersisted(
  workspaceId: string,
  groupId: string,
  platform: UnifiedPlatform,
  fields?: MetaContentField[] | YoutubeContentField[],
  client?: UnifiedDbClient
): Promise<UnifiedContentRecord> {
  requireWorkspaceId(workspaceId);
  requirePlatform(platform);
  if (client) return copyResetStatements(client, workspaceId, groupId, platform, fields, 'copy');
  return runUnifiedTransaction((c) =>
    copyResetStatements(c, workspaceId, groupId, platform, fields, 'copy')
  );
}

/** Explicit reset-to-master persisted for one platform (all its fields). */
export async function resetPlatformToMasterPersisted(
  workspaceId: string,
  groupId: string,
  platform: UnifiedPlatform,
  client?: UnifiedDbClient
): Promise<UnifiedContentRecord> {
  requireWorkspaceId(workspaceId);
  requirePlatform(platform);
  if (client) return copyResetStatements(client, workspaceId, groupId, platform, undefined, 'reset');
  return runUnifiedTransaction((c) =>
    copyResetStatements(c, workspaceId, groupId, platform, undefined, 'reset')
  );
}

// ---------------------------------------------------------------------------
// Legs
// ---------------------------------------------------------------------------

export interface CreateUnifiedLegInput {
  platform: UnifiedPlatform;
  publishMode?: 'immediate' | 'scheduled';
  scheduledFor?: string | null;
  idempotencyKey?: string | null;
}

export async function createUnifiedLegs(
  workspaceId: string,
  groupId: string,
  legs: CreateUnifiedLegInput[],
  client?: UnifiedDbClient
): Promise<{ legs: UnifiedLegRecord[]; createdIds: string[] }> {
  requireWorkspaceId(workspaceId);
  if (!Array.isArray(legs) || legs.length === 0) {
    throw invalid('At least one leg is required.');
  }
  const c = clientOrPool(client);
  // Ownership gate: legs can only be attached to a group in this workspace.
  const group = await getUnifiedGroup(workspaceId, groupId, c);
  if (!group) {
    throw new UnifiedRepositoryError('UNIFIED_NOT_FOUND', 'Group not found in your workspace.');
  }
  const createdIds: string[] = [];
  for (const leg of legs) {
    requirePlatform(leg.platform);
    const mode = leg.publishMode || 'immediate';
    if (mode !== 'immediate' && mode !== 'scheduled') {
      throw invalid(`Unknown publish_mode: ${String(leg.publishMode)}.`);
    }
    const id = generateUnifiedId('upl');
    const status: UnifiedLegStatus = mode === 'scheduled' ? 'scheduled' : 'pending';
    const res = await queryMapped(
      c,
      `INSERT INTO unified_publish_legs
         (id, group_id, workspace_id, platform, status, publish_mode,
          scheduled_for, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (group_id, platform) DO NOTHING
       RETURNING *`,
      [
        id,
        groupId,
        workspaceId,
        leg.platform,
        status,
        mode,
        leg.scheduledFor || null,
        leg.idempotencyKey?.trim() || null,
      ]
    );
    const row = res.rows[0] as Record<string, unknown> | undefined;
    if (row) createdIds.push(String(row.id));
  }
  const all = await queryMapped(
    c,
    'SELECT * FROM unified_publish_legs WHERE workspace_id = $1 AND group_id = $2 ORDER BY platform',
    [workspaceId, groupId]
  );
  return { legs: all.rows.map((r) => mapLeg(r)), createdIds };
}

/**
 * Atomically claim a failed, retry-eligible leg for retry. The guarded status
 * transition (failed -> processing) makes concurrent claimants safe: losers
 * get null. Mirrors publishing_jobs claim semantics (clears the previous
 * error, bumps the attempt count with an absolute value — race-safe because
 * of the status guard).
 */
export async function claimFailedLegForRetry(
  workspaceId: string,
  legId: string,
  client?: UnifiedDbClient
): Promise<UnifiedLegRecord | null> {
  requireWorkspaceId(workspaceId);
  const c = clientOrPool(client);
  const current = await queryMapped(
    c,
    'SELECT * FROM unified_publish_legs WHERE workspace_id = $1 AND id = $2 LIMIT 1',
    [workspaceId, legId]
  );
  const row = current.rows[0] as Record<string, unknown> | undefined;
  if (!row || row.status !== 'failed' || row.retry_eligible === false) return null;
  const res = await queryMapped(
    c,
    `UPDATE unified_publish_legs
     SET status = 'processing', locked_at = NOW(), attempt_count = $3,
         error_code = NULL, error_message = NULL, updated_at = NOW()
     WHERE workspace_id = $1 AND id = $2 AND status = 'failed' AND retry_eligible = TRUE
     RETURNING *`,
    [workspaceId, legId, Number(row.attempt_count || 0) + 1]
  );
  const claimed = res.rows[0] as Record<string, unknown> | undefined;
  return claimed ? mapLeg(claimed) : null;
}

/**
 * Atomically claim a stale processing leg for recovery. Uses
 * compare-and-swap on attempt_count (the status does not change, so the
 * status guard alone cannot distinguish winners): concurrent claimants read
 * the same count, but only one UPDATE matches.
 */
export async function claimStaleProcessingLeg(
  workspaceId: string,
  legId: string,
  staleBeforeIso: string,
  client?: UnifiedDbClient
): Promise<UnifiedLegRecord | null> {
  requireWorkspaceId(workspaceId);
  const c = clientOrPool(client);
  const current = await queryMapped(
    c,
    'SELECT * FROM unified_publish_legs WHERE workspace_id = $1 AND id = $2 LIMIT 1',
    [workspaceId, legId]
  );
  const row = current.rows[0] as Record<string, unknown> | undefined;
  if (!row || row.status !== 'processing') return null;
  const updatedAt = row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at || '');
  if (!updatedAt || updatedAt >= staleBeforeIso) return null;
  const res = await queryMapped(
    c,
    `UPDATE unified_publish_legs
     SET locked_at = NOW(), attempt_count = $3, updated_at = NOW()
     WHERE workspace_id = $1 AND id = $2 AND status = 'processing' AND attempt_count = $4
     RETURNING *`,
    [workspaceId, legId, Number(row.attempt_count || 0) + 1, Number(row.attempt_count || 0)]
  );
  const claimed = res.rows[0] as Record<string, unknown> | undefined;
  return claimed ? mapLeg(claimed) : null;
}

/**
 * Single-query legs fetch for history pages (avoids N+1 full-group reads).
 */
export async function getLegsByGroupIds(
  workspaceId: string,
  groupIds: string[],
  client?: UnifiedDbClient
): Promise<UnifiedLegRecord[]> {
  requireWorkspaceId(workspaceId);
  if (!Array.isArray(groupIds) || groupIds.length === 0) return [];
  const res = await queryMapped(
    clientOrPool(client),
    'SELECT * FROM unified_publish_legs WHERE workspace_id = $1 AND group_id = ANY($2) ORDER BY group_id, platform',
    [workspaceId, groupIds]
  );
  return res.rows.map((r) => mapLeg(r));
}

export interface UpdateLegPatch {
  status?: UnifiedLegStatus;
  scheduledFor?: string | null;
  metaDraftId?: string | null;
  metaJobId?: string | null;
  youtubeAccountId?: string | null;
  youtubeUploadId?: string | null;
  externalPostId?: string | null;
  publishedUrl?: string | null;
  thumbnailStatus?: UnifiedSubStatus;
  thumbnailExternalId?: string | null;
  commentStatus?: UnifiedSubStatus;
  commentExternalId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  retryEligible?: boolean;
  attemptCount?: number;
  maxAttempts?: number;
  nextRetryAt?: string | null;
  lockedAt?: string | null;
  publishedAt?: string | null;
}

export async function updateLegStatus(
  workspaceId: string,
  legId: string,
  patch: UpdateLegPatch,
  client?: UnifiedDbClient
): Promise<UnifiedLegRecord> {
  requireWorkspaceId(workspaceId);
  const sets: string[] = [];
  const params: unknown[] = [];
  const push = (col: string, value: unknown) => {
    params.push(value);
    sets.push(`${col} = $${params.length}`);
  };
  if (patch.status !== undefined) {
    requireLegStatus(patch.status);
    push('status', patch.status);
  }
  if (patch.scheduledFor !== undefined) push('scheduled_for', patch.scheduledFor);
  if (patch.metaDraftId !== undefined) push('meta_draft_id', patch.metaDraftId);
  if (patch.metaJobId !== undefined) push('meta_job_id', patch.metaJobId);
  if (patch.youtubeAccountId !== undefined) push('youtube_account_id', patch.youtubeAccountId);
  if (patch.youtubeUploadId !== undefined) push('youtube_upload_id', patch.youtubeUploadId);
  if (patch.externalPostId !== undefined) push('external_post_id', patch.externalPostId);
  if (patch.publishedUrl !== undefined) push('published_url', patch.publishedUrl);
  if (patch.thumbnailStatus !== undefined) {
    requireSubStatus(patch.thumbnailStatus);
    push('thumbnail_status', patch.thumbnailStatus);
  }
  if (patch.thumbnailExternalId !== undefined)
    push('thumbnail_external_id', patch.thumbnailExternalId);
  if (patch.commentStatus !== undefined) {
    requireSubStatus(patch.commentStatus);
    push('comment_status', patch.commentStatus);
  }
  if (patch.commentExternalId !== undefined) push('comment_external_id', patch.commentExternalId);
  if (patch.errorCode !== undefined) push('error_code', patch.errorCode);
  if (patch.errorMessage !== undefined) push('error_message', patch.errorMessage);
  if (patch.retryEligible !== undefined) push('retry_eligible', patch.retryEligible);
  if (patch.attemptCount !== undefined) push('attempt_count', patch.attemptCount);
  if (patch.maxAttempts !== undefined) push('max_attempts', patch.maxAttempts);
  if (patch.nextRetryAt !== undefined) push('next_retry_at', patch.nextRetryAt);
  if (patch.lockedAt !== undefined) push('locked_at', patch.lockedAt);
  if (patch.publishedAt !== undefined) push('published_at', patch.publishedAt);
  if (sets.length === 0) {
    const current = await queryMapped(
      clientOrPool(client),
      'SELECT * FROM unified_publish_legs WHERE workspace_id = $1 AND id = $2 LIMIT 1',
      [workspaceId, legId]
    );
    const row = current.rows[0] as Record<string, unknown> | undefined;
    if (!row) {
      throw new UnifiedRepositoryError('UNIFIED_NOT_FOUND', 'Leg not found in your workspace.');
    }
    return mapLeg(row);
  }
  params.push(workspaceId, legId);
  const res = await queryMapped(
    clientOrPool(client),
    `UPDATE unified_publish_legs SET ${sets.join(', ')}, updated_at = NOW()
     WHERE workspace_id = $${params.length - 1} AND id = $${params.length}
     RETURNING *`,
    params
  );
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    throw new UnifiedRepositoryError('UNIFIED_NOT_FOUND', 'Leg not found in your workspace.');
  }
  return mapLeg(row);
}
