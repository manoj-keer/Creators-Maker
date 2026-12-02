import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { getConfig } from '../config/env.ts';
import { hashPassword } from '../services/cryptoService.ts';

export type PlatformId = 'instagram' | 'facebook';
export type ThemeMode = 'dark' | 'light' | 'system';
export type MediaKind = 'video' | 'image';
export type UploadStatusType =
  | 'draft'
  | 'scheduled'
  | 'processing'
  | 'published'
  | 'failed';
export type PublishingJobStatus =
  | 'draft'
  | 'pending'
  | 'scheduled'
  | 'processing'
  | 'published'
  | 'failed'
  | 'cancelled';

export type SocialAccountStatus =
  | 'connected'
  | 'pending_page_selection'
  | 'expired'
  | 'disconnected'
  | 'error';

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  displayName: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionRecord {
  tokenHash: string;
  userId: string;
  expiresAt: string;
  createdAt: string;
}

export interface WorkspaceRecord {
  id: string;
  ownerUserId: string;
  name: string;
  subtitle: string;
  creatorHandle: string;
  timezone: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspacePreferencesRecord {
  workspaceId: string;
  theme: ThemeMode;
  compactLayout: boolean;
  reducedMotion: boolean;
  defaultPlatforms: PlatformId[];
  confirmBeforeReset: boolean;
  showHashtagCounter: boolean;
  enforceStrictVideoCheck: boolean;
  enableFirstCommentByDefault: boolean;
  updatedAt: string;
}

export interface MediaStorageRecord {
  id: string;
  workspaceId: string;
  provider: 'cloudinary' | 'local_dev_fallback';
  publicId: string;
  storageUrl: string;
  originalFilename: string;
  mimeType: string;
  mediaKind: MediaKind;
  fileSizeBytes: number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  isPermanentCloud: boolean;
  createdAt: string;
}

export interface PostMediaMetadataRecord {
  id: string;
  draftId: string;
  mediaStorageId: string | null;
  kind: MediaKind;
  name: string;
  type: string;
  sizeBytes: number;
  storageUrl: string;
  publicId: string;
  provider: 'cloudinary' | 'local_dev_fallback';
  isPermanentCloud: boolean;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
}

export interface PublishingJobRecord {
  id: string;
  workspaceId: string;
  draftId: string | null;
  platform: PlatformId;
  status: PublishingJobStatus;
  publishMode: 'immediate' | 'scheduled';
  scheduledFor: string | null;
  timezone: string;
  title: string;
  caption: string;
  firstComment: string;
  mediaKind: MediaKind;
  mediaName: string;
  mediaMimeType: string;
  mediaSizeBytes: number;
  mediaStorageUrl: string;
  mediaProvider: 'cloudinary' | 'local_dev_fallback';
  isPermanentCloud: boolean;
  idempotencyKey: string | null;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  externalContainerId: string | null;
  containerStatusCode: string | null;
  externalPostId: string | null;
  publishedUrl: string | null;
  firstCommentId: string | null;
  platformResponse: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  retryEligible: boolean;
  lockedAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DraftPostRecord {
  id: string;
  workspaceId: string;
  title: string;
  internalNotes: string;
  caption: string;
  firstComment: string;
  platforms: PlatformId[];
  publishMode: 'immediate' | 'scheduled';
  scheduledDate: string;
  scheduledTime: string;
  mediaMeta: PostMediaMetadataRecord | null;
  status: UploadStatusType;
  platformJobs?: PublishingJobRecord[];
  createdAt: string;
  updatedAt: string;
  updatedAtIso?: string;
}

export interface MediaLibraryRecord extends MediaStorageRecord {
  inUseByActiveJobs: boolean;
  activeJobCount: number;
  linkedDraftCount: number;
  linkedDraftIds: string[];
}

export type TemplatePlatformScope = 'both' | 'instagram' | 'facebook';

export interface CaptionTemplateRecord {
  id: string;
  workspaceId: string;
  title: string;
  category: string;
  caption: string;
  firstComment: string;
  platformScope: TemplatePlatformScope;
  instagramCaptionOverride: string;
  facebookCaptionOverride: string;
  createdAt: string;
  updatedAt: string;
}

export type NotificationCategory =
  | 'publishing_success'
  | 'publishing_failure'
  | 'scheduled_processing'
  | 'media_upload'
  | 'account_connection';

export type NotificationSeverity = 'success' | 'warning' | 'error' | 'info';

export interface WorkspaceNotificationRecord {
  id: string;
  workspaceId: string;
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  message: string;
  relatedDraftId: string | null;
  relatedJobId: string | null;
  relatedMediaId: string | null;
  platform: PlatformId | null;
  isRead: boolean;
  createdAt: string;
}

export interface DiscoveredFacebookPage {
  id: string;
  name: string;
  category?: string;
  encryptedPageToken: string;
  instagramBusinessAccountId?: string;
}

export interface ConnectedSocialAccountRecord {
  id: string;
  workspaceId: string;
  platform: PlatformId;
  status: SocialAccountStatus;
  platformAccountId: string | null;
  accountName: string | null;
  accountHandle: string | null;
  accountType: string | null;
  selectedFacebookPageId: string | null;
  selectedFacebookPageName: string | null;
  availablePages: DiscoveredFacebookPage[];
  grantedScopes: string[];
  encryptedUserAccessToken: string | null;
  encryptedPageAccessToken: string | null;
  tokenExpiresAt: string | null;
  tokenType: string | null;
  tokenIssuedAt: string | null;
  dataAccessExpiresAt: string | null;
  metaAppId: string | null;
  lastValidatedAt: string | null;
  lastRefreshAttemptAt: string | null;
  lastRefreshResult: string | null;
  connectedAt: string | null;
  disconnectedAt: string | null;
  lastErrorMessage: string | null;
  updatedAt: string;
}

export interface PublicConnectedAccountDTO {
  id: string;
  platform: PlatformId;
  status: SocialAccountStatus;
  platformAccountId: string | null;
  accountName: string | null;
  accountHandle: string | null;
  accountType: string | null;
  selectedFacebookPageId: string | null;
  selectedFacebookPageName: string | null;
  availablePages: Array<{
    id: string;
    name: string;
    category?: string;
    hasInstagramCreator?: boolean;
  }>;
  grantedScopes: string[];
  tokenExpiresAt: string | null;
  tokenType: string | null;
  tokenIssuedAt: string | null;
  dataAccessExpiresAt: string | null;
  metaAppId: string | null;
  lastValidatedAt: string | null;
  lastRefreshAttemptAt: string | null;
  lastRefreshResult: string | null;
  connectedAt: string | null;
  disconnectedAt: string | null;
  lastErrorMessage: string | null;
  updatedAt: string;
}

export interface OAuthStateRecord {
  stateToken: string;
  workspaceId: string;
  userId: string;
  platform: PlatformId;
  redirectUri: string;
  consumed: boolean;
  expiresAt: string;
  createdAt: string;
}

export interface ActivityRecord {
  id: string;
  workspaceId: string;
  title: string;
  detail: string;
  type: string;
  timestamp: string;
  createdAt: string;
}

interface LocalStoreData {
  users: UserRecord[];
  sessions: SessionRecord[];
  workspaces: WorkspaceRecord[];
  preferences: WorkspacePreferencesRecord[];
  mediaStorage: MediaStorageRecord[];
  drafts: DraftPostRecord[];
  socialAccounts: ConnectedSocialAccountRecord[];
  oauthStates: OAuthStateRecord[];
  publishingJobs: PublishingJobRecord[];
  activities: ActivityRecord[];
  captionTemplates?: CaptionTemplateRecord[];
  notifications?: WorkspaceNotificationRecord[];
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const LOCAL_DB_FILE = path.join(DATA_DIR, 'cm_studio_db.json');

let pgPool: Pool | null = null;
let pgSchemaInitialized = false;
let pgSchemaInitPromise: Promise<void> | null = null;

function getPgPool(): Pool | null {
  const { databaseUrl } = getConfig();
  if (!databaseUrl) return null;
  if (!pgPool) {
    const requiresSsl =
      databaseUrl.includes('sslmode=require') ||
      databaseUrl.includes('neon.tech') ||
      databaseUrl.includes('supabase.co');
    const parsedMax = Number(process.env.PG_POOL_MAX || '10');
    const maxConnections =
      Number.isInteger(parsedMax) && parsedMax >= 2 && parsedMax <= 50
        ? parsedMax
        : 10;
    pgPool = new Pool({
      connectionString: databaseUrl,
      max: maxConnections,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 10000,
      allowExitOnIdle: true,
      ssl: requiresSsl
        ? { rejectUnauthorized: process.env.PGSSLREJECTUNAUTHORIZED !== 'false' }
        : undefined,
    });
    pgPool.on('error', (err) => {
      console.error('PostgreSQL pool idle client error:', err.message);
    });
  }
  return pgPool;
}

async function ensurePgSchema(): Promise<void> {
  const pool = getPgPool();
  if (!pool || pgSchemaInitialized) return;
  if (!pgSchemaInitPromise) {
    pgSchemaInitPromise = (async () => {
      const schemaPath = path.resolve(process.cwd(), 'server/db/schema.sql');
      const sql = fs.readFileSync(schemaPath, 'utf8');
      await pool.query(sql);
      pgSchemaInitialized = true;
    })().finally(() => {
      pgSchemaInitPromise = null;
    });
  }
  await pgSchemaInitPromise;
}

function loadLocalStore(): LocalStoreData {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(LOCAL_DB_FILE)) {
    const defaultUserId = 'usr_studio_default';
    const defaultWorkspaceId = 'wks_studio_default';
    const nowIso = new Date().toISOString();
    const initial: LocalStoreData = {
      users: [
        {
          id: defaultUserId,
          email: 'creator@cmstudio.local',
          passwordHash: hashPassword('CreatorStudioPass!2026'),
          displayName: 'Studio Creator',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      sessions: [],
      workspaces: [
        {
          id: defaultWorkspaceId,
          ownerUserId: defaultUserId,
          name: 'CM Studio',
          subtitle: "Creator's Maker",
          creatorHandle: '@creator',
          timezone: 'UTC',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      preferences: [
        {
          workspaceId: defaultWorkspaceId,
          theme: 'dark',
          compactLayout: false,
          reducedMotion: false,
          defaultPlatforms: [],
          confirmBeforeReset: true,
          showHashtagCounter: true,
          enforceStrictVideoCheck: true,
          enableFirstCommentByDefault: true,
          updatedAt: nowIso,
        },
      ],
      mediaStorage: [],
      drafts: [],
      socialAccounts: [],
      oauthStates: [],
      publishingJobs: [],
      activities: [],
      captionTemplates: [],
      notifications: [],
    };
    fs.writeFileSync(LOCAL_DB_FILE, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }

  try {
    const raw = fs.readFileSync(LOCAL_DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as LocalStoreData;
    if (!Array.isArray(parsed.publishingJobs)) {
      parsed.publishingJobs = [];
    }
    if (!Array.isArray(parsed.captionTemplates)) {
      parsed.captionTemplates = [];
    }
    if (!Array.isArray(parsed.notifications)) {
      parsed.notifications = [];
    }
    return parsed;
  } catch {
    fs.unlinkSync(LOCAL_DB_FILE);
    return loadLocalStore();
  }
}

function saveLocalStore(data: LocalStoreData): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(LOCAL_DB_FILE, JSON.stringify(data, null, 2), 'utf8');
}

function formatTimeShort(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function mapPgRowToPublishingJob(r: Record<string, unknown>): PublishingJobRecord {
  return {
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    draftId: r.draft_id ? String(r.draft_id) : null,
    platform: r.platform as PlatformId,
    status: (r.status as PublishingJobStatus) || 'pending',
    publishMode: r.publish_mode === 'scheduled' ? 'scheduled' : 'immediate',
    scheduledFor: r.scheduled_for
      ? new Date(r.scheduled_for as string | Date).toISOString()
      : null,
    timezone: String(r.timezone || 'UTC'),
    title: String(r.title || ''),
    caption: String(r.caption || ''),
    firstComment: String(r.first_comment || ''),
    mediaKind: r.media_kind === 'image' ? 'image' : 'video',
    mediaName: String(r.media_name || ''),
    mediaMimeType: String(r.media_mime_type || ''),
    mediaSizeBytes: Number(r.media_size_bytes || 0),
    mediaStorageUrl: String(r.media_storage_url || ''),
    mediaProvider:
      r.media_provider === 'cloudinary' ? 'cloudinary' : 'local_dev_fallback',
    isPermanentCloud: Boolean(r.is_permanent_cloud),
    idempotencyKey: r.idempotency_key ? String(r.idempotency_key) : null,
    attemptCount: Number(r.attempt_count || 0),
    maxAttempts: Number(r.max_attempts || 3),
    nextRetryAt: r.next_retry_at
      ? new Date(r.next_retry_at as string | Date).toISOString()
      : null,
    externalContainerId: r.external_container_id
      ? String(r.external_container_id)
      : null,
    containerStatusCode: r.container_status_code
      ? String(r.container_status_code)
      : null,
    externalPostId: r.external_post_id ? String(r.external_post_id) : null,
    publishedUrl: r.published_url ? String(r.published_url) : null,
    firstCommentId: r.first_comment_id ? String(r.first_comment_id) : null,
    platformResponse:
      typeof r.platform_response_json === 'object' && r.platform_response_json
        ? (r.platform_response_json as Record<string, unknown>)
        : {},
    errorCode: r.error_code ? String(r.error_code) : null,
    errorMessage: r.error_message ? String(r.error_message) : null,
    retryEligible: r.retry_eligible !== false,
    lockedAt: r.locked_at
      ? new Date(r.locked_at as string | Date).toISOString()
      : null,
    publishedAt: r.published_at
      ? new Date(r.published_at as string | Date).toISOString()
      : null,
    createdAt: new Date(r.created_at as string | Date).toISOString(),
    updatedAt: new Date(r.updated_at as string | Date).toISOString(),
  };
}

/**
 * Computes aggregate post status from latest platform jobs.
 * CRITICAL RULE: Never mark the overall post as 'published' if only one of multiple selected platforms succeeded.
 */
export function computeAggregateDraftStatus(
  selectedPlatforms: PlatformId[],
  jobs: PublishingJobRecord[]
): UploadStatusType {
  // Get latest non-cancelled job per platform
  const latestByPlatform = new Map<PlatformId, PublishingJobRecord>();
  const sorted = [...jobs].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
  for (const job of sorted) {
    if (!latestByPlatform.has(job.platform)) {
      latestByPlatform.set(job.platform, job);
    }
  }

  const targetPlatforms =
    selectedPlatforms.length > 0
      ? selectedPlatforms
      : Array.from(latestByPlatform.keys());

  if (targetPlatforms.length === 0 || latestByPlatform.size === 0) {
    return 'draft';
  }

  const statuses: PublishingJobStatus[] = targetPlatforms.map(
    (p) => latestByPlatform.get(p)?.status || 'draft'
  );

  // If all latest jobs were cancelled or draft -> 'draft'
  if (statuses.every((s) => s === 'cancelled' || s === 'draft')) {
    return 'draft';
  }

  // If any platform is currently processing, pending, or scheduled -> 'processing'
  if (
    statuses.some(
      (s) => s === 'processing' || s === 'pending' || s === 'scheduled'
    )
  ) {
    return 'processing';
  }

  // Only mark overall draft as 'published' if EVERY selected platform succeeded!
  if (
    targetPlatforms.length > 0 &&
    statuses.every((s) => s === 'published')
  ) {
    return 'published';
  }

  // If any platform failed (even if another platform succeeded), overall status is 'failed'
  if (statuses.some((s) => s === 'failed')) {
    return 'failed';
  }

  return 'draft';
}

/**
 * Sanitizes a social account record into a public DTO that NEVER exposes access tokens.
 */
export function toPublicSocialAccountDTO(
  record: ConnectedSocialAccountRecord
): PublicConnectedAccountDTO {
  return {
    id: record.id,
    platform: record.platform,
    status: record.status,
    platformAccountId: record.platformAccountId,
    accountName: record.accountName,
    accountHandle: record.accountHandle,
    accountType: record.accountType,
    selectedFacebookPageId: record.selectedFacebookPageId,
    selectedFacebookPageName: record.selectedFacebookPageName,
    availablePages: (record.availablePages || []).map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      hasInstagramCreator: Boolean(p.instagramBusinessAccountId),
    })),
    grantedScopes: record.grantedScopes || [],
    tokenExpiresAt: record.tokenExpiresAt,
    tokenType: record.tokenType ?? null,
    tokenIssuedAt: record.tokenIssuedAt ?? null,
    dataAccessExpiresAt: record.dataAccessExpiresAt ?? null,
    metaAppId: record.metaAppId ?? null,
    lastValidatedAt: record.lastValidatedAt ?? null,
    lastRefreshAttemptAt: record.lastRefreshAttemptAt ?? null,
    lastRefreshResult: record.lastRefreshResult ?? null,
    connectedAt: record.connectedAt,
    disconnectedAt: record.disconnectedAt,
    lastErrorMessage: record.lastErrorMessage,
    updatedAt: record.updatedAt,
  };
}

export const dbRepository = {
  isPostgresConfigured(): boolean {
    return Boolean(getConfig().databaseUrl);
  },

  async checkDatabaseHealth(): Promise<{
    healthy: boolean;
    mode: 'postgresql_neon' | 'local_persisted_store';
    latencyMs: number;
  }> {
    const started = Date.now();
    const pool = getPgPool();
    if (pool) {
      try {
        await ensurePgSchema();
        await pool.query('SELECT 1');
        return {
          healthy: true,
          mode: 'postgresql_neon',
          latencyMs: Date.now() - started,
        };
      } catch {
        return {
          healthy: false,
          mode: 'postgresql_neon',
          latencyMs: Date.now() - started,
        };
      }
    }
    return {
      healthy: true,
      mode: 'local_persisted_store',
      latencyMs: Date.now() - started,
    };
  },

  async pruneExpiredRecords(): Promise<void> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await Promise.all([
        pool.query(`DELETE FROM sessions WHERE expires_at <= NOW()`),
        pool.query(
          `DELETE FROM oauth_state_records WHERE expires_at <= NOW() - INTERVAL '1 hour'`
        ),
      ]);
      return;
    }

    const store = loadLocalStore();
    const nowMs = Date.now();
    const prevSessions = store.sessions.length;
    const prevStates = store.oauthStates.length;
    store.sessions = store.sessions.filter(
      (s) => new Date(s.expiresAt).getTime() > nowMs
    );
    store.oauthStates = store.oauthStates.filter(
      (s) => new Date(s.expiresAt).getTime() > nowMs - 3600000
    );
    if (
      store.sessions.length !== prevSessions ||
      store.oauthStates.length !== prevStates
    ) {
      saveLocalStore(store);
    }
  },

  async checkDatabaseReadiness(): Promise<{
    ready: boolean;
    engine: 'postgresql' | 'local_postgres_compatible_store';
    latencyMs: number;
    error?: string;
  }> {
    const started = Date.now();
    const pool = getPgPool();
    if (pool) {
      try {
        await ensurePgSchema();
        await pool.query('SELECT 1');
        return {
          ready: true,
          engine: 'postgresql',
          latencyMs: Date.now() - started,
        };
      } catch (err) {
        return {
          ready: false,
          engine: 'postgresql',
          latencyMs: Date.now() - started,
          error:
            err instanceof Error
              ? err.message
              : 'PostgreSQL connectivity check failed.',
        };
      }
    }

    try {
      loadLocalStore();
      return {
        ready: true,
        engine: 'local_postgres_compatible_store',
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      return {
        ready: false,
        engine: 'local_postgres_compatible_store',
        latencyMs: Date.now() - started,
        error:
          err instanceof Error ? err.message : 'Local persistence unavailable.',
      };
    }
  },

  async closePool(): Promise<void> {
    if (pgPool) {
      const current = pgPool;
      pgPool = null;
      pgSchemaInitialized = false;
      pgSchemaInitPromise = null;
      await current.end();
    }
  },

  async ensureDefaultStudioAccount(): Promise<{
    user: UserRecord;
    workspace: WorkspaceRecord;
    preferences: WorkspacePreferencesRecord;
  }> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const defaultUserId = 'usr_studio_default';
      const defaultWorkspaceId = 'wks_studio_default';
      const defaultPass = hashPassword('CreatorStudioPass!2026');

      await pool.query(
        `INSERT INTO users (id, email, password_hash, display_name)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO NOTHING`,
        [defaultUserId, 'creator@cmstudio.local', defaultPass, 'Studio Creator']
      );

      const userRes = await pool.query(
        `SELECT * FROM users WHERE email = $1 LIMIT 1`,
        ['creator@cmstudio.local']
      );
      const u = userRes.rows[0];

      await pool.query(
        `INSERT INTO workspaces (id, owner_user_id, name, subtitle, creator_handle, timezone)
         VALUES ($1, $2, 'CM Studio', 'Creator''s Maker', '@creator', 'UTC')
         ON CONFLICT (id) DO NOTHING`,
        [defaultWorkspaceId, u.id]
      );

      await pool.query(
        `INSERT INTO workspace_preferences (workspace_id)
         VALUES ($1)
         ON CONFLICT (workspace_id) DO NOTHING`,
        [defaultWorkspaceId]
      );

      const wksRes = await pool.query(
        `SELECT * FROM workspaces WHERE owner_user_id = $1 LIMIT 1`,
        [u.id]
      );
      const w = wksRes.rows[0];

      const prefRes = await pool.query(
        `SELECT * FROM workspace_preferences WHERE workspace_id = $1 LIMIT 1`,
        [w.id]
      );
      const p = prefRes.rows[0];

      return {
        user: {
          id: u.id,
          email: u.email,
          passwordHash: u.password_hash,
          displayName: u.display_name,
          createdAt: new Date(u.created_at).toISOString(),
          updatedAt: new Date(u.updated_at).toISOString(),
        },
        workspace: {
          id: w.id,
          ownerUserId: w.owner_user_id,
          name: w.name,
          subtitle: w.subtitle,
          creatorHandle: w.creator_handle,
          timezone: w.timezone,
          createdAt: new Date(w.created_at).toISOString(),
          updatedAt: new Date(w.updated_at).toISOString(),
        },
        preferences: {
          workspaceId: p.workspace_id,
          theme: p.theme,
          compactLayout: p.compact_layout,
          reducedMotion: p.reduced_motion,
          defaultPlatforms: p.default_platforms || [],
          confirmBeforeReset: p.confirm_before_reset,
          showHashtagCounter: p.show_hashtag_counter,
          enforceStrictVideoCheck: p.enforce_strict_video_check,
          enableFirstCommentByDefault: p.enable_first_comment_by_default,
          updatedAt: new Date(p.updated_at).toISOString(),
        },
      };
    }

    const store = loadLocalStore();
    const user = store.users[0];
    const workspace =
      store.workspaces.find((w) => w.ownerUserId === user.id) ||
      store.workspaces[0];
    const preferences =
      store.preferences.find((p) => p.workspaceId === workspace.id) ||
      store.preferences[0];
    return { user, workspace, preferences };
  },

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const cleanEmail = email.trim().toLowerCase();
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1`,
        [cleanEmail]
      );
      if (res.rowCount === 0) return null;
      const u = res.rows[0];
      return {
        id: u.id,
        email: u.email,
        passwordHash: u.password_hash,
        displayName: u.display_name,
        createdAt: new Date(u.created_at).toISOString(),
        updatedAt: new Date(u.updated_at).toISOString(),
      };
    }
    const store = loadLocalStore();
    return (
      store.users.find((u) => u.email.toLowerCase() === cleanEmail) || null
    );
  },

  async findUserById(userId: string): Promise<UserRecord | null> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT * FROM users WHERE id = $1 LIMIT 1`,
        [userId]
      );
      if (res.rowCount === 0) return null;
      const u = res.rows[0];
      return {
        id: u.id,
        email: u.email,
        passwordHash: u.password_hash,
        displayName: u.display_name,
        createdAt: new Date(u.created_at).toISOString(),
        updatedAt: new Date(u.updated_at).toISOString(),
      };
    }
    const store = loadLocalStore();
    return store.users.find((u) => u.id === userId) || null;
  },

  async createUserWithWorkspace(params: {
    email: string;
    passwordHash: string;
    displayName: string;
    workspaceName?: string;
  }): Promise<{
    user: UserRecord;
    workspace: WorkspaceRecord;
    preferences: WorkspacePreferencesRecord;
  }> {
    const nowIso = new Date().toISOString();
    const userId = `usr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const workspaceId = `wks_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const wksName = params.workspaceName?.trim() || 'CM Studio';
    const handle = `@${params.displayName
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '')
      .slice(0, 18) || 'creator'}`;

    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO users (id, email, password_hash, display_name)
           VALUES ($1, $2, $3, $4)`,
          [
            userId,
            params.email.trim().toLowerCase(),
            params.passwordHash,
            params.displayName.trim(),
          ]
        );
        await client.query(
          `INSERT INTO workspaces (id, owner_user_id, name, subtitle, creator_handle, timezone)
           VALUES ($1, $2, $3, 'Creator''s Maker', $4, 'UTC')`,
          [workspaceId, userId, wksName, handle]
        );
        await client.query(
          `INSERT INTO workspace_preferences (workspace_id) VALUES ($1)`,
          [workspaceId]
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
      const bundle = await this.getWorkspaceBundleForUser(userId);
      if (!bundle) {
        throw new Error('Failed to load newly created workspace bundle.');
      }
      return bundle;
    }

    const store = loadLocalStore();
    const user: UserRecord = {
      id: userId,
      email: params.email.trim().toLowerCase(),
      passwordHash: params.passwordHash,
      displayName: params.displayName.trim(),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const workspace: WorkspaceRecord = {
      id: workspaceId,
      ownerUserId: userId,
      name: wksName,
      subtitle: "Creator's Maker",
      creatorHandle: handle,
      timezone: 'UTC',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const preferences: WorkspacePreferencesRecord = {
      workspaceId,
      theme: 'dark',
      compactLayout: false,
      reducedMotion: false,
      defaultPlatforms: [],
      confirmBeforeReset: true,
      showHashtagCounter: true,
      enforceStrictVideoCheck: true,
      enableFirstCommentByDefault: true,
      updatedAt: nowIso,
    };

    store.users.push(user);
    store.workspaces.push(workspace);
    store.preferences.push(preferences);
    saveLocalStore(store);

    return { user, workspace, preferences };
  },

  async createSession(
    tokenHash: string,
    userId: string,
    expiresAt: Date
  ): Promise<void> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await pool.query(
        `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
        [tokenHash, userId, expiresAt.toISOString()]
      );
      return;
    }
    const store = loadLocalStore();
    store.sessions = store.sessions.filter(
      (s) => new Date(s.expiresAt).getTime() > Date.now()
    );
    store.sessions.push({
      tokenHash,
      userId,
      expiresAt: expiresAt.toISOString(),
      createdAt: new Date().toISOString(),
    });
    saveLocalStore(store);
  },

  async findValidSessionUser(tokenHash: string): Promise<UserRecord | null> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT u.* FROM sessions s
         INNER JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > NOW()
         LIMIT 1`,
        [tokenHash]
      );
      if (res.rowCount === 0) return null;
      const u = res.rows[0];
      return {
        id: u.id,
        email: u.email,
        passwordHash: u.password_hash,
        displayName: u.display_name,
        createdAt: new Date(u.created_at).toISOString(),
        updatedAt: new Date(u.updated_at).toISOString(),
      };
    }

    const store = loadLocalStore();
    const session = store.sessions.find(
      (s) =>
        s.tokenHash === tokenHash &&
        new Date(s.expiresAt).getTime() > Date.now()
    );
    if (!session) return null;
    return store.users.find((u) => u.id === session.userId) || null;
  },

  async deleteSession(tokenHash: string): Promise<void> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await pool.query(`DELETE FROM sessions WHERE token_hash = $1`, [
        tokenHash,
      ]);
      return;
    }
    const store = loadLocalStore();
    store.sessions = store.sessions.filter((s) => s.tokenHash !== tokenHash);
    saveLocalStore(store);
  },

  async getWorkspaceBundleForUser(userId: string): Promise<{
    user: UserRecord;
    workspace: WorkspaceRecord;
    preferences: WorkspacePreferencesRecord;
  } | null> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const uRes = await pool.query(
        `SELECT * FROM users WHERE id = $1 LIMIT 1`,
        [userId]
      );
      if (uRes.rowCount === 0) {
        return null;
      }
      const u = uRes.rows[0];
      const wRes = await pool.query(
        `SELECT * FROM workspaces WHERE owner_user_id = $1 LIMIT 1`,
        [userId]
      );
      if (wRes.rowCount === 0) {
        return null;
      }
      const w = wRes.rows[0];
      const pRes = await pool.query(
        `SELECT * FROM workspace_preferences WHERE workspace_id = $1 LIMIT 1`,
        [w.id]
      );
      const p = pRes.rows[0];
      if (!p) {
        return null;
      }

      return {
        user: {
          id: u.id,
          email: u.email,
          passwordHash: u.password_hash,
          displayName: u.display_name,
          createdAt: new Date(u.created_at).toISOString(),
          updatedAt: new Date(u.updated_at).toISOString(),
        },
        workspace: {
          id: w.id,
          ownerUserId: w.owner_user_id,
          name: w.name,
          subtitle: w.subtitle,
          creatorHandle: w.creator_handle,
          timezone: w.timezone,
          createdAt: new Date(w.created_at).toISOString(),
          updatedAt: new Date(w.updated_at).toISOString(),
        },
        preferences: {
          workspaceId: p.workspace_id,
          theme: p.theme,
          compactLayout: p.compact_layout,
          reducedMotion: p.reduced_motion,
          defaultPlatforms: p.default_platforms || [],
          confirmBeforeReset: p.confirm_before_reset,
          showHashtagCounter: p.show_hashtag_counter,
          enforceStrictVideoCheck: p.enforce_strict_video_check,
          enableFirstCommentByDefault: p.enable_first_comment_by_default,
          updatedAt: new Date(p.updated_at).toISOString(),
        },
      };
    }

    const store = loadLocalStore();
    const user = store.users.find((u) => u.id === userId);
    if (!user) return null;
    const workspace = store.workspaces.find((w) => w.ownerUserId === user.id);
    if (!workspace) return null;
    const preferences = store.preferences.find(
      (p) => p.workspaceId === workspace.id
    );
    if (!preferences) return null;
    return { user, workspace, preferences };
  },

  async getWorkspaceById(workspaceId: string): Promise<WorkspaceRecord | null> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT * FROM workspaces WHERE id = $1 LIMIT 1`,
        [workspaceId]
      );
      if (res.rowCount === 0) return null;
      const w = res.rows[0];
      return {
        id: w.id,
        ownerUserId: w.owner_user_id,
        name: w.name,
        subtitle: w.subtitle,
        creatorHandle: w.creator_handle,
        timezone: w.timezone,
        createdAt: new Date(w.created_at).toISOString(),
        updatedAt: new Date(w.updated_at).toISOString(),
      };
    }
    const store = loadLocalStore();
    return store.workspaces.find((w) => w.id === workspaceId) || null;
  },

  async updateWorkspaceAndPreferences(
    workspaceId: string,
    updates: {
      theme?: ThemeMode;
      compactLayout?: boolean;
      reducedMotion?: boolean;
      workspaceName?: string;
      workspaceSubtitle?: string;
      creatorHandle?: string;
      timezone?: string;
      defaultPlatforms?: PlatformId[];
      confirmBeforeReset?: boolean;
      showHashtagCounter?: boolean;
      enforceStrictVideoCheck?: boolean;
      enableFirstCommentByDefault?: boolean;
    }
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      if (
        updates.workspaceName !== undefined ||
        updates.creatorHandle !== undefined ||
        updates.timezone !== undefined
      ) {
        await pool.query(
          `UPDATE workspaces
           SET name = COALESCE($2, name),
               creator_handle = COALESCE($3, creator_handle),
               timezone = COALESCE($4, timezone),
               updated_at = NOW()
           WHERE id = $1`,
          [
            workspaceId,
            updates.workspaceName ?? null,
            updates.creatorHandle ?? null,
            updates.timezone ?? null,
          ]
        );
      }

      await pool.query(
        `UPDATE workspace_preferences
         SET theme = COALESCE($2, theme),
             compact_layout = COALESCE($3, compact_layout),
             reduced_motion = COALESCE($4, reduced_motion),
             default_platforms = COALESCE($5::jsonb, default_platforms),
             confirm_before_reset = COALESCE($6, confirm_before_reset),
             show_hashtag_counter = COALESCE($7, show_hashtag_counter),
             enforce_strict_video_check = COALESCE($8, enforce_strict_video_check),
             enable_first_comment_by_default = COALESCE($9, enable_first_comment_by_default),
             updated_at = NOW()
         WHERE workspace_id = $1`,
        [
          workspaceId,
          updates.theme ?? null,
          updates.compactLayout ?? null,
          updates.reducedMotion ?? null,
          updates.defaultPlatforms
            ? JSON.stringify(updates.defaultPlatforms)
            : null,
          updates.confirmBeforeReset ?? null,
          updates.showHashtagCounter ?? null,
          updates.enforceStrictVideoCheck ?? null,
          updates.enableFirstCommentByDefault ?? null,
        ]
      );
      return;
    }

    const store = loadLocalStore();
    const wks = store.workspaces.find((w) => w.id === workspaceId);
    if (wks) {
      if (updates.workspaceName !== undefined) wks.name = updates.workspaceName;
      if (updates.workspaceSubtitle !== undefined)
        wks.subtitle = updates.workspaceSubtitle;
      if (updates.creatorHandle !== undefined)
        wks.creatorHandle = updates.creatorHandle;
      if (updates.timezone !== undefined) wks.timezone = updates.timezone;
      wks.updatedAt = nowIso;
    }

    const pref = store.preferences.find((p) => p.workspaceId === workspaceId);
    if (pref) {
      if (updates.theme !== undefined) pref.theme = updates.theme;
      if (updates.compactLayout !== undefined)
        pref.compactLayout = updates.compactLayout;
      if (updates.reducedMotion !== undefined)
        pref.reducedMotion = updates.reducedMotion;
      if (updates.defaultPlatforms !== undefined)
        pref.defaultPlatforms = updates.defaultPlatforms;
      if (updates.confirmBeforeReset !== undefined)
        pref.confirmBeforeReset = updates.confirmBeforeReset;
      if (updates.showHashtagCounter !== undefined)
        pref.showHashtagCounter = updates.showHashtagCounter;
      if (updates.enforceStrictVideoCheck !== undefined)
        pref.enforceStrictVideoCheck = updates.enforceStrictVideoCheck;
      if (updates.enableFirstCommentByDefault !== undefined)
        pref.enableFirstCommentByDefault = updates.enableFirstCommentByDefault;
      pref.updatedAt = nowIso;
    }

    saveLocalStore(store);
  },

  // ============================================================================
  // Media Storage Records
  // ============================================================================
  async createMediaStorageRecord(
    record: Omit<MediaStorageRecord, 'createdAt'>
  ): Promise<MediaStorageRecord> {
    const nowIso = new Date().toISOString();
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await pool.query(
        `INSERT INTO media_storage_records (
           id, workspace_id, provider, public_id, storage_url, original_filename,
           mime_type, media_kind, file_size_bytes, duration_seconds, width, height, is_permanent_cloud
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          record.id,
          record.workspaceId,
          record.provider,
          record.publicId,
          record.storageUrl,
          record.originalFilename,
          record.mimeType,
          record.mediaKind,
          record.fileSizeBytes,
          record.durationSeconds,
          record.width,
          record.height,
          record.isPermanentCloud,
        ]
      );
      return { ...record, createdAt: nowIso };
    }

    const store = loadLocalStore();
    const full: MediaStorageRecord = { ...record, createdAt: nowIso };
    store.mediaStorage.unshift(full);
    saveLocalStore(store);
    return full;
  },

  async getMediaStorageRecordById(
    id: string,
    workspaceId?: string
  ): Promise<MediaStorageRecord | null> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = workspaceId
        ? await pool.query(
            `SELECT * FROM media_storage_records WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
            [id, workspaceId]
          )
        : await pool.query(
            `SELECT * FROM media_storage_records WHERE id = $1 LIMIT 1`,
            [id]
          );
      if (res.rowCount === 0) return null;
      const r = res.rows[0];
      return {
        id: r.id,
        workspaceId: r.workspace_id,
        provider: r.provider,
        publicId: r.public_id,
        storageUrl: r.storage_url,
        originalFilename: r.original_filename,
        mimeType: r.mime_type,
        mediaKind: r.media_kind,
        fileSizeBytes: Number(r.file_size_bytes),
        durationSeconds: r.duration_seconds ? Number(r.duration_seconds) : null,
        width: r.width,
        height: r.height,
        isPermanentCloud: r.is_permanent_cloud,
        createdAt: new Date(r.created_at).toISOString(),
      };
    }

    const store = loadLocalStore();
    return (
      store.mediaStorage.find(
        (m) => m.id === id && (!workspaceId || m.workspaceId === workspaceId)
      ) || null
    );
  },

  async findMediaStorageRecordByLocalFilename(
    filename: string,
    workspaceId: string
  ): Promise<MediaStorageRecord | null> {
    const safeName = path.basename(filename);
    const expectedSuffix = `/api/media/raw/${safeName}`;
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT * FROM media_storage_records
         WHERE workspace_id = $1
           AND (public_id = $2 OR storage_url LIKE $3)
         LIMIT 1`,
        [workspaceId, `local/${safeName}`, `%${expectedSuffix}`]
      );
      if (res.rowCount === 0) return null;
      const r = res.rows[0];
      return {
        id: r.id,
        workspaceId: r.workspace_id,
        provider: r.provider,
        publicId: r.public_id,
        storageUrl: r.storage_url,
        originalFilename: r.original_filename,
        mimeType: r.mime_type,
        mediaKind: r.media_kind,
        fileSizeBytes: Number(r.file_size_bytes),
        durationSeconds: r.duration_seconds ? Number(r.duration_seconds) : null,
        width: r.width,
        height: r.height,
        isPermanentCloud: r.is_permanent_cloud,
        createdAt: new Date(r.created_at).toISOString(),
      };
    }

    const store = loadLocalStore();
    return (
      store.mediaStorage.find(
        (m) =>
          m.workspaceId === workspaceId &&
          (m.publicId === `local/${safeName}` ||
            m.storageUrl.endsWith(expectedSuffix))
      ) || null
    );
  },

  async listMediaLibraryRecords(
    workspaceId: string,
    preloadedJobs?: PublishingJobRecord[]
  ): Promise<MediaLibraryRecord[]> {
    const pool = getPgPool();
    let baseRecords: MediaStorageRecord[] = [];
    let linkedByMediaId = new Map<string, string[]>();

    if (pool) {
      await ensurePgSchema();
      const [mediaRes, metaRes] = await Promise.all([
        pool.query(
          `SELECT * FROM media_storage_records WHERE workspace_id = $1 ORDER BY created_at DESC`,
          [workspaceId]
        ),
        pool.query(
          `SELECT pmm.media_storage_id, pmm.storage_url, pmm.draft_id
           FROM post_media_metadata pmm
           INNER JOIN draft_posts dp ON dp.id = pmm.draft_id
           WHERE dp.workspace_id = $1`,
          [workspaceId]
        ),
      ]);

      baseRecords = mediaRes.rows.map((r) => ({
        id: r.id,
        workspaceId: r.workspace_id,
        provider: r.provider,
        publicId: r.public_id,
        storageUrl: r.storage_url,
        originalFilename: r.original_filename,
        mimeType: r.mime_type,
        mediaKind: r.media_kind,
        fileSizeBytes: Number(r.file_size_bytes),
        durationSeconds: r.duration_seconds ? Number(r.duration_seconds) : null,
        width: r.width,
        height: r.height,
        isPermanentCloud: r.is_permanent_cloud,
        createdAt: new Date(r.created_at).toISOString(),
      }));

      for (const mRow of metaRes.rows) {
        const medId = mRow.media_storage_id ? String(mRow.media_storage_id) : '';
        if (medId) {
          const arr = linkedByMediaId.get(medId) || [];
          arr.push(String(mRow.draft_id));
          linkedByMediaId.set(medId, arr);
        }
      }
    } else {
      const store = loadLocalStore();
      baseRecords = store.mediaStorage
        .filter((m) => m.workspaceId === workspaceId)
        .sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
      for (const d of store.drafts) {
        if (d.workspaceId === workspaceId && d.mediaMeta?.mediaStorageId) {
          const arr = linkedByMediaId.get(d.mediaMeta.mediaStorageId) || [];
          arr.push(d.id);
          linkedByMediaId.set(d.mediaMeta.mediaStorageId, arr);
        }
      }
    }

    const jobs = preloadedJobs ?? (await this.listPublishingJobs(workspaceId));
    const activeJobs = jobs.filter(
      (j) =>
        j.status === 'pending' ||
        j.status === 'scheduled' ||
        j.status === 'processing'
    );

    return baseRecords.map((rec) => {
      const linkedDraftIds = linkedByMediaId.get(rec.id) || [];
      const matchingActiveJobs = activeJobs.filter(
        (j) =>
          (j.mediaStorageUrl && j.mediaStorageUrl === rec.storageUrl) ||
          (j.draftId && linkedDraftIds.includes(j.draftId))
      );
      return {
        ...rec,
        inUseByActiveJobs: matchingActiveJobs.length > 0,
        activeJobCount: matchingActiveJobs.length,
        linkedDraftCount: linkedDraftIds.length,
        linkedDraftIds,
      };
    });
  },

  async findActiveJobsUsingMedia(
    mediaId: string,
    workspaceId: string
  ): Promise<PublishingJobRecord[]> {
    const mediaRecord = await this.getMediaStorageRecordById(
      mediaId,
      workspaceId
    );
    if (!mediaRecord) return [];

    const [drafts, jobs] = await Promise.all([
      this.listDrafts(workspaceId),
      this.listPublishingJobs(workspaceId),
    ]);

    const linkedDraftIds = new Set(
      drafts
        .filter(
          (d) =>
            d.mediaMeta?.mediaStorageId === mediaId ||
            (d.mediaMeta?.storageUrl &&
              d.mediaMeta.storageUrl === mediaRecord.storageUrl)
        )
        .map((d) => d.id)
    );

    return jobs.filter(
      (j) =>
        (j.status === 'pending' ||
          j.status === 'scheduled' ||
          j.status === 'processing') &&
        ((j.mediaStorageUrl && j.mediaStorageUrl === mediaRecord.storageUrl) ||
          (j.draftId && linkedDraftIds.has(j.draftId)))
    );
  },

  async deleteMediaStorageRecord(
    id: string,
    workspaceId: string
  ): Promise<MediaStorageRecord | null> {
    const existing = await this.getMediaStorageRecordById(id, workspaceId);
    if (!existing) return null;

    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await pool.query(
        `DELETE FROM media_storage_records WHERE id = $1 AND workspace_id = $2`,
        [id, workspaceId]
      );
      return existing;
    }

    const store = loadLocalStore();
    store.mediaStorage = store.mediaStorage.filter((m) => m.id !== id);
    saveLocalStore(store);
    return existing;
  },

  // ============================================================================
  // Draft Posts & Relational Metadata
  // ============================================================================
  async listDrafts(
    workspaceId: string,
    options?: {
      limit?: number;
      offset?: number;
      preloadedJobs?: PublishingJobRecord[];
    }
  ): Promise<DraftPostRecord[]> {
    const limit =
      options?.limit && Number.isInteger(options.limit) && options.limit > 0
        ? Math.min(options.limit, 200)
        : 200;
    const offset =
      options?.offset && Number.isInteger(options.offset) && options.offset >= 0
        ? options.offset
        : 0;

    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const [draftsRes, platRes, mediaRes, jobs] = await Promise.all([
        pool.query(
          `SELECT * FROM draft_posts WHERE workspace_id = $1 ORDER BY updated_at DESC LIMIT $2 OFFSET $3`,
          [workspaceId, limit, offset]
        ),
        pool.query(
          `SELECT pps.draft_id, pps.platform
           FROM post_platform_selections pps
           INNER JOIN draft_posts dp ON dp.id = pps.draft_id
           WHERE dp.workspace_id = $1`,
          [workspaceId]
        ),
        pool.query(
          `SELECT pmm.*
           FROM post_media_metadata pmm
           INNER JOIN draft_posts dp ON dp.id = pmm.draft_id
           WHERE dp.workspace_id = $1`,
          [workspaceId]
        ),
        options?.preloadedJobs
          ? Promise.resolve(options.preloadedJobs)
          : this.listPublishingJobs(workspaceId),
      ]);

      const platformsByDraft = new Map<string, PlatformId[]>();
      for (const r of platRes.rows) {
        const dId = String(r.draft_id);
        const arr = platformsByDraft.get(dId) || [];
        arr.push(r.platform as PlatformId);
        platformsByDraft.set(dId, arr);
      }

      const mediaByDraft = new Map<string, Record<string, unknown>>();
      for (const m of mediaRes.rows) {
        mediaByDraft.set(String(m.draft_id), m);
      }

      const jobsByDraft = new Map<string, PublishingJobRecord[]>();
      for (const job of jobs) {
        if (!job.draftId) continue;
        const arr = jobsByDraft.get(job.draftId) || [];
        arr.push(job);
        jobsByDraft.set(job.draftId, arr);
      }

      const results: DraftPostRecord[] = [];
      for (const row of draftsRes.rows) {
        const draftIdStr = String(row.id);
        const platforms = platformsByDraft.get(draftIdStr) || [];
        const m = mediaByDraft.get(draftIdStr);
        const draftJobs = jobsByDraft.get(draftIdStr) || [];
        const latestPerPlatform = new Map<PlatformId, PublishingJobRecord>();
        for (const j of draftJobs) {
          if (!latestPerPlatform.has(j.platform)) {
            latestPerPlatform.set(j.platform, j);
          }
        }
        const computedStatus =
          draftJobs.length > 0
            ? computeAggregateDraftStatus(platforms, draftJobs)
            : (row.status as UploadStatusType);

        results.push({
          id: draftIdStr,
          workspaceId: String(row.workspace_id),
          title: String(row.title || ''),
          internalNotes: String(row.internal_notes || ''),
          caption: String(row.caption || ''),
          firstComment: String(row.first_comment || ''),
          platforms,
          publishMode: row.publish_mode,
          scheduledDate: String(row.scheduled_date || ''),
          scheduledTime: String(row.scheduled_time || ''),
          status: computedStatus,
          platformJobs: Array.from(latestPerPlatform.values()),
          mediaMeta: m
            ? {
                id: String(m.id),
                draftId: String(m.draft_id),
                mediaStorageId: m.media_storage_id
                  ? String(m.media_storage_id)
                  : null,
                kind: m.media_kind as MediaKind,
                name: String(m.file_name),
                type: String(m.mime_type),
                sizeBytes: Number(m.file_size_bytes),
                storageUrl: String(m.storage_url || ''),
                publicId: String(m.public_id || ''),
                provider:
                  m.provider === 'cloudinary'
                    ? 'cloudinary'
                    : 'local_dev_fallback',
                isPermanentCloud: Boolean(m.is_permanent_cloud),
                durationSeconds: m.duration_seconds
                  ? Number(m.duration_seconds)
                  : null,
                width: m.width ? Number(m.width) : null,
                height: m.height ? Number(m.height) : null,
              }
            : null,
          createdAt: new Date(row.created_at).toISOString(),
          updatedAt: formatTimeShort(new Date(row.updated_at).toISOString()),
          updatedAtIso: new Date(row.updated_at).toISOString(),
        });
      }
      return results;
    }

    const store = loadLocalStore();
    const workspaceJobs = store.publishingJobs.filter(
      (j) => j.workspaceId === workspaceId
    );
    return store.drafts
      .filter((d) => d.workspaceId === workspaceId)
      .slice(offset, offset + limit)
      .map((d) => {
        const draftJobs = workspaceJobs.filter((j) => j.draftId === d.id);
        const latestPerPlatform = new Map<PlatformId, PublishingJobRecord>();
        for (const j of draftJobs) {
          if (!latestPerPlatform.has(j.platform)) {
            latestPerPlatform.set(j.platform, j);
          }
        }
        return {
          ...d,
          status:
            draftJobs.length > 0
              ? computeAggregateDraftStatus(d.platforms, draftJobs)
              : d.status,
          platformJobs: Array.from(latestPerPlatform.values()),
        };
      });
  },

  async getDraftById(
    draftId: string,
    workspaceId: string
  ): Promise<DraftPostRecord | null> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const [draftRes, platRes, mediaRes, draftJobs] = await Promise.all([
        pool.query(
          `SELECT * FROM draft_posts WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
          [draftId, workspaceId]
        ),
        pool.query(
          `SELECT platform FROM post_platform_selections WHERE draft_id = $1`,
          [draftId]
        ),
        pool.query(
          `SELECT * FROM post_media_metadata WHERE draft_id = $1 LIMIT 1`,
          [draftId]
        ),
        this.listPublishingJobsForDraft(draftId, workspaceId),
      ]);

      if (draftRes.rowCount === 0) return null;
      const row = draftRes.rows[0];
      const platforms = platRes.rows.map((r) => r.platform as PlatformId);
      const m = mediaRes.rows[0];
      const latestPerPlatform = new Map<PlatformId, PublishingJobRecord>();
      for (const j of draftJobs) {
        if (!latestPerPlatform.has(j.platform)) {
          latestPerPlatform.set(j.platform, j);
        }
      }
      const computedStatus =
        draftJobs.length > 0
          ? computeAggregateDraftStatus(platforms, draftJobs)
          : (row.status as UploadStatusType);

      return {
        id: String(row.id),
        workspaceId: String(row.workspace_id),
        title: String(row.title || ''),
        internalNotes: String(row.internal_notes || ''),
        caption: String(row.caption || ''),
        firstComment: String(row.first_comment || ''),
        platforms,
        publishMode: row.publish_mode,
        scheduledDate: String(row.scheduled_date || ''),
        scheduledTime: String(row.scheduled_time || ''),
        status: computedStatus,
        platformJobs: Array.from(latestPerPlatform.values()),
        mediaMeta: m
          ? {
              id: String(m.id),
              draftId: String(m.draft_id),
              mediaStorageId: m.media_storage_id
                ? String(m.media_storage_id)
                : null,
              kind: m.media_kind as MediaKind,
              name: String(m.file_name),
              type: String(m.mime_type),
              sizeBytes: Number(m.file_size_bytes),
              storageUrl: String(m.storage_url || ''),
              publicId: String(m.public_id || ''),
              provider:
                m.provider === 'cloudinary'
                  ? 'cloudinary'
                  : 'local_dev_fallback',
              isPermanentCloud: Boolean(m.is_permanent_cloud),
              durationSeconds: m.duration_seconds
                ? Number(m.duration_seconds)
                : null,
              width: m.width ? Number(m.width) : null,
              height: m.height ? Number(m.height) : null,
            }
          : null,
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: formatTimeShort(new Date(row.updated_at).toISOString()),
        updatedAtIso: new Date(row.updated_at).toISOString(),
      };
    }

    const store = loadLocalStore();
    const d = store.drafts.find(
      (item) => item.id === draftId && item.workspaceId === workspaceId
    );
    if (!d) return null;
    const draftJobs = store.publishingJobs
      .filter((j) => j.draftId === d.id && j.workspaceId === workspaceId)
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
    const latestPerPlatform = new Map<PlatformId, PublishingJobRecord>();
    for (const j of draftJobs) {
      if (!latestPerPlatform.has(j.platform)) {
        latestPerPlatform.set(j.platform, j);
      }
    }
    return {
      ...d,
      status:
        draftJobs.length > 0
          ? computeAggregateDraftStatus(d.platforms, draftJobs)
          : d.status,
      platformJobs: Array.from(latestPerPlatform.values()),
    };
  },

  async upsertDraft(
    workspaceId: string,
    payload: {
      id?: string;
      title: string;
      internalNotes: string;
      caption: string;
      firstComment: string;
      platforms: PlatformId[];
      publishMode: 'immediate' | 'scheduled';
      scheduledDate: string;
      scheduledTime: string;
      mediaMeta: Omit<PostMediaMetadataRecord, 'id' | 'draftId'> | null;
    }
  ): Promise<DraftPostRecord> {
    const nowIso = new Date().toISOString();
    const draftId =
      payload.id ||
      `draft_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        if (payload.id) {
          const ownerCheck = await client.query(
            `SELECT workspace_id FROM draft_posts WHERE id = $1 LIMIT 1`,
            [draftId]
          );
          if (
            (ownerCheck.rowCount ?? 0) > 0 &&
            String(ownerCheck.rows[0].workspace_id) !== workspaceId
          ) {
            throw new Error(
              'CROSS_WORKSPACE_ACCESS_DENIED: Draft belongs to another workspace.'
            );
          }
        }

        await client.query(
          `INSERT INTO draft_posts (
             id, workspace_id, title, internal_notes, caption, first_comment,
             publish_mode, scheduled_date, scheduled_time, status, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'draft',NOW())
           ON CONFLICT (id) DO UPDATE SET
             title = EXCLUDED.title,
             internal_notes = EXCLUDED.internal_notes,
             caption = EXCLUDED.caption,
             first_comment = EXCLUDED.first_comment,
             publish_mode = EXCLUDED.publish_mode,
             scheduled_date = EXCLUDED.scheduled_date,
             scheduled_time = EXCLUDED.scheduled_time,
             updated_at = NOW()
           WHERE draft_posts.workspace_id = EXCLUDED.workspace_id`,
          [
            draftId,
            workspaceId,
            payload.title,
            payload.internalNotes,
            payload.caption,
            payload.firstComment,
            payload.publishMode,
            payload.scheduledDate,
            payload.scheduledTime,
          ]
        );

        await client.query(
          `DELETE FROM post_platform_selections WHERE draft_id = $1`,
          [draftId]
        );
        for (const platform of payload.platforms) {
          await client.query(
            `INSERT INTO post_platform_selections (id, draft_id, platform)
             VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
            [`pps_${draftId}_${platform}`, draftId, platform]
          );
        }

        await client.query(
          `DELETE FROM post_media_metadata WHERE draft_id = $1`,
          [draftId]
        );
        if (payload.mediaMeta) {
          await client.query(
            `INSERT INTO post_media_metadata (
               id, draft_id, media_storage_id, media_kind, file_name, mime_type,
               file_size_bytes, storage_url, public_id, provider, is_permanent_cloud,
               duration_seconds, width, height
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
            [
              `pmm_${draftId}`,
              draftId,
              payload.mediaMeta.mediaStorageId,
              payload.mediaMeta.kind,
              payload.mediaMeta.name,
              payload.mediaMeta.type,
              payload.mediaMeta.sizeBytes,
              payload.mediaMeta.storageUrl,
              payload.mediaMeta.publicId,
              payload.mediaMeta.provider,
              payload.mediaMeta.isPermanentCloud,
              payload.mediaMeta.durationSeconds,
              payload.mediaMeta.width,
              payload.mediaMeta.height,
            ]
          );
        }

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      const saved = await this.getDraftById(draftId, workspaceId);
      if (!saved) throw new Error('Failed to load saved draft');
      return saved;
    }

    const store = loadLocalStore();
    if (payload.id) {
      const existingAnyOwner = store.drafts.find((d) => d.id === draftId);
      if (existingAnyOwner && existingAnyOwner.workspaceId !== workspaceId) {
        throw new Error(
          'CROSS_WORKSPACE_ACCESS_DENIED: Draft belongs to another workspace.'
        );
      }
    }

    const existingDraft = store.drafts.find(
      (d) => d.id === draftId && d.workspaceId === workspaceId
    );
    const record: DraftPostRecord = {
      id: draftId,
      workspaceId,
      title: payload.title,
      internalNotes: payload.internalNotes,
      caption: payload.caption,
      firstComment: payload.firstComment,
      platforms: payload.platforms,
      publishMode: payload.publishMode,
      scheduledDate: payload.scheduledDate,
      scheduledTime: payload.scheduledTime,
      status: existingDraft?.status || 'draft',
      mediaMeta: payload.mediaMeta
        ? {
            id: `pmm_${draftId}`,
            draftId,
            ...payload.mediaMeta,
          }
        : null,
      createdAt: existingDraft?.createdAt || nowIso,
      updatedAt: formatTimeShort(nowIso),
      updatedAtIso: nowIso,
    };

    const existingIdx = store.drafts.findIndex(
      (d) => d.id === draftId && d.workspaceId === workspaceId
    );
    if (existingIdx >= 0) {
      store.drafts[existingIdx] = record;
    } else {
      store.drafts.unshift(record);
    }
    saveLocalStore(store);
    return (await this.getDraftById(draftId, workspaceId)) || record;
  },

  async updateDraftStatus(
    draftId: string,
    workspaceId: string,
    status: UploadStatusType
  ): Promise<void> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await pool.query(
        `UPDATE draft_posts SET status = $3, updated_at = NOW() WHERE id = $1 AND workspace_id = $2`,
        [draftId, workspaceId, status]
      );
      return;
    }

    const store = loadLocalStore();
    const draft = store.drafts.find(
      (d) => d.id === draftId && d.workspaceId === workspaceId
    );
    if (draft) {
      draft.status = status;
      draft.updatedAt = formatTimeShort(new Date().toISOString());
      saveLocalStore(store);
    }
  },

  async syncDraftStatusFromJobs(
    draftId: string,
    workspaceId: string
  ): Promise<UploadStatusType> {
    const draft = await this.getDraftById(draftId, workspaceId);
    const jobs = await this.listPublishingJobsForDraft(draftId, workspaceId);
    const platforms = draft?.platforms || [];
    const aggregate = computeAggregateDraftStatus(platforms, jobs);
    await this.updateDraftStatus(draftId, workspaceId, aggregate);
    return aggregate;
  },

  async deleteDraft(draftId: string, workspaceId: string): Promise<boolean> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `DELETE FROM draft_posts WHERE id = $1 AND workspace_id = $2`,
        [draftId, workspaceId]
      );
      return (res.rowCount ?? 0) > 0;
    }

    const store = loadLocalStore();
    const before = store.drafts.length;
    store.drafts = store.drafts.filter(
      (d) => !(d.id === draftId && d.workspaceId === workspaceId)
    );
    saveLocalStore(store);
    return store.drafts.length < before;
  },

  // ============================================================================
  // Phase 5: Publishing Jobs & Scheduler Persistence
  // ============================================================================
  async listPublishingJobs(
    workspaceId: string,
    options?: { limit?: number; offset?: number }
  ): Promise<PublishingJobRecord[]> {
    const limit =
      options?.limit && Number.isInteger(options.limit) && options.limit > 0
        ? Math.min(options.limit, 200)
        : 100;
    const offset =
      options?.offset && Number.isInteger(options.offset) && options.offset >= 0
        ? options.offset
        : 0;

    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT * FROM publishing_jobs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [workspaceId, limit, offset]
      );
      return res.rows.map((r) => mapPgRowToPublishingJob(r));
    }

    const store = loadLocalStore();
    return store.publishingJobs
      .filter((j) => j.workspaceId === workspaceId)
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      )
      .slice(offset, offset + limit);
  },

  /**
   * Atomically transitions a single job from 'pending' or 'scheduled' into 'processing'
   * (or claims an already-locked job when called by claimDuePublishingJobs with allowAlreadyProcessing=true).
   * Prevents duplicate concurrent publication under simultaneous scheduler/manual requests.
   */
  async claimPublishingJobForProcessing(
    jobId: string,
    workspaceId: string,
    options?: { allowAlreadyProcessing?: boolean }
  ): Promise<PublishingJobRecord | null> {
    const nowIso = new Date().toISOString();
    const allowAlreadyProcessing = Boolean(options?.allowAlreadyProcessing);
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const statusClause = allowAlreadyProcessing
        ? `status IN ('pending', 'scheduled', 'processing')`
        : `status IN ('pending', 'scheduled')`;
      const res = await pool.query(
        `UPDATE publishing_jobs
         SET status = 'processing',
             locked_at = COALESCE(locked_at, $3::timestamptz),
             attempt_count = attempt_count + 1,
             error_code = NULL,
             error_message = NULL,
             updated_at = NOW()
         WHERE id = $1 AND workspace_id = $2 AND ${statusClause}
         RETURNING *`,
        [jobId, workspaceId, nowIso]
      );
      if (res.rowCount === 0) return null;
      return mapPgRowToPublishingJob(res.rows[0]);
    }

    const store = loadLocalStore();
    const job = store.publishingJobs.find(
      (j) => j.id === jobId && j.workspaceId === workspaceId
    );
    if (!job) return null;
    const validStatus = allowAlreadyProcessing
      ? job.status === 'pending' ||
        job.status === 'scheduled' ||
        job.status === 'processing'
      : job.status === 'pending' || job.status === 'scheduled';
    if (!validStatus) return null;

    job.status = 'processing';
    job.lockedAt = job.lockedAt || nowIso;
    job.attemptCount = (job.attemptCount || 0) + 1;
    job.errorCode = null;
    job.errorMessage = null;
    job.updatedAt = nowIso;
    saveLocalStore(store);
    return { ...job };
  },

  async listPublishingJobsForDraft(
    draftId: string,
    workspaceId: string
  ): Promise<PublishingJobRecord[]> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT * FROM publishing_jobs WHERE draft_id = $1 AND workspace_id = $2 ORDER BY created_at DESC`,
        [draftId, workspaceId]
      );
      return res.rows.map((r) => mapPgRowToPublishingJob(r));
    }

    const store = loadLocalStore();
    return store.publishingJobs
      .filter((j) => j.draftId === draftId && j.workspaceId === workspaceId)
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
  },

  async getPublishingJobById(
    jobId: string,
    workspaceId?: string
  ): Promise<PublishingJobRecord | null> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = workspaceId
        ? await pool.query(
            `SELECT * FROM publishing_jobs WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
            [jobId, workspaceId]
          )
        : await pool.query(
            `SELECT * FROM publishing_jobs WHERE id = $1 LIMIT 1`,
            [jobId]
          );
      if (res.rowCount === 0) return null;
      return mapPgRowToPublishingJob(res.rows[0]);
    }

    const store = loadLocalStore();
    return (
      store.publishingJobs.find(
        (j) => j.id === jobId && (!workspaceId || j.workspaceId === workspaceId)
      ) || null
    );
  },

  /**
   * Duplicate-job protection lookup: checks if there is already an active
   * ('pending', 'scheduled', 'processing') or completed ('published') job for this draft + platform.
   */
  async findExistingJobForDraftPlatform(
    workspaceId: string,
    draftId: string,
    platform: PlatformId
  ): Promise<{
    activeJob: PublishingJobRecord | null;
    publishedJob: PublishingJobRecord | null;
    latestJob: PublishingJobRecord | null;
  }> {
    const jobs = await this.listPublishingJobsForDraft(draftId, workspaceId);
    const platformJobs = jobs.filter((j) => j.platform === platform);
    const activeJob =
      platformJobs.find(
        (j) =>
          j.status === 'pending' ||
          j.status === 'scheduled' ||
          j.status === 'processing'
      ) || null;
    const publishedJob =
      platformJobs.find((j) => j.status === 'published') || null;
    const latestJob = platformJobs[0] || null;
    return { activeJob, publishedJob, latestJob };
  },

  async createPublishingJob(
    input: Omit<PublishingJobRecord, 'createdAt' | 'updatedAt'>
  ): Promise<PublishingJobRecord> {
    const nowIso = new Date().toISOString();
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `INSERT INTO publishing_jobs (
           id, workspace_id, draft_id, platform, status, publish_mode,
           scheduled_for, timezone, title, caption, first_comment,
           media_kind, media_name, media_mime_type, media_size_bytes,
           media_storage_url, media_provider, is_permanent_cloud,
           idempotency_key, attempt_count, max_attempts, next_retry_at,
           external_container_id, container_status_code, external_post_id,
           published_url, first_comment_id, platform_response_json,
           error_code, error_message, retry_eligible, locked_at, published_at,
           created_at, updated_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
           $19,$20,$21,$22,$23,$24,$25,$26,$27,$28::jsonb,$29,$30,$31,$32,$33,
           NOW(),NOW()
         ) RETURNING *`,
        [
          input.id,
          input.workspaceId,
          input.draftId,
          input.platform,
          input.status,
          input.publishMode,
          input.scheduledFor,
          input.timezone,
          input.title,
          input.caption,
          input.firstComment,
          input.mediaKind,
          input.mediaName,
          input.mediaMimeType,
          input.mediaSizeBytes,
          input.mediaStorageUrl,
          input.mediaProvider,
          input.isPermanentCloud,
          input.idempotencyKey,
          input.attemptCount,
          input.maxAttempts,
          input.nextRetryAt,
          input.externalContainerId,
          input.containerStatusCode,
          input.externalPostId,
          input.publishedUrl,
          input.firstCommentId,
          JSON.stringify(input.platformResponse || {}),
          input.errorCode,
          input.errorMessage,
          input.retryEligible,
          input.lockedAt,
          input.publishedAt,
        ]
      );
      return mapPgRowToPublishingJob(res.rows[0]);
    }

    const store = loadLocalStore();
    const full: PublishingJobRecord = {
      ...input,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.publishingJobs.unshift(full);
    saveLocalStore(store);
    return full;
  },

  async updatePublishingJob(
    jobId: string,
    workspaceId: string,
    updates: Partial<Omit<PublishingJobRecord, 'id' | 'workspaceId' | 'createdAt'>>
  ): Promise<PublishingJobRecord | null> {
    const existing = await this.getPublishingJobById(jobId, workspaceId);
    if (!existing) return null;

    const nowIso = new Date().toISOString();
    const merged: PublishingJobRecord = {
      ...existing,
      ...updates,
      updatedAt: nowIso,
    };

    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `UPDATE publishing_jobs
         SET status = $3,
             publish_mode = $4,
             scheduled_for = $5,
             timezone = $6,
             title = $7,
             caption = $8,
             first_comment = $9,
             media_kind = $10,
             media_name = $11,
             media_mime_type = $12,
             media_size_bytes = $13,
             media_storage_url = $14,
             media_provider = $15,
             is_permanent_cloud = $16,
             attempt_count = $17,
             max_attempts = $18,
             next_retry_at = $19,
             external_container_id = $20,
             container_status_code = $21,
             external_post_id = $22,
             published_url = $23,
             first_comment_id = $24,
             platform_response_json = $25::jsonb,
             error_code = $26,
             error_message = $27,
             retry_eligible = $28,
             locked_at = $29,
             published_at = $30,
             updated_at = NOW()
         WHERE id = $1 AND workspace_id = $2
         RETURNING *`,
        [
          jobId,
          workspaceId,
          merged.status,
          merged.publishMode,
          merged.scheduledFor,
          merged.timezone,
          merged.title,
          merged.caption,
          merged.firstComment,
          merged.mediaKind,
          merged.mediaName,
          merged.mediaMimeType,
          merged.mediaSizeBytes,
          merged.mediaStorageUrl,
          merged.mediaProvider,
          merged.isPermanentCloud,
          merged.attemptCount,
          merged.maxAttempts,
          merged.nextRetryAt,
          merged.externalContainerId,
          merged.containerStatusCode,
          merged.externalPostId,
          merged.publishedUrl,
          merged.firstCommentId,
          JSON.stringify(merged.platformResponse || {}),
          merged.errorCode,
          merged.errorMessage,
          merged.retryEligible,
          merged.lockedAt,
          merged.publishedAt,
        ]
      );
      if (res.rowCount === 0) return null;
      return mapPgRowToPublishingJob(res.rows[0]);
    }

    const store = loadLocalStore();
    const idx = store.publishingJobs.findIndex(
      (j) => j.id === jobId && j.workspaceId === workspaceId
    );
    if (idx >= 0) {
      store.publishingJobs[idx] = merged;
      saveLocalStore(store);
    }
    return merged;
  },

  /**
   * Recovers interrupted 'processing' jobs whose lock is older than `staleBeforeIso`.
   */
  async recoverInterruptedPublishingJobs(
    staleBeforeIso: string
  ): Promise<number> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `UPDATE publishing_jobs
         SET status = CASE WHEN attempt_count < max_attempts THEN 'pending' ELSE 'failed' END,
             error_code = CASE WHEN attempt_count < max_attempts THEN error_code ELSE 'JOB_INTERRUPTED' END,
             error_message = CASE WHEN attempt_count < max_attempts THEN error_message ELSE 'Publishing job was interrupted and exceeded maximum recovery attempts.' END,
             locked_at = NULL,
             updated_at = NOW()
         WHERE status = 'processing' AND locked_at IS NOT NULL AND locked_at < $1`,
        [staleBeforeIso]
      );
      return res.rowCount ?? 0;
    }

    const store = loadLocalStore();
    const staleMs = new Date(staleBeforeIso).getTime();
    let count = 0;
    for (const job of store.publishingJobs) {
      if (
        job.status === 'processing' &&
        job.lockedAt &&
        new Date(job.lockedAt).getTime() < staleMs
      ) {
        count += 1;
        job.lockedAt = null;
        if (job.attemptCount < job.maxAttempts) {
          job.status = 'pending';
        } else {
          job.status = 'failed';
          job.errorCode = 'JOB_INTERRUPTED';
          job.errorMessage =
            'Publishing job was interrupted and exceeded maximum recovery attempts.';
        }
        job.updatedAt = new Date().toISOString();
      }
    }
    if (count > 0) {
      saveLocalStore(store);
    }
    return count;
  },

  /**
   * Atomically claims due 'scheduled' or 'pending' jobs using PostgreSQL transactions & FOR UPDATE SKIP LOCKED.
   */
  async claimDuePublishingJobs(
    nowIso: string,
    limit = 10
  ): Promise<PublishingJobRecord[]> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const selectRes = await client.query(
          `SELECT id FROM publishing_jobs
           WHERE (
             (status = 'scheduled' AND scheduled_for IS NOT NULL AND scheduled_for <= $1)
             OR
             (status = 'pending' AND (next_retry_at IS NULL OR next_retry_at <= $1))
           )
           ORDER BY COALESCE(scheduled_for, next_retry_at, created_at) ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED`,
          [nowIso, limit]
        );

        if (selectRes.rowCount === 0) {
          await client.query('COMMIT');
          return [];
        }

        const ids = selectRes.rows.map((r) => String(r.id));
        const updateRes = await client.query(
          `UPDATE publishing_jobs
           SET status = 'processing',
               locked_at = $1,
               updated_at = NOW()
           WHERE id = ANY($2::text[])
           RETURNING *`,
          [nowIso, ids]
        );
        await client.query('COMMIT');
        return updateRes.rows.map((r) => mapPgRowToPublishingJob(r));
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    const store = loadLocalStore();
    const nowMs = new Date(nowIso).getTime();
    const claimed: PublishingJobRecord[] = [];
    for (const job of store.publishingJobs) {
      if (claimed.length >= limit) break;
      const isDueScheduled =
        job.status === 'scheduled' &&
        job.scheduledFor !== null &&
        new Date(job.scheduledFor).getTime() <= nowMs;
      const isDuePending =
        job.status === 'pending' &&
        (job.nextRetryAt === null ||
          new Date(job.nextRetryAt).getTime() <= nowMs);

      if (isDueScheduled || isDuePending) {
        job.status = 'processing';
        job.lockedAt = nowIso;
        job.updatedAt = nowIso;
        claimed.push({ ...job });
      }
    }
    if (claimed.length > 0) {
      saveLocalStore(store);
    }
    return claimed;
  },

  // ============================================================================
  // OAuth State Records (One-Time Use with Expiration)
  // ============================================================================
  async createOAuthState(record: OAuthStateRecord): Promise<void> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await pool.query(
        `INSERT INTO oauth_state_records (
           state_token, workspace_id, user_id, platform, redirect_uri, consumed, expires_at
         ) VALUES ($1,$2,$3,$4,$5,FALSE,$6)`,
        [
          record.stateToken,
          record.workspaceId,
          record.userId,
          record.platform,
          record.redirectUri,
          record.expiresAt,
        ]
      );
      return;
    }

    const store = loadLocalStore();
    store.oauthStates = store.oauthStates.filter(
      (s) => new Date(s.expiresAt).getTime() > Date.now() - 60000
    );
    store.oauthStates.push(record);
    saveLocalStore(store);
  },

  async validateAndConsumeOAuthState(
    stateToken: string
  ): Promise<OAuthStateRecord | null> {
    if (!stateToken || typeof stateToken !== 'string') return null;

    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `UPDATE oauth_state_records
         SET consumed = TRUE
         WHERE state_token = $1 AND consumed = FALSE AND expires_at > NOW()
         RETURNING *`,
        [stateToken]
      );
      if (res.rowCount === 0) return null;
      const r = res.rows[0];
      return {
        stateToken: r.state_token,
        workspaceId: r.workspace_id,
        userId: r.user_id,
        platform: r.platform,
        redirectUri: r.redirect_uri,
        consumed: true,
        expiresAt: new Date(r.expires_at).toISOString(),
        createdAt: new Date(r.created_at).toISOString(),
      };
    }

    const store = loadLocalStore();
    const stateObj = store.oauthStates.find(
      (s) => s.stateToken === stateToken
    );
    if (!stateObj) return null;
    if (stateObj.consumed) return null;
    if (new Date(stateObj.expiresAt).getTime() <= Date.now()) return null;

    stateObj.consumed = true;
    saveLocalStore(store);
    return { ...stateObj };
  },

  // ============================================================================
  // Connected Social Accounts (Encrypted Tokens at Rest)
  // ============================================================================
  async listSocialAccounts(
    workspaceId: string
  ): Promise<ConnectedSocialAccountRecord[]> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT * FROM connected_social_accounts WHERE workspace_id = $1`,
        [workspaceId]
      );
      return res.rows.map((r) => ({
        id: r.id,
        workspaceId: r.workspace_id,
        platform: r.platform,
        status: r.status,
        platformAccountId: r.platform_account_id,
        accountName: r.account_name,
        accountHandle: r.account_handle,
        accountType: r.account_type,
        selectedFacebookPageId: r.selected_facebook_page_id,
        selectedFacebookPageName: r.selected_facebook_page_name,
        availablePages: r.available_pages_json || [],
        grantedScopes: r.granted_scopes || [],
        encryptedUserAccessToken: r.encrypted_user_access_token,
        encryptedPageAccessToken: r.encrypted_page_access_token,
        tokenExpiresAt: r.token_expires_at
          ? new Date(r.token_expires_at).toISOString()
          : null,
        tokenType: r.token_type ?? null,
        tokenIssuedAt: r.token_issued_at
          ? new Date(r.token_issued_at).toISOString()
          : null,
        dataAccessExpiresAt: r.data_access_expires_at
          ? new Date(r.data_access_expires_at).toISOString()
          : null,
        metaAppId: r.meta_app_id ?? null,
        lastValidatedAt: r.last_validated_at
          ? new Date(r.last_validated_at).toISOString()
          : null,
        lastRefreshAttemptAt: r.last_refresh_attempt_at
          ? new Date(r.last_refresh_attempt_at).toISOString()
          : null,
        lastRefreshResult: r.last_refresh_result ?? null,
        connectedAt: r.connected_at
          ? new Date(r.connected_at).toISOString()
          : null,
        disconnectedAt: r.disconnected_at
          ? new Date(r.disconnected_at).toISOString()
          : null,
        lastErrorMessage: r.last_error_message,
        updatedAt: new Date(r.updated_at).toISOString(),
      }));
    }

    const store = loadLocalStore();
    return store.socialAccounts.filter((a) => a.workspaceId === workspaceId);
  },

  /**
   * Lists every stored social connection across all workspaces for the
   * background token-lifecycle sweep. Internal records (with encrypted
   * tokens) are returned; callers must never expose secrets.
   */
  async listAllSocialAccountsForLifecycle(): Promise<
    ConnectedSocialAccountRecord[]
  > {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT * FROM connected_social_accounts WHERE status IN ('connected', 'pending_page_selection', 'expired', 'error')`
      );
      return res.rows.map((r) => ({
        id: r.id,
        workspaceId: r.workspace_id,
        platform: r.platform,
        status: r.status,
        platformAccountId: r.platform_account_id,
        accountName: r.account_name,
        accountHandle: r.account_handle,
        accountType: r.account_type,
        selectedFacebookPageId: r.selected_facebook_page_id,
        selectedFacebookPageName: r.selected_facebook_page_name,
        availablePages: r.available_pages_json || [],
        grantedScopes: r.granted_scopes || [],
        encryptedUserAccessToken: r.encrypted_user_access_token,
        encryptedPageAccessToken: r.encrypted_page_access_token,
        tokenExpiresAt: r.token_expires_at
          ? new Date(r.token_expires_at).toISOString()
          : null,
        tokenType: r.token_type ?? null,
        tokenIssuedAt: r.token_issued_at
          ? new Date(r.token_issued_at).toISOString()
          : null,
        dataAccessExpiresAt: r.data_access_expires_at
          ? new Date(r.data_access_expires_at).toISOString()
          : null,
        metaAppId: r.meta_app_id ?? null,
        lastValidatedAt: r.last_validated_at
          ? new Date(r.last_validated_at).toISOString()
          : null,
        lastRefreshAttemptAt: r.last_refresh_attempt_at
          ? new Date(r.last_refresh_attempt_at).toISOString()
          : null,
        lastRefreshResult: r.last_refresh_result ?? null,
        connectedAt: r.connected_at
          ? new Date(r.connected_at).toISOString()
          : null,
        disconnectedAt: r.disconnected_at
          ? new Date(r.disconnected_at).toISOString()
          : null,
        lastErrorMessage: r.last_error_message,
        updatedAt: new Date(r.updated_at).toISOString(),
      }));
    }

    const store = loadLocalStore();
    return store.socialAccounts.filter((a) =>
      ['connected', 'pending_page_selection', 'expired', 'error'].includes(
        a.status
      )
    );
  },

  /**
   * Acquires the cross-instance token-lifecycle sweep lease. Returns an owner
   * token when acquired, or null when another instance holds a fresh lease.
   * Local-store mode is single-process, so it always grants the lease.
   */
  async acquireTokenLifecycleSweepLease(
    ttlSeconds: number
  ): Promise<string | null> {
    const owner = `pid-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const pool = getPgPool();
    if (!pool) return owner;
    await ensurePgSchema();
    const res = await pool.query(
      `INSERT INTO token_lifecycle_sweep_lease (id, locked_at, locked_by)
       VALUES (1, NOW(), $1)
       ON CONFLICT (id) DO UPDATE SET
         locked_at = NOW(), locked_by = EXCLUDED.locked_by
       WHERE token_lifecycle_sweep_lease.locked_at < NOW() - ($2 || ' seconds')::interval
       RETURNING locked_by`,
      [owner, String(ttlSeconds)]
    );
    if (res.rowCount === 0) return null;
    return owner;
  },

  async releaseTokenLifecycleSweepLease(owner: string): Promise<void> {
    const pool = getPgPool();
    if (!pool) return;
    try {
      await pool.query(
        `UPDATE token_lifecycle_sweep_lease SET locked_at = '1970-01-01T00:00:00Z', locked_by = '' WHERE id = 1 AND locked_by = $1`,
        [owner]
      );
    } catch {
      // Best-effort: a stale lease expires via TTL anyway
    }
  },

  async upsertSocialAccount(
    workspaceId: string,
    platform: PlatformId,
    updates: Partial<ConnectedSocialAccountRecord>
  ): Promise<ConnectedSocialAccountRecord> {
    const nowIso = new Date().toISOString();
    const existingList = await this.listSocialAccounts(workspaceId);
    const existing = existingList.find((a) => a.platform === platform);
    const id = existing?.id || `soc_${workspaceId}_${platform}`;

    const merged: ConnectedSocialAccountRecord = {
      id,
      workspaceId,
      platform,
      status: updates.status ?? existing?.status ?? 'disconnected',
      platformAccountId:
        updates.platformAccountId !== undefined
          ? updates.platformAccountId
          : existing?.platformAccountId ?? null,
      accountName:
        updates.accountName !== undefined
          ? updates.accountName
          : existing?.accountName ?? null,
      accountHandle:
        updates.accountHandle !== undefined
          ? updates.accountHandle
          : existing?.accountHandle ?? null,
      accountType:
        updates.accountType !== undefined
          ? updates.accountType
          : existing?.accountType ?? null,
      selectedFacebookPageId:
        updates.selectedFacebookPageId !== undefined
          ? updates.selectedFacebookPageId
          : existing?.selectedFacebookPageId ?? null,
      selectedFacebookPageName:
        updates.selectedFacebookPageName !== undefined
          ? updates.selectedFacebookPageName
          : existing?.selectedFacebookPageName ?? null,
      availablePages:
        updates.availablePages !== undefined
          ? updates.availablePages
          : existing?.availablePages ?? [],
      grantedScopes:
        updates.grantedScopes !== undefined
          ? updates.grantedScopes
          : existing?.grantedScopes ?? [],
      encryptedUserAccessToken:
        updates.encryptedUserAccessToken !== undefined
          ? updates.encryptedUserAccessToken
          : existing?.encryptedUserAccessToken ?? null,
      encryptedPageAccessToken:
        updates.encryptedPageAccessToken !== undefined
          ? updates.encryptedPageAccessToken
          : existing?.encryptedPageAccessToken ?? null,
      tokenType:
        updates.tokenType !== undefined
          ? updates.tokenType
          : existing?.tokenType ?? null,
      tokenIssuedAt:
        updates.tokenIssuedAt !== undefined
          ? updates.tokenIssuedAt
          : existing?.tokenIssuedAt ?? null,
      dataAccessExpiresAt:
        updates.dataAccessExpiresAt !== undefined
          ? updates.dataAccessExpiresAt
          : existing?.dataAccessExpiresAt ?? null,
      metaAppId:
        updates.metaAppId !== undefined
          ? updates.metaAppId
          : existing?.metaAppId ?? null,
      lastValidatedAt:
        updates.lastValidatedAt !== undefined
          ? updates.lastValidatedAt
          : existing?.lastValidatedAt ?? null,
      lastRefreshAttemptAt:
        updates.lastRefreshAttemptAt !== undefined
          ? updates.lastRefreshAttemptAt
          : existing?.lastRefreshAttemptAt ?? null,
      lastRefreshResult:
        updates.lastRefreshResult !== undefined
          ? updates.lastRefreshResult
          : existing?.lastRefreshResult ?? null,
      tokenExpiresAt:
        updates.tokenExpiresAt !== undefined
          ? updates.tokenExpiresAt
          : existing?.tokenExpiresAt ?? null,
      connectedAt:
        updates.connectedAt !== undefined
          ? updates.connectedAt
          : existing?.connectedAt ?? null,
      disconnectedAt:
        updates.disconnectedAt !== undefined
          ? updates.disconnectedAt
          : existing?.disconnectedAt ?? null,
      lastErrorMessage:
        updates.lastErrorMessage !== undefined
          ? updates.lastErrorMessage
          : existing?.lastErrorMessage ?? null,
      updatedAt: nowIso,
    };

    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await pool.query(
        `INSERT INTO connected_social_accounts (
           id, workspace_id, platform, status, platform_account_id, account_name,
           account_handle, account_type, selected_facebook_page_id, selected_facebook_page_name,
           available_pages_json, granted_scopes, encrypted_user_access_token,
           encrypted_page_access_token, token_expires_at, token_type, token_issued_at,
           data_access_expires_at, meta_app_id, last_validated_at, last_refresh_attempt_at,
           last_refresh_result, connected_at, disconnected_at,
           last_error_message, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,NOW())
         ON CONFLICT (workspace_id, platform) DO UPDATE SET
           status = EXCLUDED.status,
           platform_account_id = EXCLUDED.platform_account_id,
           account_name = EXCLUDED.account_name,
           account_handle = EXCLUDED.account_handle,
           account_type = EXCLUDED.account_type,
           selected_facebook_page_id = EXCLUDED.selected_facebook_page_id,
           selected_facebook_page_name = EXCLUDED.selected_facebook_page_name,
           available_pages_json = EXCLUDED.available_pages_json,
           granted_scopes = EXCLUDED.granted_scopes,
           encrypted_user_access_token = EXCLUDED.encrypted_user_access_token,
           encrypted_page_access_token = EXCLUDED.encrypted_page_access_token,
           token_expires_at = EXCLUDED.token_expires_at,
           token_type = EXCLUDED.token_type,
           token_issued_at = EXCLUDED.token_issued_at,
           data_access_expires_at = EXCLUDED.data_access_expires_at,
           meta_app_id = EXCLUDED.meta_app_id,
           last_validated_at = EXCLUDED.last_validated_at,
           last_refresh_attempt_at = EXCLUDED.last_refresh_attempt_at,
           last_refresh_result = EXCLUDED.last_refresh_result,
           connected_at = EXCLUDED.connected_at,
           disconnected_at = EXCLUDED.disconnected_at,
           last_error_message = EXCLUDED.last_error_message,
           updated_at = NOW()`,
        [
          merged.id,
          merged.workspaceId,
          merged.platform,
          merged.status,
          merged.platformAccountId,
          merged.accountName,
          merged.accountHandle,
          merged.accountType,
          merged.selectedFacebookPageId,
          merged.selectedFacebookPageName,
          JSON.stringify(merged.availablePages),
          JSON.stringify(merged.grantedScopes),
          merged.encryptedUserAccessToken,
          merged.encryptedPageAccessToken,
          merged.tokenExpiresAt,
          merged.tokenType,
          merged.tokenIssuedAt,
          merged.dataAccessExpiresAt,
          merged.metaAppId,
          merged.lastValidatedAt,
          merged.lastRefreshAttemptAt,
          merged.lastRefreshResult,
          merged.connectedAt,
          merged.disconnectedAt,
          merged.lastErrorMessage,
        ]
      );
      return merged;
    }

    const store = loadLocalStore();
    const idx = store.socialAccounts.findIndex(
      (a) => a.workspaceId === workspaceId && a.platform === platform
    );
    if (idx >= 0) {
      store.socialAccounts[idx] = merged;
    } else {
      store.socialAccounts.push(merged);
    }
    saveLocalStore(store);
    return merged;
  },

  async disconnectSocialAccount(
    workspaceId: string,
    platform: PlatformId
  ): Promise<ConnectedSocialAccountRecord> {
    const nowIso = new Date().toISOString();
    return this.upsertSocialAccount(workspaceId, platform, {
      status: 'disconnected',
      platformAccountId: null,
      accountName: null,
      accountHandle: null,
      accountType: null,
      selectedFacebookPageId: null,
      selectedFacebookPageName: null,
      availablePages: [],
      grantedScopes: [],
      encryptedUserAccessToken: null,
      encryptedPageAccessToken: null,
      tokenExpiresAt: null,
      tokenType: null,
      tokenIssuedAt: null,
      dataAccessExpiresAt: null,
      metaAppId: null,
      lastValidatedAt: null,
      lastRefreshAttemptAt: null,
      lastRefreshResult: null,
      disconnectedAt: nowIso,
      lastErrorMessage: null,
    });
  },

  // ============================================================================
  // Activity History
  // ============================================================================
  async appendActivity(
    workspaceId: string,
    title: string,
    detail: string,
    type: string
  ): Promise<ActivityRecord> {
    const nowIso = new Date().toISOString();
    const id = `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await pool.query(
        `INSERT INTO activity_history (id, workspace_id, title, detail, activity_type)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, workspaceId, title, detail, type]
      );
      return {
        id,
        workspaceId,
        title,
        detail,
        type,
        timestamp: formatTimeShort(nowIso),
        createdAt: nowIso,
      };
    }

    const store = loadLocalStore();
    const item: ActivityRecord = {
      id,
      workspaceId,
      title,
      detail,
      type,
      timestamp: formatTimeShort(nowIso),
      createdAt: nowIso,
    };
    store.activities = [item, ...store.activities.slice(0, 29)];
    saveLocalStore(store);
    return item;
  },

  async listActivities(workspaceId: string): Promise<ActivityRecord[]> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT * FROM activity_history WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 20`,
        [workspaceId]
      );
      return res.rows.map((r) => ({
        id: r.id,
        workspaceId: r.workspace_id,
        title: r.title,
        detail: r.detail,
        type: r.activity_type,
        timestamp: formatTimeShort(new Date(r.created_at).toISOString()),
        createdAt: new Date(r.created_at).toISOString(),
      }));
    }

    const store = loadLocalStore();
    return store.activities.filter((a) => a.workspaceId === workspaceId);
  },

  // ============================================================================
  // Caption Templates (Reusable Productivity Toolkit)
  // ============================================================================
  async listCaptionTemplates(
    workspaceId: string
  ): Promise<CaptionTemplateRecord[]> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT * FROM caption_templates WHERE workspace_id = $1 ORDER BY updated_at DESC`,
        [workspaceId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        workspaceId: String(r.workspace_id),
        title: String(r.title || ''),
        category: String(r.category || 'General'),
        caption: String(r.caption || ''),
        firstComment: String(r.first_comment || ''),
        platformScope:
          r.platform_scope === 'instagram' || r.platform_scope === 'facebook'
            ? r.platform_scope
            : 'both',
        instagramCaptionOverride: String(r.instagram_caption_override || ''),
        facebookCaptionOverride: String(r.facebook_caption_override || ''),
        createdAt: new Date(r.created_at).toISOString(),
        updatedAt: new Date(r.updated_at).toISOString(),
      }));
    }

    const store = loadLocalStore();
    return (store.captionTemplates || [])
      .filter((t) => t.workspaceId === workspaceId)
      .sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      );
  },

  async getCaptionTemplateById(
    id: string,
    workspaceId: string
  ): Promise<CaptionTemplateRecord | null> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT * FROM caption_templates WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
        [id, workspaceId]
      );
      if (res.rowCount === 0) return null;
      const r = res.rows[0];
      return {
        id: String(r.id),
        workspaceId: String(r.workspace_id),
        title: String(r.title || ''),
        category: String(r.category || 'General'),
        caption: String(r.caption || ''),
        firstComment: String(r.first_comment || ''),
        platformScope:
          r.platform_scope === 'instagram' || r.platform_scope === 'facebook'
            ? r.platform_scope
            : 'both',
        instagramCaptionOverride: String(r.instagram_caption_override || ''),
        facebookCaptionOverride: String(r.facebook_caption_override || ''),
        createdAt: new Date(r.created_at).toISOString(),
        updatedAt: new Date(r.updated_at).toISOString(),
      };
    }

    const store = loadLocalStore();
    return (
      (store.captionTemplates || []).find(
        (t) => t.id === id && t.workspaceId === workspaceId
      ) || null
    );
  },

  async createCaptionTemplate(
    workspaceId: string,
    payload: {
      title: string;
      category?: string;
      caption: string;
      firstComment?: string;
      platformScope?: TemplatePlatformScope;
      instagramCaptionOverride?: string;
      facebookCaptionOverride?: string;
    }
  ): Promise<CaptionTemplateRecord> {
    const nowIso = new Date().toISOString();
    const id = `tpl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const scope: TemplatePlatformScope =
      payload.platformScope === 'instagram' ||
      payload.platformScope === 'facebook'
        ? payload.platformScope
        : 'both';

    const record: CaptionTemplateRecord = {
      id,
      workspaceId,
      title: payload.title.trim(),
      category: (payload.category || 'General').trim() || 'General',
      caption: payload.caption,
      firstComment: payload.firstComment || '',
      platformScope: scope,
      instagramCaptionOverride: payload.instagramCaptionOverride || '',
      facebookCaptionOverride: payload.facebookCaptionOverride || '',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await pool.query(
        `INSERT INTO caption_templates (
           id, workspace_id, title, category, caption, first_comment,
           platform_scope, instagram_caption_override, facebook_caption_override,
           created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW(),NOW())`,
        [
          record.id,
          record.workspaceId,
          record.title,
          record.category,
          record.caption,
          record.firstComment,
          record.platformScope,
          record.instagramCaptionOverride,
          record.facebookCaptionOverride,
        ]
      );
      return record;
    }

    const store = loadLocalStore();
    store.captionTemplates = [record, ...(store.captionTemplates || [])];
    saveLocalStore(store);
    return record;
  },

  async updateCaptionTemplate(
    id: string,
    workspaceId: string,
    updates: {
      title?: string;
      category?: string;
      caption?: string;
      firstComment?: string;
      platformScope?: TemplatePlatformScope;
      instagramCaptionOverride?: string;
      facebookCaptionOverride?: string;
    }
  ): Promise<CaptionTemplateRecord | null> {
    const existing = await this.getCaptionTemplateById(id, workspaceId);
    if (!existing) return null;

    const nowIso = new Date().toISOString();
    const merged: CaptionTemplateRecord = {
      ...existing,
      title: updates.title !== undefined ? updates.title.trim() : existing.title,
      category:
        updates.category !== undefined
          ? updates.category.trim() || 'General'
          : existing.category,
      caption:
        updates.caption !== undefined ? updates.caption : existing.caption,
      firstComment:
        updates.firstComment !== undefined
          ? updates.firstComment
          : existing.firstComment,
      platformScope:
        updates.platformScope === 'instagram' ||
        updates.platformScope === 'facebook' ||
        updates.platformScope === 'both'
          ? updates.platformScope
          : existing.platformScope,
      instagramCaptionOverride:
        updates.instagramCaptionOverride !== undefined
          ? updates.instagramCaptionOverride
          : existing.instagramCaptionOverride,
      facebookCaptionOverride:
        updates.facebookCaptionOverride !== undefined
          ? updates.facebookCaptionOverride
          : existing.facebookCaptionOverride,
      updatedAt: nowIso,
    };

    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await pool.query(
        `UPDATE caption_templates
         SET title = $3,
             category = $4,
             caption = $5,
             first_comment = $6,
             platform_scope = $7,
             instagram_caption_override = $8,
             facebook_caption_override = $9,
             updated_at = NOW()
         WHERE id = $1 AND workspace_id = $2`,
        [
          id,
          workspaceId,
          merged.title,
          merged.category,
          merged.caption,
          merged.firstComment,
          merged.platformScope,
          merged.instagramCaptionOverride,
          merged.facebookCaptionOverride,
        ]
      );
      return merged;
    }

    const store = loadLocalStore();
    store.captionTemplates = (store.captionTemplates || []).map((t) =>
      t.id === id && t.workspaceId === workspaceId ? merged : t
    );
    saveLocalStore(store);
    return merged;
  },

  async deleteCaptionTemplate(
    id: string,
    workspaceId: string
  ): Promise<boolean> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `DELETE FROM caption_templates WHERE id = $1 AND workspace_id = $2`,
        [id, workspaceId]
      );
      return (res.rowCount ?? 0) > 0;
    }

    const store = loadLocalStore();
    const before = (store.captionTemplates || []).length;
    store.captionTemplates = (store.captionTemplates || []).filter(
      (t) => !(t.id === id && t.workspaceId === workspaceId)
    );
    saveLocalStore(store);
    return store.captionTemplates.length < before;
  },

  // ============================================================================
  // Persistent In-App Notifications
  // ============================================================================
  async listNotifications(
    workspaceId: string
  ): Promise<WorkspaceNotificationRecord[]> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `SELECT * FROM workspace_notifications WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 60`,
        [workspaceId]
      );
      return res.rows.map((r) => ({
        id: String(r.id),
        workspaceId: String(r.workspace_id),
        category: r.category as NotificationCategory,
        severity: (r.severity as NotificationSeverity) || 'info',
        title: String(r.title || ''),
        message: String(r.message || ''),
        relatedDraftId: r.related_draft_id ? String(r.related_draft_id) : null,
        relatedJobId: r.related_job_id ? String(r.related_job_id) : null,
        relatedMediaId: r.related_media_id ? String(r.related_media_id) : null,
        platform:
          r.platform === 'instagram' || r.platform === 'facebook'
            ? r.platform
            : null,
        isRead: Boolean(r.is_read),
        createdAt: new Date(r.created_at).toISOString(),
      }));
    }

    const store = loadLocalStore();
    return (store.notifications || [])
      .filter((n) => n.workspaceId === workspaceId)
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
  },

  async createNotification(params: {
    workspaceId: string;
    category: NotificationCategory;
    severity: NotificationSeverity;
    title: string;
    message: string;
    relatedDraftId?: string | null;
    relatedJobId?: string | null;
    relatedMediaId?: string | null;
    platform?: PlatformId | null;
  }): Promise<WorkspaceNotificationRecord> {
    const nowIso = new Date().toISOString();
    const id = `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const record: WorkspaceNotificationRecord = {
      id,
      workspaceId: params.workspaceId,
      category: params.category,
      severity: params.severity,
      title: params.title,
      message: params.message,
      relatedDraftId: params.relatedDraftId || null,
      relatedJobId: params.relatedJobId || null,
      relatedMediaId: params.relatedMediaId || null,
      platform: params.platform || null,
      isRead: false,
      createdAt: nowIso,
    };

    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await pool.query(
        `INSERT INTO workspace_notifications (
           id, workspace_id, category, severity, title, message,
           related_draft_id, related_job_id, related_media_id, platform, is_read, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,FALSE,NOW())`,
        [
          record.id,
          record.workspaceId,
          record.category,
          record.severity,
          record.title,
          record.message,
          record.relatedDraftId,
          record.relatedJobId,
          record.relatedMediaId,
          record.platform,
        ]
      );
      return record;
    }

    const store = loadLocalStore();
    store.notifications = [
      record,
      ...(store.notifications || []).slice(0, 59),
    ];
    saveLocalStore(store);
    return record;
  },

  async markNotificationRead(
    id: string,
    workspaceId: string
  ): Promise<boolean> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `UPDATE workspace_notifications SET is_read = TRUE WHERE id = $1 AND workspace_id = $2`,
        [id, workspaceId]
      );
      return (res.rowCount ?? 0) > 0;
    }

    const store = loadLocalStore();
    let found = false;
    store.notifications = (store.notifications || []).map((n) => {
      if (n.id === id && n.workspaceId === workspaceId) {
        found = true;
        return { ...n, isRead: true };
      }
      return n;
    });
    if (found) saveLocalStore(store);
    return found;
  },

  async markAllNotificationsRead(workspaceId: string): Promise<void> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      await pool.query(
        `UPDATE workspace_notifications SET is_read = TRUE WHERE workspace_id = $1`,
        [workspaceId]
      );
      return;
    }

    const store = loadLocalStore();
    store.notifications = (store.notifications || []).map((n) =>
      n.workspaceId === workspaceId ? { ...n, isRead: true } : n
    );
    saveLocalStore(store);
  },

  async deleteNotification(
    id: string,
    workspaceId: string
  ): Promise<boolean> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const res = await pool.query(
        `DELETE FROM workspace_notifications WHERE id = $1 AND workspace_id = $2`,
        [id, workspaceId]
      );
      return (res.rowCount ?? 0) > 0;
    }

    const store = loadLocalStore();
    const before = (store.notifications || []).length;
    store.notifications = (store.notifications || []).filter(
      (n) => !(n.id === id && n.workspaceId === workspaceId)
    );
    saveLocalStore(store);
    return store.notifications.length < before;
  },

  async resetWorkspaceData(workspaceId: string): Promise<void> {
    const pool = getPgPool();
    if (pool) {
      await ensurePgSchema();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `DELETE FROM publishing_jobs WHERE workspace_id = $1`,
          [workspaceId]
        );
        await client.query(`DELETE FROM draft_posts WHERE workspace_id = $1`, [
          workspaceId,
        ]);
        await client.query(
          `DELETE FROM caption_templates WHERE workspace_id = $1`,
          [workspaceId]
        );
        await client.query(
          `DELETE FROM workspace_notifications WHERE workspace_id = $1`,
          [workspaceId]
        );
        await client.query(
          `DELETE FROM activity_history WHERE workspace_id = $1`,
          [workspaceId]
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
      return;
    }

    const store = loadLocalStore();
    store.publishingJobs = store.publishingJobs.filter(
      (j) => j.workspaceId !== workspaceId
    );
    store.drafts = store.drafts.filter((d) => d.workspaceId !== workspaceId);
    store.captionTemplates = (store.captionTemplates || []).filter(
      (t) => t.workspaceId !== workspaceId
    );
    store.notifications = (store.notifications || []).filter(
      (n) => n.workspaceId !== workspaceId
    );
    store.activities = store.activities.filter(
      (a) => a.workspaceId !== workspaceId
    );
    saveLocalStore(store);
  },
};
