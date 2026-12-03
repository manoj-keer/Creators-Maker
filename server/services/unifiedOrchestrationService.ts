/**
 * Unified Publisher orchestration — the single coordination point for
 * unified groups and their independent platform legs.
 *
 * Flow: validate-first (in memory, zero records on failure) -> persist
 * group + content + legs in ONE transaction -> execute legs sequentially
 * (never inside the transaction) -> persist each outcome independently ->
 * roll up the group status.
 *
 * IDEMPOTENCY MODEL (documented behavior):
 * - Client idempotency keys are namespaced per workspace:
 *   `ws:{workspaceId}:up:{clientKey}` (the DB unique index is global, same
 *   as publishing_jobs). Absent keys get a server UUID (single execution,
 *   no cross-request dedup).
 * - Duplicate key + equivalent payload (same media, master, platform set)
 *   returns the existing group WITHOUT re-executing. A duplicate key with
 *   a different payload is rejected (409).
 * - Legs are unique per (group, platform): ON CONFLICT DO NOTHING makes
 *   concurrent creation safe; the returned leg set is always re-read.
 * - Meta retries resubmit the SAME draft: the existing pipeline skips
 *   already-published platforms and refuses active ones, so uncertain
 *   outcomes never double-publish.
 * - YouTube retries resume the SAME youtube_uploads row from the server
 *   offset; rows with a video id never pump bytes again.
 *
 * No transaction spans external API calls. No secrets enter unified
 * tables: adapter errors are pre-redacted upstream, and every persisted
 * error string passes redactSensitiveText again as defense in depth.
 */
import { redactSensitiveText } from '../config/env.ts';
import type { MediaStorageRecord } from '../db/repository.ts';
import { dbRepository } from '../db/repository.ts';
import {
  claimFailedLegForRetry,
  claimStaleProcessingLeg,
  createUnifiedGroup,
  createUnifiedLegs,
  findGroupByIdempotencyKey,
  getLegsByGroupIds,
  getUnifiedGroupFull,
  listUnifiedGroups,
  runUnifiedTransaction,
  updateLegStatus,
  updateMasterContent,
  updatePlatformContent,
  type UnifiedContentRecord,
  type UnifiedDbClient,
  type UnifiedGroupRecord,
  type UnifiedGroupStatus,
  type UnifiedLegRecord,
  type UnifiedLegStatus,
} from '../db/unifiedRepository.ts';
import {
  getYoutubeAccountById,
  type YoutubeDbClient,
} from '../db/youtubeRepository.ts';
import {
  createUnifiedContent,
  editPlatformField,
  type MetaContentField,
  type UnifiedGroupContent,
  type UnifiedPlatform,
  type YoutubeContentField,
} from '../../shared/unifiedContentModel.ts';
import {
  createMediaRangeReader,
  publishMetaLeg,
  publishYoutubeLeg,
  retryMetaCommentOnly,
  retryYoutubeSidecars,
  type MetaCommentRetryDeps,
  type PublishMetaLegInput,
  type PublishYoutubeLegInput,
  type UnifiedLegOutcome,
  type UnifiedVideoResult,
} from './unifiedAdapters.ts';
import {
  blockingIssues,
  validateMetaAccountReady,
  validateUnifiedContent,
  validateUnifiedMedia,
  validateUnifiedSchedule,
  validateUnifiedThumbnail,
  validateYoutubeAccountReady,
  type UnifiedMetaAccountFacts,
  type UnifiedValidationIssue,
  type UnifiedYoutubeAccountFacts,
} from './unifiedValidation.ts';
import { publishingService } from './publishingService.ts';
import { getYoutubeEnv } from '../config/youtubeEnv.ts';
import { getConfig } from '../config/env.ts';
import type { YoutubeFetchImpl } from './youtubeOAuthService.ts';

/** Stale in-flight legs become retry-claimable after this (mirrors Meta 5 min). */
export const UNIFIED_STALE_PROCESSING_MS = 5 * 60 * 1000;

export type UnifiedOrchestrationErrorCode =
  | 'UNIFIED_INVALID_REQUEST'
  | 'UNIFIED_VALIDATION_FAILED'
  | 'UNIFIED_NOT_FOUND'
  | 'UNIFIED_CONFLICTING_KEY'
  | 'UNIFIED_MEDIA_UNAVAILABLE'
  | 'UNIFIED_NOTHING_RETRYABLE'
  | 'UNIFIED_NOTHING_CANCELLABLE';

export class UnifiedOrchestrationError extends Error {
  readonly code: UnifiedOrchestrationErrorCode;
  readonly status: number;
  readonly issues?: UnifiedValidationIssue[];
  readonly detail?: unknown;
  constructor(
    code: UnifiedOrchestrationErrorCode,
    message: string,
    status = 400,
    issues?: UnifiedValidationIssue[],
    detail?: unknown
  ) {
    super(message);
    this.name = 'UnifiedOrchestrationError';
    this.code = code;
    this.status = status;
    this.issues = issues;
    this.detail = detail;
  }
}

// ---------------------------------------------------------------------------
// Request types (router validates shape, then calls the service)
// ---------------------------------------------------------------------------

export interface UnifiedMasterInput {
  title: string;
  description: string;
  hashtags: string;
  firstComment: string;
}

export interface UnifiedOverridesInput {
  instagram?: { caption?: string; firstComment?: string };
  facebook?: { caption?: string; firstComment?: string };
  youtube?: {
    title?: string;
    description?: string;
    tags?: string[];
    categoryId?: string;
    privacyStatus?: 'public' | 'unlisted' | 'private';
    firstComment?: string;
  };
}

export interface UnifiedCreateInput {
  mediaStorageId: string;
  master: UnifiedMasterInput;
  platforms: UnifiedPlatform[];
  overrides?: UnifiedOverridesInput;
  youtubeAccountId?: string;
  thumbnailStorageId?: string | null;
  publishMode: 'immediate' | 'scheduled';
  scheduledForIso?: string | null;
  timezone?: string;
  idempotencyKey?: string;
}

export interface UnifiedCreateResult {
  group: UnifiedGroupRecord;
  legs: UnifiedLegRecord[];
  content: UnifiedGroupContent;
  warnings: UnifiedValidationIssue[];
  deduped: boolean;
}

export interface UnifiedRetryResult {
  group: UnifiedGroupRecord;
  legs: UnifiedLegRecord[];
  attempted: Array<{ platform: UnifiedPlatform; claimed: boolean; reason?: string }>;
}

export interface UnifiedCancelResult {
  group: UnifiedGroupRecord;
  legs: UnifiedLegRecord[];
  cancelled: UnifiedPlatform[];
  refused: Array<{ platform: UnifiedPlatform; reason: string }>;
}

// ---------------------------------------------------------------------------
// Injectable dependencies (fakes in tests, real implementations in prod)
// ---------------------------------------------------------------------------

export interface UnifiedOrchestrationDeps {
  udb?: UnifiedDbClient;
  ydb?: YoutubeDbClient;
  fetchImpl?: YoutubeFetchImpl;
  publishMeta?: typeof publishMetaLeg;
  publishYoutube?: typeof publishYoutubeLeg;
  retryMetaComment?: typeof retryMetaCommentOnly;
  metaCommentDeps?: MetaCommentRetryDeps;
  retryYoutubeSidecars?: typeof retryYoutubeSidecars;
  cancelMetaScheduled?: typeof publishingService.cancelScheduledForDraft;
  mediaReader?: (workspaceId: string, mediaStorageId: string) => Promise<MediaStorageRecord | null>;
  metaAccountReader?: (workspaceId: string, platform: 'instagram' | 'facebook') => Promise<UnifiedMetaAccountFacts | null>;
  ytAccountReader?: (workspaceId: string, accountId: string) => Promise<UnifiedYoutubeAccountFacts | null>;
  metaConfigured?: () => boolean;
  youtubeConfigured?: () => boolean;
  readMediaRangeFactory?: (
    media: { storageUrl: string; publicId: string; provider: 'cloudinary' | 'local_dev_fallback' }
  ) => (start: number, endExclusive: number) => Promise<Buffer>;
  nowMs?: () => number;
  newIdempotencyKey?: () => string;
}

async function defaultMediaReader(workspaceId: string, mediaStorageId: string) {
  return dbRepository.getMediaStorageRecordById(mediaStorageId, workspaceId);
}

async function defaultMetaAccountReader(
  workspaceId: string,
  platform: 'instagram' | 'facebook'
): Promise<UnifiedMetaAccountFacts | null> {
  const accounts = await dbRepository.listSocialAccounts(workspaceId);
  const account = accounts.find((a) => a.platform === platform);
  if (!account) return null;
  // Presence flags only — token VALUES never leave this function.
  return {
    status: account.status,
    tokenExpiresAt: account.tokenExpiresAt,
    hasEncryptedToken: Boolean(account.encryptedPageAccessToken || account.encryptedUserAccessToken),
    hasTargetId: Boolean(
      platform === 'facebook'
        ? account.selectedFacebookPageId || account.platformAccountId
        : account.platformAccountId
    ),
    lastErrorMessage: account.lastErrorMessage,
    grantedScopes: [...account.grantedScopes],
  };
}

function depsWithDefaults(deps: UnifiedOrchestrationDeps, ydb?: YoutubeDbClient): Required<Pick<UnifiedOrchestrationDeps, 'publishMeta' | 'publishYoutube' | 'retryMetaComment' | 'retryYoutubeSidecars' | 'cancelMetaScheduled' | 'mediaReader' | 'metaAccountReader' | 'metaConfigured' | 'youtubeConfigured' | 'nowMs' | 'newIdempotencyKey'>> & UnifiedOrchestrationDeps {
  return {
    publishMeta: deps.publishMeta || publishMetaLeg,
    publishYoutube: deps.publishYoutube || publishYoutubeLeg,
    retryMetaComment: deps.retryMetaComment || retryMetaCommentOnly,
    retryYoutubeSidecars: deps.retryYoutubeSidecars || retryYoutubeSidecars,
    cancelMetaScheduled:
      deps.cancelMetaScheduled || ((...args) => publishingService.cancelScheduledForDraft(...args)),
    mediaReader: deps.mediaReader || defaultMediaReader,
    metaAccountReader: deps.metaAccountReader || defaultMetaAccountReader,
    ytAccountReader:
      deps.ytAccountReader ||
      (async (workspaceId: string, accountId: string) => {
        const row = await getYoutubeAccountById(workspaceId, accountId, ydb || deps.ydb);
        if (!row) return null;
        return { connectionStatus: row.connection_status, hasRefreshToken: Boolean(row.encrypted_refresh_token) };
      }),
    metaConfigured: deps.metaConfigured || (() => getConfig().meta.isConfigured),
    youtubeConfigured: deps.youtubeConfigured || (() => getYoutubeEnv().configured),
    nowMs: deps.nowMs || Date.now,
    newIdempotencyKey:
      deps.newIdempotencyKey ||
      (() => `srv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`),
    ...deps,
  };
}

// ---------------------------------------------------------------------------
// Pure helpers (rollup, schedule conversion, sanitization)
// ---------------------------------------------------------------------------

export function rollupGroupStatus(legs: UnifiedLegRecord[]): UnifiedGroupStatus {
  if (legs.length === 0) return 'draft';
  const set = new Set(legs.map((l) => l.status));
  if (set.size === 1 && set.has('cancelled')) return 'cancelled';
  if (set.has('pending') || set.has('processing')) return 'publishing';
  if (set.size === 1 && set.has('published')) return 'published';
  if (set.size === 1 && set.has('scheduled')) return 'scheduled';
  if (set.has('failed')) {
    return set.has('published') || set.has('scheduled') ? 'partially_published' : 'failed';
  }
  return 'partially_published';
}

/** ISO instant -> Meta draft {date, time} in the workspace timezone. */
export function toMetaScheduledDateTime(
  scheduledForIso: string,
  timezone: string
): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(scheduledForIso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

function safeLegMessage(message: string | null): string | null {
  if (!message) return null;
  return redactSensitiveText(message).slice(0, 500);
}

function outcomeToLegPatch(
  outcome: UnifiedLegOutcome
): {
  status: UnifiedLegStatus;
  patch: Parameters<typeof updateLegStatus>[2];
} {
  const video = outcome.video;
  const status: UnifiedLegStatus =
    video.status === 'published' ? 'published' : video.status === 'scheduled' ? 'scheduled' : 'failed';
  return {
    status,
    patch: {
      status,
      metaDraftId: outcome.metaDraftId,
      metaJobId: outcome.metaJobId,
      youtubeUploadId: outcome.youtubeUploadId,
      externalPostId: video.externalId,
      publishedUrl: video.publishedUrl,
      thumbnailStatus: outcome.thumbnail.status,
      thumbnailExternalId: outcome.thumbnail.externalId,
      commentStatus: outcome.comment.status,
      commentExternalId: outcome.comment.externalId,
      errorCode: video.errorCode,
      errorMessage: safeLegMessage(video.errorMessage),
      retryEligible: status === 'failed' ? video.retryEligible : false,
      publishedAt: status === 'published' ? new Date().toISOString() : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Validation-first (in memory — zero records on failure)
// ---------------------------------------------------------------------------

interface ValidatedCreate {
  media: MediaStorageRecord;
  thumbnail: MediaStorageRecord | null;
  content: UnifiedGroupContent;
  issues: UnifiedValidationIssue[];
}

function normalizePlatforms(raw: unknown): UnifiedPlatform[] {
  if (!Array.isArray(raw)) {
    throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'platforms must be a non-empty array.', 400);
  }
  const allowed: UnifiedPlatform[] = ['instagram', 'facebook', 'youtube'];
  const deduped: UnifiedPlatform[] = [];
  for (const p of raw) {
    if (!allowed.includes(p as UnifiedPlatform)) {
      throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', `Unsupported platform: ${String(p)}.`, 400);
    }
    if (!deduped.includes(p as UnifiedPlatform)) deduped.push(p as UnifiedPlatform);
  }
  if (deduped.length === 0 || deduped.length > 3) {
    throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'Select between 1 and 3 platforms.', 400);
  }
  return deduped;
}

function applyOverridesInMemory(
  master: UnifiedMasterInput,
  overrides: UnifiedOverridesInput | undefined
): UnifiedGroupContent {
  let content = createUnifiedContent({
    title: master.title || '',
    description: master.description || '',
    hashtags: master.hashtags || '',
    firstComment: master.firstComment || '',
  });
  const applyMeta = (platform: 'instagram' | 'facebook', patch: { caption?: unknown; firstComment?: unknown } | undefined) => {
    if (!patch || typeof patch !== 'object') return;
    for (const [field, value] of Object.entries(patch)) {
      if (field !== 'caption' && field !== 'firstComment') {
        throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', `Unknown ${platform} field: ${field}.`, 400);
      }
      if (typeof value !== 'string') {
        throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', `${platform}.${field} must be a string.`, 400);
      }
      content = editPlatformField(content, platform, field as MetaContentField, value);
    }
  };
  applyMeta('instagram', overrides?.instagram);
  applyMeta('facebook', overrides?.facebook);
  const yt = overrides?.youtube;
  if (yt && typeof yt === 'object') {
    for (const [field, value] of Object.entries(yt)) {
      if (!['title', 'description', 'tags', 'categoryId', 'privacyStatus', 'firstComment'].includes(field)) {
        throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', `Unknown youtube field: ${field}.`, 400);
      }
      if (field === 'tags') {
        if (!Array.isArray(value) || value.some((t) => typeof t !== 'string')) {
          throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'youtube.tags must be an array of strings.', 400);
        }
        content = editPlatformField(content, 'youtube', 'tags', value as string[]);
      } else {
        if (typeof value !== 'string') {
          throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', `youtube.${field} must be a string.`, 400);
        }
        content = editPlatformField(content, 'youtube', field as Exclude<YoutubeContentField, 'tags'>, value);
      }
    }
  }
  return content;
}

async function validateCreateRequest(
  workspaceId: string,
  input: UnifiedCreateInput,
  platforms: UnifiedPlatform[],
  d: ReturnType<typeof depsWithDefaults>
): Promise<ValidatedCreate> {
  if (!input.mediaStorageId || typeof input.mediaStorageId !== 'string') {
    throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'mediaStorageId is required.', 400);
  }
  if (!input.master || typeof input.master !== 'object') {
    throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'master content is required.', 400);
  }
  if (input.publishMode !== 'immediate' && input.publishMode !== 'scheduled') {
    throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'publishMode must be immediate or scheduled.', 400);
  }
  const media = await d.mediaReader(workspaceId, input.mediaStorageId);
  if (!media) {
    throw new UnifiedOrchestrationError(
      'UNIFIED_MEDIA_UNAVAILABLE',
      'Selected video was not found in your workspace media library.',
      404
    );
  }
  if (media.mediaKind !== 'video') {
    throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'Selected media must be a video.', 400);
  }
  let thumbnail: MediaStorageRecord | null = null;
  if (input.thumbnailStorageId) {
    thumbnail = await d.mediaReader(workspaceId, input.thumbnailStorageId);
    if (!thumbnail) {
      throw new UnifiedOrchestrationError('UNIFIED_MEDIA_UNAVAILABLE', 'Thumbnail was not found in your workspace.', 404);
    }
    if (thumbnail.mediaKind !== 'image') {
      throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'Thumbnail media must be an image.', 400);
    }
  }
  if (platforms.includes('youtube') && !input.youtubeAccountId) {
    throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'youtubeAccountId is required for YouTube.', 400);
  }

  const content = applyOverridesInMemory(input.master, input.overrides);
  const issues: UnifiedValidationIssue[] = [];
  const facts = {
    fileName: media.originalFilename,
    mimeType: media.mimeType,
    fileSizeBytes: media.fileSizeBytes,
    durationSeconds: media.durationSeconds,
    width: media.width,
    height: media.height,
  };
  const timezone = input.timezone || 'UTC';
  for (const platform of platforms) {
    issues.push(...validateUnifiedMedia(platform, facts));
    if (platform === 'youtube') {
      issues.push(
        ...validateUnifiedContent('youtube', {
          title: content.youtube.title,
          description: content.youtube.description,
          tags: content.youtube.tags,
          categoryId: content.youtube.categoryId,
          privacyStatus: content.youtube.privacyStatus,
        })
      );
    } else {
      issues.push(
        ...validateUnifiedContent(platform, {
          caption: content[platform].caption,
          firstComment: content[platform].firstComment,
        })
      );
    }
    issues.push(
      ...validateUnifiedSchedule(
        platform,
        {
          publishMode: input.publishMode,
          scheduledForIso: input.scheduledForIso || null,
          timezone,
          youtubePrivacyStatus: content.youtube.privacyStatus,
        },
        d.nowMs()
      )
    );
    issues.push(
      ...validateUnifiedThumbnail(
        platform,
        thumbnail
          ? {
              fileName: thumbnail.originalFilename,
              mimeType: thumbnail.mimeType,
              fileSizeBytes: thumbnail.fileSizeBytes,
              width: thumbnail.width,
              height: thumbnail.height,
            }
          : null
      )
    );
    if (platform === 'youtube') {
      if (!d.youtubeConfigured()) {
        issues.push({
          platform,
          field: 'account',
          code: 'UNIFIED_YOUTUBE_NOT_CONFIGURED',
          message: 'YouTube integration is not configured on this server.',
          severity: 'blocking',
        });
      } else {
        const ytAccount = await d.ytAccountReader!(workspaceId, input.youtubeAccountId!);
        issues.push(...validateYoutubeAccountReady(ytAccount));
      }
    } else {
      const metaAccount = await d.metaAccountReader(workspaceId, platform);
      issues.push(...validateMetaAccountReady(platform, metaAccount, d.metaConfigured(), d.nowMs()));
    }
  }
  return { media, thumbnail, content, issues };
}

// ---------------------------------------------------------------------------
// Create + dispatch
// ---------------------------------------------------------------------------

function namespacedKey(workspaceId: string, clientKey: string): string {
  return `ws:${workspaceId}:up:${clientKey}`;
}

function payloadsEquivalent(
  existing: { group: UnifiedGroupRecord; legs: UnifiedLegRecord[] },
  input: UnifiedCreateInput,
  platforms: UnifiedPlatform[]
): boolean {
  if ((existing.group.mediaStorageId || null) !== (input.mediaStorageId || null)) return false;
  if (existing.group.masterTitle !== (input.master.title || '')) return false;
  if (existing.group.masterDescription !== (input.master.description || '')) return false;
  if (existing.group.masterHashtags !== (input.master.hashtags || '')) return false;
  if (existing.group.masterFirstComment !== (input.master.firstComment || '')) return false;
  const existingPlatforms = existing.legs.map((l) => l.platform).sort();
  if (existingPlatforms.join(',') !== [...platforms].sort().join(',')) return false;
  return true;
}

export async function createAndDispatch(
  workspaceId: string,
  input: UnifiedCreateInput,
  deps: UnifiedOrchestrationDeps = {}
): Promise<UnifiedCreateResult> {
  if (!workspaceId || typeof workspaceId !== 'string') {
    throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'Workspace context is required.', 400);
  }
  const d = depsWithDefaults(deps, deps.ydb);
  const udb = d.udb;
  const platforms = normalizePlatforms(input.platforms);
  const timezone = input.timezone || 'UTC';
  const clientKey = (input.idempotencyKey || '').trim();

  // Duplicate-key fast path: return the existing group, never re-execute.
  if (clientKey) {
    if (clientKey.length > 128) {
      throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'idempotencyKey is too long.', 400);
    }
    const dupe = await findGroupByIdempotencyKey(workspaceId, namespacedKey(workspaceId, clientKey), udb);
    if (dupe) {
      const full = await getUnifiedGroupFull(workspaceId, dupe.id, udb);
      if (full && payloadsEquivalent(full, input, platforms)) {
        const { content } = await rebuildModel(full.group, full.content);
        return { group: full.group, legs: full.legs, content, warnings: [], deduped: true };
      }
      throw new UnifiedOrchestrationError(
        'UNIFIED_CONFLICTING_KEY',
        'This idempotency key was already used with a different payload.',
        409
      );
    }
  }

  // Validation-first: blocking issues throw before ANY record is created.
  const { media, thumbnail, content, issues } = await validateCreateRequest(workspaceId, input, platforms, d);
  const blocking = blockingIssues(issues);
  if (blocking.length > 0) {
    throw new UnifiedOrchestrationError('UNIFIED_VALIDATION_FAILED', 'Publishing request failed validation.', 422, issues);
  }
  const warnings = issues.filter((i) => i.severity === 'warning');

  const key = namespacedKey(workspaceId, clientKey || d.newIdempotencyKey());
  const scheduledFor = input.publishMode === 'scheduled' ? input.scheduledForIso || null : null;

  // Single transaction: group + content overrides + legs. No API calls inside.
  const created = await runUnifiedTransaction(async (c) => {
    const { record: group, created: groupCreated } = await createUnifiedGroup(
      {
        workspaceId,
        master: {
          title: input.master.title || '',
          description: input.master.description || '',
          hashtags: input.master.hashtags || '',
          firstComment: input.master.firstComment || '',
        },
        mediaStorageId: media.id,
        masterThumbnailStorageId: thumbnail ? thumbnail.id : null,
        timezone,
        idempotencyKey: key,
      },
      c
    );
    if (!groupCreated) {
      // Lost a concurrent insert race: fall through to the duplicate path.
      return { group, groupCreated: false as const, legs: [] as UnifiedLegRecord[] };
    }
    // Persist in-memory overrides (content rows were seeded from master).
    for (const platform of platforms) {
      if (platform === 'youtube') {
        await updatePlatformContent(
          workspaceId,
          group.id,
          platform,
          {
            firstComment: content.youtube.firstComment,
            ytTitle: content.youtube.title,
            ytDescription: content.youtube.description,
            ytTags: [...content.youtube.tags],
            ytCategoryId: content.youtube.categoryId,
            ytPrivacyStatus: content.youtube.privacyStatus,
            thumbnailStorageId: thumbnail ? thumbnail.id : null,
            overriddenFields: [...content.youtube.overriddenFields],
          },
          c
        );
      } else {
        await updatePlatformContent(
          workspaceId,
          group.id,
          platform,
          {
            caption: content[platform].caption,
            firstComment: content[platform].firstComment,
            thumbnailStorageId: thumbnail ? thumbnail.id : null,
            overriddenFields: [...content[platform].overriddenFields],
          },
          c
        );
      }
    }
    const { legs } = await createUnifiedLegs(
      workspaceId,
      group.id,
      platforms.map((platform, index) => ({
        platform,
        publishMode: input.publishMode,
        scheduledFor,
        idempotencyKey: `${key}:leg:${platform}:${index}`,
      })),
      c
    );
    await updateMasterContent(
      workspaceId,
      group.id,
      { status: input.publishMode === 'scheduled' ? 'scheduled' : 'publishing', scheduledFor: scheduledFor },
      c
    );
    return { group, groupCreated: true as const, legs };
  }, udb);

  if (!created.groupCreated) {
    const full = await getUnifiedGroupFull(workspaceId, created.group.id, udb);
    if (full && payloadsEquivalent(full, input, platforms)) {
      const { content: model } = await rebuildModel(full.group, full.content);
      return { group: full.group, legs: full.legs, content: model, warnings: [], deduped: true };
    }
    throw new UnifiedOrchestrationError(
      'UNIFIED_CONFLICTING_KEY',
      'This idempotency key was already used with a different payload.',
      409
    );
  }

  // Execution (outside the transaction): sequential, independent, resumable.
  const executedLegs: UnifiedLegRecord[] = [];
  for (const leg of created.legs) {
    if (input.publishMode === 'scheduled' && leg.platform === 'youtube') {
      // Native publishAt executes at air time (Phase 4 worker). Persist as
      // scheduled; nothing is uploaded now.
      executedLegs.push(leg);
      continue;
    }
    executedLegs.push(await executeLeg(workspaceId, created.group, leg, content, media, thumbnail, d, timezone, scheduledFor));
  }

  const finalLegs = await getLegsByGroupIds(workspaceId, [created.group.id], udb);
  const group = await updateMasterContent(workspaceId, created.group.id, { status: rollupGroupStatus(finalLegs) }, udb);
  return { group, legs: finalLegs, content, warnings, deduped: false };
}

async function rebuildModel(
  group: UnifiedGroupRecord,
  rows: UnifiedContentRecord[]
): Promise<{ content: UnifiedGroupContent }> {
  const byPlatform = new Map(rows.map((r) => [r.platform, r]));
  const ig = byPlatform.get('instagram')!;
  const fb = byPlatform.get('facebook')!;
  const yt = byPlatform.get('youtube')!;
  return {
    content: {
      master: {
        title: group.masterTitle,
        description: group.masterDescription,
        hashtags: group.masterHashtags,
        firstComment: group.masterFirstComment,
      },
      instagram: { caption: ig.caption, firstComment: ig.firstComment, overriddenFields: ig.overriddenFields as never },
      facebook: { caption: fb.caption, firstComment: fb.firstComment, overriddenFields: fb.overriddenFields as never },
      youtube: {
        title: yt.ytTitle,
        description: yt.ytDescription,
        tags: [...yt.ytTags],
        categoryId: yt.ytCategoryId,
        privacyStatus: yt.ytPrivacyStatus,
        firstComment: yt.firstComment,
        overriddenFields: yt.overriddenFields as never,
      },
    },
  };
}

function toMetaLegInput(
  workspaceId: string,
  platform: 'instagram' | 'facebook',
  content: UnifiedGroupContent,
  media: MediaStorageRecord,
  publishMode: 'immediate' | 'scheduled',
  timezone: string,
  scheduledFor: string | null,
  title: string,
  reuseDraftId?: string
): PublishMetaLegInput {
  const { date, time } =
    publishMode === 'scheduled' && scheduledFor
      ? toMetaScheduledDateTime(scheduledFor, timezone)
      : { date: '', time: '' };
  return {
    workspaceId,
    platform,
    title,
    caption: content[platform].caption,
    firstComment: content[platform].firstComment,
    media: {
      mediaStorageId: media.id,
      kind: 'video',
      name: media.originalFilename,
      type: media.mimeType,
      sizeBytes: media.fileSizeBytes,
      storageUrl: media.storageUrl,
      publicId: media.publicId,
      provider: media.provider,
      isPermanentCloud: media.isPermanentCloud,
      durationSeconds: media.durationSeconds,
      width: media.width,
      height: media.height,
    },
    publishMode,
    scheduledDate: date,
    scheduledTime: time,
    reuseDraftId,
  };
}

async function executeLeg(
  workspaceId: string,
  group: UnifiedGroupRecord,
  leg: UnifiedLegRecord,
  content: UnifiedGroupContent,
  media: MediaStorageRecord,
  thumbnail: MediaStorageRecord | null,
  d: ReturnType<typeof depsWithDefaults>,
  timezone: string,
  scheduledFor: string | null,
  youtubeAccountId?: string
): Promise<UnifiedLegRecord> {
  const udb = d.udb;
  const current = await getUnifiedGroupFull(workspaceId, group.id, udb);
  const fresh = current?.legs.find((l) => l.id === leg.id) || leg;
  await updateLegStatus(workspaceId, leg.id, { status: 'processing', attemptCount: fresh.attemptCount + 1 }, udb);

  let outcome: UnifiedLegOutcome;
  if (leg.platform === 'youtube') {
    const readMediaRange = d.readMediaRangeFactory
      ? d.readMediaRangeFactory({ storageUrl: media.storageUrl, publicId: media.publicId, provider: media.provider })
      : createMediaRangeReader(
          {
            storageUrl: media.storageUrl,
            publicId: media.publicId,
            provider: media.provider,
            fileSizeBytes: media.fileSizeBytes,
            mimeType: media.mimeType,
            fileName: media.originalFilename,
          },
          d.fetchImpl
        );
    const ytInput: PublishYoutubeLegInput = {
      workspaceId,
      accountId: youtubeAccountId || '',
      uploadId: fresh.youtubeUploadId || undefined,
      title: content.youtube.title,
      description: content.youtube.description,
      tags: [...content.youtube.tags],
      categoryId: content.youtube.categoryId,
      privacyStatus: content.youtube.privacyStatus,
      publishAtIso: scheduledFor,
      media: {
        storageUrl: media.storageUrl,
        publicId: media.publicId,
        provider: media.provider,
        fileSizeBytes: media.fileSizeBytes,
        mimeType: media.mimeType,
        fileName: media.originalFilename,
      },
      durationSeconds: media.durationSeconds,
      width: media.width,
      height: media.height,
      thumbnailMimeType: thumbnail ? thumbnail.mimeType : undefined,
      firstComment: content.youtube.firstComment,
    };
    outcome = await d.publishYoutube({
      workspaceId: ytInput.workspaceId,
      accountId: ytInput.accountId,
      uploadId: ytInput.uploadId,
      title: ytInput.title,
      description: ytInput.description,
      tags: ytInput.tags,
      categoryId: ytInput.categoryId,
      privacyStatus: ytInput.privacyStatus,
      publishAtIso: ytInput.publishAtIso,
      media: ytInput.media,
      durationSeconds: ytInput.durationSeconds,
      width: ytInput.width,
      height: ytInput.height,
      thumbnailMimeType: ytInput.thumbnailMimeType,
      firstComment: ytInput.firstComment,
    }, {
      db: d.ydb,
      fetchImpl: d.fetchImpl,
      readMediaRange,
      readThumbnailBytes: thumbnail
        ? async () => {
            const reader = d.readMediaRangeFactory
              ? d.readMediaRangeFactory({ storageUrl: thumbnail.storageUrl, publicId: thumbnail.publicId, provider: thumbnail.provider })
              : createMediaRangeReader(
                  {
                    storageUrl: thumbnail.storageUrl,
                    publicId: thumbnail.publicId,
                    provider: thumbnail.provider,
                    fileSizeBytes: thumbnail.fileSizeBytes,
                    mimeType: thumbnail.mimeType,
                    fileName: thumbnail.originalFilename,
                  },
                  d.fetchImpl
                );
            return { bytes: await reader(0, thumbnail.fileSizeBytes), mimeType: thumbnail.mimeType };
          }
        : undefined,
    });
  } else {
    outcome = await d.publishMeta(
      toMetaLegInput(workspaceId, leg.platform, content, media, leg.publishMode, timezone, scheduledFor, group.masterTitle, fresh.metaDraftId || undefined)
    );
  }

  const { patch } = outcomeToLegPatch(outcome);
  return updateLegStatus(workspaceId, leg.id, patch, udb!);
}

// ---------------------------------------------------------------------------
// Retry (failed legs only — successful legs are never touched)
// ---------------------------------------------------------------------------

export interface UnifiedRetryInput {
  platforms?: UnifiedPlatform[];
  youtubeAccountId?: string;
}

export async function retryGroupLegs(
  workspaceId: string,
  groupId: string,
  input: UnifiedRetryInput = {},
  deps: UnifiedOrchestrationDeps = {}
): Promise<UnifiedRetryResult> {
  const d = depsWithDefaults(deps, deps.ydb);
  const udb = d.udb;
  const full = await getUnifiedGroupFull(workspaceId, groupId, udb);
  if (!full) {
    throw new UnifiedOrchestrationError('UNIFIED_NOT_FOUND', 'Publishing group not found.', 404);
  }
  const wanted = input.platforms ? normalizePlatforms(input.platforms) : null;
  const staleBefore = new Date(d.nowMs() - UNIFIED_STALE_PROCESSING_MS).toISOString();
  const attempted: UnifiedRetryResult['attempted'] = [];
  let executedAny = false;

  const media = full.group.mediaStorageId
    ? await d.mediaReader(workspaceId, full.group.mediaStorageId)
    : null;
  if (!media) {
    throw new UnifiedOrchestrationError('UNIFIED_MEDIA_UNAVAILABLE', 'Group media is no longer available.', 410);
  }
  const thumbnail = full.group.masterThumbnailStorageId
    ? await d.mediaReader(workspaceId, full.group.masterThumbnailStorageId)
    : null;
  const { content } = await rebuildModel(full.group, full.content);

  for (const leg of full.legs) {
    if (wanted && !wanted.includes(leg.platform)) continue;
    if (leg.status === 'published' || leg.status === 'scheduled' || leg.status === 'cancelled') {
      continue;
    }
    let claimed: UnifiedLegRecord | null = null;
    if (leg.status === 'failed' && leg.retryEligible) {
      claimed = await claimFailedLegForRetry(workspaceId, leg.id, udb);
      if (!claimed) {
        attempted.push({ platform: leg.platform, claimed: false, reason: 'Leg was claimed by another worker.' });
        continue;
      }
    } else if (leg.status === 'pending') {
      attempted.push({ platform: leg.platform, claimed: false, reason: 'Leg has not run yet.' });
      continue;
    } else if (leg.status === 'processing') {
      claimed = await claimStaleProcessingLeg(workspaceId, leg.id, staleBefore, udb);
      if (!claimed) {
        attempted.push({ platform: leg.platform, claimed: false, reason: 'Leg is not stale; another worker owns it.' });
        continue;
      }
    } else {
      attempted.push({ platform: leg.platform, claimed: false, reason: `Leg is ${leg.status} and not retry-eligible.` });
      continue;
    }
    attempted.push({ platform: leg.platform, claimed: true });
    executedAny = true;
    await executeLeg(workspaceId, full.group, claimed, content, media, thumbnail, d, full.group.timezone, full.group.scheduledFor, input.youtubeAccountId);
  }

  if (!executedAny) {
    throw new UnifiedOrchestrationError(
      'UNIFIED_NOTHING_RETRYABLE',
      'No failed, retry-eligible legs found.',
      409,
      undefined,
      { attempted }
    );
  }
  const legs = await getLegsByGroupIds(workspaceId, [groupId], udb);
  const group = await updateMasterContent(workspaceId, groupId, { status: rollupGroupStatus(legs) }, udb);
  return { group, legs, attempted };
}

export interface UnifiedSidecarRetryInput {
  platform: UnifiedPlatform;
  wantThumbnail: boolean;
  wantComment: boolean;
  firstComment?: string;
  youtubeAccountId?: string;
}

/** Sidecar-only retry: video bytes are never touched. */
export async function retryLegSidecars(
  workspaceId: string,
  groupId: string,
  input: UnifiedSidecarRetryInput,
  deps: UnifiedOrchestrationDeps = {}
): Promise<{ group: UnifiedGroupRecord; legs: UnifiedLegRecord[] }> {
  const d = depsWithDefaults(deps, deps.ydb);
  const udb = d.udb;
  const full = await getUnifiedGroupFull(workspaceId, groupId, udb);
  if (!full) {
    throw new UnifiedOrchestrationError('UNIFIED_NOT_FOUND', 'Publishing group not found.', 404);
  }
  const leg = full.legs.find((l) => l.platform === input.platform);
  if (!leg) {
    throw new UnifiedOrchestrationError('UNIFIED_NOT_FOUND', 'Platform leg not found.', 404);
  }
  if (leg.status !== 'published' || !leg.externalPostId) {
    throw new UnifiedOrchestrationError(
      'UNIFIED_INVALID_REQUEST',
      'Sidecars can only run after the video is published.',
      409
    );
  }

  if (input.platform === 'youtube') {
    if (!leg.youtubeUploadId) {
      throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'YouTube upload reference is missing.', 409);
    }
    const accountId = input.youtubeAccountId;
    if (!accountId) {
      throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'youtubeAccountId is required.', 400);
    }
    const thumbnail = full.group.masterThumbnailStorageId
      ? await d.mediaReader(workspaceId, full.group.masterThumbnailStorageId)
      : null;
    const result = await d.retryYoutubeSidecars(
      {
        workspaceId,
        accountId,
        uploadId: leg.youtubeUploadId,
        wantThumbnail: input.wantThumbnail,
        wantComment: input.wantComment,
        firstComment: input.firstComment,
      },
      {
        db: d.ydb,
        fetchImpl: d.fetchImpl,
        readThumbnailBytes:
          input.wantThumbnail && thumbnail
            ? async () => {
                const reader = d.readMediaRangeFactory
                  ? d.readMediaRangeFactory({ storageUrl: thumbnail.storageUrl, publicId: thumbnail.publicId, provider: thumbnail.provider })
                  : createMediaRangeReader(
                      {
                        storageUrl: thumbnail.storageUrl,
                        publicId: thumbnail.publicId,
                        provider: thumbnail.provider,
                        fileSizeBytes: thumbnail.fileSizeBytes,
                        mimeType: thumbnail.mimeType,
                        fileName: thumbnail.originalFilename,
                      },
                      d.fetchImpl
                    );
                return { bytes: await reader(0, thumbnail.fileSizeBytes), mimeType: thumbnail.mimeType };
              }
            : undefined,
      }
    );
    await updateLegStatus(
      workspaceId,
      leg.id,
      {
        ...(input.wantThumbnail
          ? {
              thumbnailStatus: result.thumbnail.status,
              thumbnailExternalId: result.thumbnail.externalId,
              ...(result.thumbnail.status === 'failed'
                ? { errorCode: result.thumbnail.errorCode, errorMessage: safeLegMessage(result.thumbnail.errorMessage) }
                : {}),
            }
          : {}),
        ...(input.wantComment
          ? {
              commentStatus: result.comment.status,
              commentExternalId: result.comment.externalId,
              ...(result.comment.status === 'failed'
                ? { errorCode: result.comment.errorCode, errorMessage: safeLegMessage(result.comment.errorMessage) }
                : {}),
            }
          : {}),
      },
      udb
    );
  } else {
    if (input.wantThumbnail) {
      await updateLegStatus(workspaceId, leg.id, { thumbnailStatus: 'unsupported' }, udb);
    }
    if (input.wantComment && !(input.firstComment || '').trim()) {
      throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'firstComment text is required.', 400);
    }
    if (input.wantComment) {
      const result = await d.retryMetaComment(
        {
          workspaceId,
          platform: input.platform,
          externalPostId: leg.externalPostId,
          text: input.firstComment || '',
        },
        d.metaCommentDeps || { listSocialAccounts: dbRepository.listSocialAccounts }
      );
      await updateLegStatus(
        workspaceId,
        leg.id,
        {
          commentStatus: result.status,
          commentExternalId: result.externalId,
          ...(result.status === 'failed'
            ? { errorCode: result.errorCode, errorMessage: safeLegMessage(result.errorMessage) }
            : {}),
        },
        udb
      );
    }
  }

  const legs = await getLegsByGroupIds(workspaceId, [groupId], udb);
  const group = await updateMasterContent(workspaceId, groupId, { status: rollupGroupStatus(legs) }, udb);
  return { group, legs };
}

// ---------------------------------------------------------------------------
// Cancel (only genuinely cancellable legs)
// ---------------------------------------------------------------------------

export async function cancelGroup(
  workspaceId: string,
  groupId: string,
  deps: UnifiedOrchestrationDeps = {}
): Promise<UnifiedCancelResult> {
  const d = depsWithDefaults(deps, deps.ydb);
  const udb = d.udb;
  const full = await getUnifiedGroupFull(workspaceId, groupId, udb);
  if (!full) {
    throw new UnifiedOrchestrationError('UNIFIED_NOT_FOUND', 'Publishing group not found.', 404);
  }
  const cancelled: UnifiedPlatform[] = [];
  const refused: Array<{ platform: UnifiedPlatform; reason: string }> = [];

  for (const leg of full.legs) {
    if (leg.status !== 'scheduled' && leg.status !== 'pending') {
      refused.push({ platform: leg.platform, reason: `Leg is ${leg.status}; only scheduled or pending legs can be cancelled.` });
      continue;
    }
    if ((leg.platform === 'instagram' || leg.platform === 'facebook') && leg.metaDraftId) {
      // Best-effort Meta-side cancellation; the leg is marked cancelled
      // only when the Meta job actually cancelled (or was already gone).
      try {
        const result = await d.cancelMetaScheduled({ workspaceId, draftId: leg.metaDraftId });
        if (result.cancelledCount === 0) {
          refused.push({ platform: leg.platform, reason: 'Meta job is no longer cancellable.' });
          continue;
        }
      } catch (err) {
        refused.push({
          platform: leg.platform,
          reason: err instanceof Error ? err.message.slice(0, 200) : 'Meta cancellation failed.',
        });
        continue;
      }
    }
    await updateLegStatus(workspaceId, leg.id, { status: 'cancelled', retryEligible: false }, udb);
    cancelled.push(leg.platform);
  }

  if (cancelled.length === 0) {
    throw new UnifiedOrchestrationError('UNIFIED_NOTHING_CANCELLABLE', 'No cancellable legs found.', 409);
  }
  const legs = await getLegsByGroupIds(workspaceId, [groupId], udb);
  const group = await updateMasterContent(workspaceId, groupId, { status: rollupGroupStatus(legs) }, udb);
  return { group, legs, cancelled, refused };
}

// ---------------------------------------------------------------------------
// Reads (history + detail)
// ---------------------------------------------------------------------------

export async function getHistoryPage(
  workspaceId: string,
  options: { status?: UnifiedGroupRecord['status']; limit?: number; offset?: number },
  deps: UnifiedOrchestrationDeps = {}
): Promise<{ groups: UnifiedGroupRecord[]; legsByGroup: Record<string, UnifiedLegRecord[]>; total: number }> {
  const { groups, total } = await listUnifiedGroups(workspaceId, options, deps.udb);
  const legs = await getLegsByGroupIds(workspaceId, groups.map((g) => g.id), deps.udb);
  const legsByGroup: Record<string, UnifiedLegRecord[]> = {};
  for (const leg of legs) {
    (legsByGroup[leg.groupId] = legsByGroup[leg.groupId] || []).push(leg);
  }
  return { groups, legsByGroup, total };
}

/** Dry-run validation for the UI review step: no records are created. */
export async function dryRunValidation(
  workspaceId: string,
  input: UnifiedCreateInput,
  deps: UnifiedOrchestrationDeps = {}
): Promise<{ valid: boolean; issues: UnifiedValidationIssue[] }> {
  const d = depsWithDefaults(deps, deps.ydb);
  const platforms = normalizePlatforms(input.platforms);
  if (platforms.includes('youtube') && !input.youtubeAccountId) {
    throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'youtubeAccountId is required for YouTube.', 400);
  }
  const { issues } = await validateCreateRequest(workspaceId, input, platforms, d);
  return { valid: blockingIssues(issues).length === 0, issues };
}

export type { UnifiedVideoResult };
