/**
 * Unified Publisher platform-aware validation.
 *
 * Every rule below comes from code that already enforces it — nothing is
 * invented:
 * - Shared storage gate: storageService.validateMediaOnServer (extensions,
 *   MIME allowlists, 1 GB video / 30 MB image caps).
 * - Instagram/Facebook text: publishingService MAX_CAPTION_LENGTH 2200,
 *   MAX_HASHTAGS 30, MAX_FIRST_COMMENT_LENGTH 2200 (mirrored as constants
 *   with a comment pointing at the source of truth).
 * - YouTube file/metadata/schedule: shared/youtubeShorts.ts validators
 *   (imported, single source of truth — never duplicated).
 * - YouTube thumbnails: youtubeRouter 2 MB cap + JPEG/PNG requirement.
 * - Account readiness: mirrors publishingService.verifyAndExtractAccount
 *   Credentials semantics (status/expiry/presence only — token VALUES are
 *   never read, logged, or compared here).
 *
 * Deliberately NOT blocking: Instagram/Facebook duration, aspect ratio, and
 * resolution limits. The existing Meta integration enforces none of these
 * itself (the Meta API arbitrates at publish time and its errors surface
 * per-leg), and hardcoding assumed Meta limits would invent requirements.
 * Unknown probe data yields non-blocking warnings instead.
 */
import type { UnifiedPlatform } from '../../shared/unifiedContentModel.ts';
import {
  validateShortsFile,
  validateShortsMetadata,
} from '../../shared/youtubeShorts.ts';
import { validateMediaOnServer } from './storageService.ts';

export type UnifiedIssueSeverity = 'blocking' | 'warning';

export interface UnifiedValidationIssue {
  platform: UnifiedPlatform;
  field: string;
  code: string;
  message: string;
  severity: UnifiedIssueSeverity;
}

export interface UnifiedMediaFacts {
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
}

export interface UnifiedThumbnailFacts {
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  width: number | null;
  height: number | null;
}

/** Mirrors publishingService MAX_* (source of truth; do not drift). */
export const UNIFIED_META_CAPTION_MAX = 2200;
export const UNIFIED_META_HASHTAG_MAX = 30;
export const UNIFIED_META_FIRST_COMMENT_MAX = 2200;

/** Mirrors youtubeRouter THUMBNAIL_MAX_BYTES + JPEG/PNG rule. */
export const UNIFIED_YOUTUBE_THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;
const YOUTUBE_THUMBNAIL_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png']);

function countHashtags(text: string): number {
  return (text.match(/#[a-zA-Z0-9_]+/g) || []).length;
}

export function hasBlockingIssues(issues: UnifiedValidationIssue[]): boolean {
  return issues.some((i) => i.severity === 'blocking');
}

export function blockingIssues(issues: UnifiedValidationIssue[]): UnifiedValidationIssue[] {
  return issues.filter((i) => i.severity === 'blocking');
}

/**
 * Shared storage gate + per-platform media rules. Pure and deterministic.
 */
export function validateUnifiedMedia(
  platform: UnifiedPlatform,
  facts: UnifiedMediaFacts
): UnifiedValidationIssue[] {
  const issues: UnifiedValidationIssue[] = [];
  const gate = validateMediaOnServer({
    originalFilename: facts.fileName,
    mimeType: facts.mimeType,
    fileSizeBytes: facts.fileSizeBytes,
  });
  if (!gate.valid) {
    issues.push({
      platform,
      field: 'media',
      code: 'UNIFIED_MEDIA_REJECTED',
      message: gate.error || 'Attached media failed server validation.',
      severity: 'blocking',
    });
    return issues;
  }

  if (platform === 'youtube') {
    const yt = validateShortsFile({
      fileName: facts.fileName,
      mimeType: facts.mimeType,
      fileSizeBytes: facts.fileSizeBytes,
      durationSeconds: facts.durationSeconds,
      width: facts.width,
      height: facts.height,
    });
    for (const message of yt.errors) {
      issues.push({
        platform,
        field: 'media',
        code: 'UNIFIED_YOUTUBE_MEDIA_INVALID',
        message,
        severity: 'blocking',
      });
    }
    for (const message of yt.warnings) {
      issues.push({
        platform,
        field: 'media',
        code: 'UNIFIED_YOUTUBE_MEDIA_WARNING',
        message,
        severity: 'warning',
      });
    }
    return issues;
  }

  // Instagram / Facebook: the existing integration enforces no duration /
  // aspect / resolution rules (Meta arbitrates at publish time). Only flag
  // corrupt probes as blocking; unknown probe data is a warning.
  const dur = facts.durationSeconds;
  if (dur !== null && dur !== undefined && (!Number.isFinite(dur) || dur <= 0)) {
    issues.push({
      platform,
      field: 'media',
      code: platform === 'instagram' ? 'UNIFIED_IG_DURATION_INVALID' : 'UNIFIED_FB_DURATION_INVALID',
      message: 'Video duration could not be determined.',
      severity: 'blocking',
    });
  } else if (dur === null || dur === undefined) {
    issues.push({
      platform,
      field: 'media',
      code: platform === 'instagram' ? 'UNIFIED_IG_DURATION_UNKNOWN' : 'UNIFIED_FB_DURATION_UNKNOWN',
      message:
        'Video duration is unavailable; the platform will validate the upload at publish time.',
      severity: 'warning',
    });
  }
  if (facts.width === null || facts.height === null) {
    issues.push({
      platform,
      field: 'media',
      code: platform === 'instagram' ? 'UNIFIED_IG_DIMENSIONS_UNKNOWN' : 'UNIFIED_FB_DIMENSIONS_UNKNOWN',
      message:
        'Video dimensions are unavailable; the platform will validate the upload at publish time.',
      severity: 'warning',
    });
  }
  return issues;
}

export interface UnifiedMetaContentFacts {
  caption: string;
  firstComment: string;
}

export interface UnifiedYoutubeContentFacts {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacyStatus: string;
}

/** Per-platform text/metadata rules. Pure and deterministic. */
export function validateUnifiedContent(
  platform: 'instagram' | 'facebook',
  content: UnifiedMetaContentFacts
): UnifiedValidationIssue[];
export function validateUnifiedContent(
  platform: 'youtube',
  content: UnifiedYoutubeContentFacts
): UnifiedValidationIssue[];
export function validateUnifiedContent(
  platform: UnifiedPlatform,
  content: UnifiedMetaContentFacts | UnifiedYoutubeContentFacts
): UnifiedValidationIssue[] {
  const issues: UnifiedValidationIssue[] = [];
  if (platform === 'youtube') {
    const c = content as UnifiedYoutubeContentFacts;
    const yt = validateShortsMetadata({
      title: c.title,
      description: c.description,
      tags: c.tags,
      categoryId: c.categoryId,
      privacyStatus: c.privacyStatus,
    });
    for (const message of yt.errors) {
      const field = /Title/i.test(message)
        ? 'title'
        : /Description/i.test(message)
          ? 'description'
          : /Tags/i.test(message)
            ? 'tags'
            : /categor/i.test(message)
              ? 'categoryId'
              : /rivac/i.test(message)
                ? 'privacyStatus'
                : 'metadata';
      issues.push({
        platform,
        field,
        code: 'UNIFIED_YOUTUBE_METADATA_INVALID',
        message,
        severity: 'blocking',
      });
    }
    for (const message of yt.warnings) {
      issues.push({
        platform,
        field: 'categoryId',
        code: 'UNIFIED_YOUTUBE_METADATA_WARNING',
        message,
        severity: 'warning',
      });
    }
    return issues;
  }

  const c = content as UnifiedMetaContentFacts;
  const prefix = platform === 'instagram' ? 'UNIFIED_IG' : 'UNIFIED_FB';
  if (c.caption.length > UNIFIED_META_CAPTION_MAX) {
    issues.push({
      platform,
      field: 'caption',
      code: `${prefix}_CAPTION_TOO_LONG`,
      message: `Caption exceeds the ${UNIFIED_META_CAPTION_MAX.toLocaleString()}-character Meta API limit.`,
      severity: 'blocking',
    });
  }
  const hashtags = countHashtags(c.caption);
  if (hashtags > UNIFIED_META_HASHTAG_MAX) {
    issues.push({
      platform,
      field: 'caption',
      code: `${prefix}_TOO_MANY_HASHTAGS`,
      message: `Caption contains ${hashtags} hashtags, exceeding the ${UNIFIED_META_HASHTAG_MAX}-hashtag limit.`,
      severity: 'blocking',
    });
  }
  if (c.firstComment.length > UNIFIED_META_FIRST_COMMENT_MAX) {
    issues.push({
      platform,
      field: 'firstComment',
      code: `${prefix}_FIRST_COMMENT_TOO_LONG`,
      message: `First comment exceeds the ${UNIFIED_META_FIRST_COMMENT_MAX.toLocaleString()}-character limit.`,
      severity: 'blocking',
    });
  }
  return issues;
}

export interface UnifiedScheduleFacts {
  publishMode: 'immediate' | 'scheduled';
  scheduledForIso: string | null;
  timezone: string;
  youtubePrivacyStatus?: string;
}

/** Schedule + timezone rules. Pure and deterministic (inject nowMs in tests). */
export function validateUnifiedSchedule(
  platform: UnifiedPlatform,
  facts: UnifiedScheduleFacts,
  nowMs: number = Date.now()
): UnifiedValidationIssue[] {
  const issues: UnifiedValidationIssue[] = [];
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: facts.timezone || 'UTC' });
  } catch {
    issues.push({
      platform,
      field: 'schedule',
      code: 'UNIFIED_TIMEZONE_INVALID',
      message: `Unknown timezone: ${facts.timezone || '(empty)'}.`,
      severity: 'blocking',
    });
    return issues;
  }
  if (facts.publishMode !== 'scheduled') return issues;
  if (!facts.scheduledForIso) {
    issues.push({
      platform,
      field: 'schedule',
      code: 'UNIFIED_SCHEDULE_MISSING',
      message: 'A scheduled date and time are required.',
      severity: 'blocking',
    });
    return issues;
  }
  const at = Date.parse(facts.scheduledForIso);
  if (Number.isNaN(at)) {
    issues.push({
      platform,
      field: 'schedule',
      code: 'UNIFIED_SCHEDULE_INVALID',
      message: 'Scheduled time is not a valid date.',
      severity: 'blocking',
    });
    return issues;
  }
  if (platform === 'youtube') {
    // YouTube native publishAt: private-only + >=5 min ahead (single source
    // of truth in shared/youtubeShorts.ts via validateShortsMetadata).
    const yt = validateShortsMetadata({
      title: 'schedule-probe',
      description: '',
      tags: [],
      categoryId: '22',
      privacyStatus: facts.youtubePrivacyStatus || 'unlisted',
      publishAt: facts.scheduledForIso,
      nowMs,
    });
    const scheduleErrors = yt.errors.filter(
      (m) => /Scheduled|private/i.test(m) && !/title|Title/.test(m)
    );
    for (const message of scheduleErrors.length > 0 ? scheduleErrors : []) {
      issues.push({
        platform,
        field: 'schedule',
        code: 'UNIFIED_YOUTUBE_SCHEDULE_INVALID',
        message,
        severity: 'blocking',
      });
    }
    // Past-time guard independent of the 5-minute rule (clearer message).
    if (at <= nowMs - 30000 && !issues.some((i) => i.field === 'schedule')) {
      issues.push({
        platform,
        field: 'schedule',
        code: 'UNIFIED_YOUTUBE_SCHEDULE_PAST',
        message: 'Scheduled time must be in the future.',
        severity: 'blocking',
      });
    }
    return issues;
  }
  if (at <= nowMs - 30000) {
    issues.push({
      platform,
      field: 'schedule',
      code: platform === 'instagram' ? 'UNIFIED_IG_SCHEDULE_PAST' : 'UNIFIED_FB_SCHEDULE_PAST',
      message: `Scheduled time (${facts.scheduledForIso}) must be in the future.`,
      severity: 'blocking',
    });
  }
  return issues;
}

/**
 * Thumbnail rules. YouTube custom thumbnails are fully supported (2 MB,
 * JPEG/PNG). Instagram/Facebook custom covers are NOT sent by the current
 * Meta integration (extending it would require editing the protected
 * publishingService) — an attached override yields an honest warning and the
 * platform default frame is used.
 */
export function validateUnifiedThumbnail(
  platform: UnifiedPlatform,
  thumb: UnifiedThumbnailFacts | null
): UnifiedValidationIssue[] {
  if (!thumb) return [];
  if (platform === 'youtube') {
    const issues: UnifiedValidationIssue[] = [];
    const mime = (thumb.mimeType || '').split(';')[0].trim().toLowerCase();
    if (!YOUTUBE_THUMBNAIL_MIMES.has(mime)) {
      issues.push({
        platform,
        field: 'thumbnail',
        code: 'UNIFIED_YOUTUBE_THUMBNAIL_TYPE',
        message: 'YouTube thumbnails must be JPEG or PNG.',
        severity: 'blocking',
      });
    }
    if (thumb.fileSizeBytes > UNIFIED_YOUTUBE_THUMBNAIL_MAX_BYTES) {
      issues.push({
        platform,
        field: 'thumbnail',
        code: 'UNIFIED_YOUTUBE_THUMBNAIL_TOO_LARGE',
        message: 'Thumbnails must be 2 MB or smaller (YouTube limit).',
        severity: 'blocking',
      });
    }
    return issues;
  }
  return [
    {
      platform,
      field: 'thumbnail',
      code: platform === 'instagram' ? 'UNIFIED_IG_THUMBNAIL_UNSUPPORTED' : 'UNIFIED_FB_THUMBNAIL_UNSUPPORTED',
      message:
        'Custom cover images are not sent by the current integration; the platform default frame will be used.',
      severity: 'warning',
    },
  ];
}

// ---------------------------------------------------------------------------
// Connected-account readiness (status/expiry/presence only — never token values)
// ---------------------------------------------------------------------------

export interface UnifiedMetaAccountFacts {
  status: string;
  tokenExpiresAt: string | null;
  hasEncryptedToken: boolean;
  hasTargetId: boolean;
  lastErrorMessage: string | null;
  /** Names of granted scopes (names only — never values). */
  grantedScopes: string[];
}

export type MetaAccountReader = (
  workspaceId: string,
  platform: 'instagram' | 'facebook'
) => Promise<UnifiedMetaAccountFacts | null>;

export interface UnifiedYoutubeAccountFacts {
  connectionStatus: string;
  hasRefreshToken: boolean;
}

export type YoutubeAccountReader = (
  workspaceId: string,
  accountId: string
) => Promise<UnifiedYoutubeAccountFacts | null>;

/** Mirrors verifyAndExtractAccountCredentials failure semantics. */
export function validateMetaAccountReady(
  platform: 'instagram' | 'facebook',
  account: UnifiedMetaAccountFacts | null,
  metaConfigured: boolean,
  nowMs: number = Date.now()
): UnifiedValidationIssue[] {
  const label = platform === 'instagram' ? 'Instagram Creator' : 'Facebook Page';
  const prefix = platform === 'instagram' ? 'UNIFIED_IG' : 'UNIFIED_FB';
  if (!metaConfigured) {
    return [
      {
        platform,
        field: 'account',
        code: `${prefix}_NOT_CONFIGURED`,
        message: 'Meta integration is not configured on this server.',
        severity: 'blocking',
      },
    ];
  }
  if (!account || account.status === 'disconnected') {
    return [
      {
        platform,
        field: 'account',
        code: `${prefix}_NOT_CONNECTED`,
        message: `Connect an eligible ${label} account in Connected Platforms before publishing.`,
        severity: 'blocking',
      },
    ];
  }
  if (account.status === 'pending_page_selection') {
    return [
      {
        platform,
        field: 'account',
        code: `${prefix}_PAGE_SELECTION_REQUIRED`,
        message: 'Facebook Page selection is incomplete. Select a target Page in Connected Platforms.',
        severity: 'blocking',
      },
    ];
  }
  if (account.status === 'expired') {
    return [
      {
        platform,
        field: 'account',
        code: `${prefix}_TOKEN_EXPIRED`,
        message: `Your ${label} access token has expired. Reconnect the account via Meta OAuth.`,
        severity: 'blocking',
      },
    ];
  }
  if (account.tokenExpiresAt && Date.parse(account.tokenExpiresAt) <= nowMs) {
    return [
      {
        platform,
        field: 'account',
        code: `${prefix}_TOKEN_EXPIRED`,
        message: `Your ${label} access token has expired. Reconnect the account via Meta OAuth.`,
        severity: 'blocking',
      },
    ];
  }
  if (account.status === 'error') {
    return [
      {
        platform,
        field: 'account',
        code: `${prefix}_AUTHORIZATION_ERROR`,
        message:
          account.lastErrorMessage || `Your ${label} connection reported an authorization error. Reconnect.`,
        severity: 'blocking',
      },
    ];
  }
  if (!account.hasEncryptedToken) {
    return [
      {
        platform,
        field: 'account',
        code: `${prefix}_NOT_CONNECTED`,
        message: `Missing stored credentials for ${label}. Reconnect your account.`,
        severity: 'blocking',
      },
    ];
  }
  if (!account.hasTargetId) {
    return [
      {
        platform,
        field: 'account',
        code: `${prefix}_NO_TARGET`,
        message:
          platform === 'instagram'
            ? 'No eligible Instagram Creator account ID is linked.'
            : 'No Facebook Page ID is selected for publishing.',
        severity: 'blocking',
      },
    ];
  }
  return [];
}

export function validateYoutubeAccountReady(
  account: UnifiedYoutubeAccountFacts | null
): UnifiedValidationIssue[] {
  if (!account) {
    return [
      {
        platform: 'youtube',
        field: 'account',
        code: 'UNIFIED_YOUTUBE_NO_ACCOUNT',
        message: 'Select a connected YouTube channel before publishing.',
        severity: 'blocking',
      },
    ];
  }
  if (account.connectionStatus === 'expired') {
    return [
      {
        platform: 'youtube',
        field: 'account',
        code: 'UNIFIED_YOUTUBE_AUTH_INVALID',
        message: 'YouTube authorization expired. Reconnect the channel.',
        severity: 'blocking',
      },
    ];
  }
  return [];
}
