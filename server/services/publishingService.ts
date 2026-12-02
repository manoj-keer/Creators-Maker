import { createHmac } from 'node:crypto';
import { getConfig, redactSensitiveText } from '../config/env.ts';
import {
  dbRepository,
  type ConnectedSocialAccountRecord,
  type DraftPostRecord,
  type MediaKind,
  type PlatformId,
  type PublishingJobRecord,
} from '../db/repository.ts';
import { decryptTokenAtRest } from './cryptoService.ts';
import { classifyPublishingAuthFailure } from './metaTokenLifecycleService.ts';
import { validateMediaOnServer } from './storageService.ts';

const MAX_CAPTION_LENGTH = 2200;
const MAX_FIRST_COMMENT_LENGTH = 2200;
const MAX_HASHTAGS = 30;
const STALE_LOCK_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const META_STANDARD_TIMEOUT_MS = 25000;
const META_UPLOAD_TIMEOUT_MS = 60000;

function addInstagramServerAuth(
  params: URLSearchParams,
  accessToken: string
): void {
  const { meta } = getConfig();
  params.set('access_token', accessToken);
  if (meta.appSecret) {
    const proof = createHmac('sha256', meta.appSecret)
      .update(accessToken)
      .digest('hex');
    params.set('appsecret_proof', proof);
  }
}

export class PublishingError extends Error {
  public readonly errorCode: string;
  public readonly isTemporary: boolean;
  public readonly retryEligible: boolean;
  public readonly rawDetails?: Record<string, unknown>;

  constructor(options: {
    errorCode: string;
    message: string;
    isTemporary?: boolean;
    retryEligible?: boolean;
    rawDetails?: Record<string, unknown>;
  }) {
    super(redactSensitiveText(options.message));
    this.name = 'PublishingError';
    this.errorCode = options.errorCode;
    this.isTemporary = Boolean(options.isTemporary);
    this.retryEligible =
      options.retryEligible !== undefined ? options.retryEligible : true;
    this.rawDetails = options.rawDetails;
  }
}

export interface InstagramContainerCreateResult {
  containerId: string;
  rawResponse: Record<string, unknown>;
}

export interface InstagramContainerStatusResult {
  statusCode: 'IN_PROGRESS' | 'FINISHED' | 'PUBLISHED' | 'ERROR' | 'EXPIRED';
  statusMessage?: string;
  rawResponse: Record<string, unknown>;
}

export interface InstagramPublishResult {
  externalPostId: string;
  publishedUrl: string | null;
  firstCommentId?: string | null;
  rawResponse: Record<string, unknown>;
}

export interface FacebookPublishResult {
  externalPostId: string;
  publishedUrl: string | null;
  firstCommentId?: string | null;
  rawResponse: Record<string, unknown>;
}

export interface MetaGraphPublishingTransport {
  createInstagramContainer(params: {
    graphApiVersion: string;
    igUserId: string;
    accessToken: string;
    mediaKind: MediaKind;
    mediaUrl: string;
    caption: string;
  }): Promise<InstagramContainerCreateResult>;

  getInstagramContainerStatus(params: {
    graphApiVersion: string;
    containerId: string;
    accessToken: string;
  }): Promise<InstagramContainerStatusResult>;

  publishInstagramContainer(params: {
    graphApiVersion: string;
    igUserId: string;
    containerId: string;
    accessToken: string;
    firstComment?: string;
  }): Promise<InstagramPublishResult>;

  publishToFacebookPage(params: {
    graphApiVersion: string;
    pageId: string;
    pageAccessToken: string;
    mediaKind: MediaKind;
    mediaUrl: string;
    title: string;
    caption: string;
    firstComment?: string;
  }): Promise<FacebookPublishResult>;
}

/**
 * Parses Meta Graph API error payloads and classifies rate limits, transient errors,
 * and permanent permission/validation errors without leaking tokens.
 */
export function parseMetaGraphApiError(
  httpStatus: number,
  data: Record<string, unknown>,
  fallbackMessage: string
): PublishingError {
  const errObj =
    typeof data?.error === 'object' && data.error
      ? (data.error as Record<string, unknown>)
      : null;

  const code = typeof errObj?.code === 'number' ? errObj.code : 0;
  const subcode =
    typeof errObj?.error_subcode === 'number' ? errObj.error_subcode : 0;
  const isTransientFlag = Boolean(errObj?.is_transient);
  const rawMessage =
    typeof errObj?.message === 'string' ? errObj.message : fallbackMessage;
  const safeMessage = redactSensitiveText(rawMessage);
  // D1: allowlisted forensic fields only (bounded + redacted). Persisted to
  // the failed job's platformResponse for support/diagnosis; never secrets.
  const errorType =
    typeof errObj?.type === 'string' ? errObj.type.slice(0, 60) : null;
  const traceId =
    typeof data?.fbtrace_id === 'string'
      ? data.fbtrace_id.slice(0, 80)
      : typeof errObj?.fbtrace_id === 'string'
        ? (errObj.fbtrace_id as string).slice(0, 80)
        : null;
  const userMsg =
    typeof errObj?.error_user_msg === 'string'
      ? redactSensitiveText(errObj.error_user_msg).slice(0, 300)
      : null;
  const forensicDetails = {
    httpStatus,
    code,
    subcode,
    errorType,
    traceId,
    userMsg,
  };

  // Rate limit detection (Meta codes 4, 17, 32, 613, 80000-80008 or HTTP 429)
  const isRateLimit =
    httpStatus === 429 ||
    code === 4 ||
    code === 17 ||
    code === 32 ||
    code === 613 ||
    (code >= 80000 && code <= 80008);

  if (isRateLimit) {
    return new PublishingError({
      errorCode: 'META_RATE_LIMITED',
      message: `Meta API rate limit reached (code ${code || httpStatus}): ${safeMessage}`,
      isTemporary: true,
      retryEligible: true,
      rawDetails: forensicDetails,
    });
  }

  // OAuth token or permission errors (Meta codes 10, 190, 200-299)
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    code === 10 ||
    code === 190 ||
    (code >= 200 && code <= 299)
  ) {
    return new PublishingError({
      errorCode: 'META_PERMISSION_OR_TOKEN_ERROR',
      message: `Meta authorization or permission error (code ${code || httpStatus}): ${safeMessage}`,
      isTemporary: false,
      retryEligible: false,
      rawDetails: forensicDetails,
    });
  }

  // Transient server errors (5xx or is_transient: true or code 1 / 2)
  const isServerTransient =
    isTransientFlag ||
    httpStatus >= 500 ||
    code === 1 ||
    code === 2;

  if (isServerTransient) {
    return new PublishingError({
      errorCode: 'TEMPORARY_API_FAILURE',
      message: `Temporary Meta Graph API error (code ${code || httpStatus}): ${safeMessage}`,
      isTemporary: true,
      retryEligible: true,
      rawDetails: forensicDetails,
    });
  }

  return new PublishingError({
    errorCode: 'META_API_ERROR',
    message: `Meta Graph API error (code ${code || httpStatus}): ${safeMessage}`,
    isTemporary: false,
    retryEligible: true,
    rawDetails: forensicDetails,
  });
}

/**
 * Default production transport communicating with Official Meta Graph API endpoints.
 */
const officialMetaGraphTransport: MetaGraphPublishingTransport = {
  async createInstagramContainer({
    graphApiVersion,
    igUserId,
    accessToken,
    mediaKind,
    mediaUrl,
    caption,
  }): Promise<InstagramContainerCreateResult> {
    const endpoint = `https://graph.facebook.com/${graphApiVersion}/${encodeURIComponent(
      igUserId
    )}/media`;

    const params = new URLSearchParams();
    if (mediaKind === 'image') {
      params.set('image_url', mediaUrl);
    } else {
      params.set('media_type', 'REELS');
      params.set('video_url', mediaUrl);
      params.set('share_to_feed', 'true');
    }
    if (caption.trim()) {
      params.set('caption', caption);
    }
    addInstagramServerAuth(params, accessToken);

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
      signal: AbortSignal.timeout(META_UPLOAD_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || !data.id) {
      throw parseMetaGraphApiError(
        res.status,
        data,
        'Failed to create Instagram media container.'
      );
    }

    return {
      containerId: String(data.id),
      rawResponse: { id: String(data.id) },
    };
  },

  async getInstagramContainerStatus({
    graphApiVersion,
    containerId,
    accessToken,
  }): Promise<InstagramContainerStatusResult> {
    const url = new URL(
      `https://graph.facebook.com/${graphApiVersion}/${encodeURIComponent(
        containerId
      )}`
    );
    url.searchParams.set('fields', 'id,status_code,status');
    addInstagramServerAuth(url.searchParams, accessToken);

    const res = await fetch(url.toString(), {
      signal: AbortSignal.timeout(META_STANDARD_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw parseMetaGraphApiError(
        res.status,
        data,
        'Failed to query Instagram container processing status.'
      );
    }

    const rawCode = String(data.status_code || 'FINISHED').toUpperCase();
    const validCodes = new Set([
      'IN_PROGRESS',
      'FINISHED',
      'PUBLISHED',
      'ERROR',
      'EXPIRED',
    ]);
    const statusCode = (
      validCodes.has(rawCode) ? rawCode : 'FINISHED'
    ) as InstagramContainerStatusResult['statusCode'];

    return {
      statusCode,
      statusMessage: typeof data.status === 'string' ? data.status : undefined,
      rawResponse: {
        id: data.id || containerId,
        status_code: statusCode,
        status: data.status,
      },
    };
  },

  async publishInstagramContainer({
    graphApiVersion,
    igUserId,
    containerId,
    accessToken,
    firstComment,
  }): Promise<InstagramPublishResult> {
    const publishEndpoint = `https://graph.facebook.com/${graphApiVersion}/${encodeURIComponent(
      igUserId
    )}/media_publish`;

    const params = new URLSearchParams();
    params.set('creation_id', containerId);
    addInstagramServerAuth(params, accessToken);

    const res = await fetch(publishEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
      signal: AbortSignal.timeout(META_STANDARD_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || !data.id) {
      throw parseMetaGraphApiError(
        res.status,
        data,
        'Failed to publish Instagram media container.'
      );
    }

    const publishedMediaId = String(data.id);
    let publishedUrl: string | null = null;
    let firstCommentId: string | null = null;

    // Fetch official permalink from Graph API
    try {
      const permalinkUrl = new URL(
        `https://graph.facebook.com/${graphApiVersion}/${encodeURIComponent(
          publishedMediaId
        )}`
      );
      permalinkUrl.searchParams.set('fields', 'id,permalink,shortcode');
      addInstagramServerAuth(permalinkUrl.searchParams, accessToken);
      const permRes = await fetch(permalinkUrl.toString(), {
        signal: AbortSignal.timeout(META_STANDARD_TIMEOUT_MS),
      });
      if (permRes.ok) {
        const permData = (await permRes.json()) as {
          permalink?: string;
          shortcode?: string;
        };
        if (permData.permalink) {
          publishedUrl = permData.permalink;
        } else if (permData.shortcode) {
          publishedUrl = `https://www.instagram.com/p/${permData.shortcode}/`;
        }
      }
    } catch {
      // Non-fatal if permalink lookup fails
    }

    // Optional First Comment on Instagram Media
    if (firstComment && firstComment.trim()) {
      try {
        const commentEndpoint = `https://graph.facebook.com/${graphApiVersion}/${encodeURIComponent(
          publishedMediaId
        )}/comments`;
        const commentParams = new URLSearchParams();
        commentParams.set('message', firstComment.trim());
        addInstagramServerAuth(commentParams, accessToken);
        const commentRes = await fetch(commentEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: commentParams.toString(),
          signal: AbortSignal.timeout(META_STANDARD_TIMEOUT_MS),
        });
        if (commentRes.ok) {
          const commentData = (await commentRes.json()) as { id?: string };
          if (commentData.id) firstCommentId = String(commentData.id);
        }
      } catch {
        // Non-fatal if optional first comment fails after main post published
      }
    }

    return {
      externalPostId: publishedMediaId,
      publishedUrl,
      firstCommentId,
      rawResponse: {
        id: publishedMediaId,
        permalink: publishedUrl,
        firstCommentId,
      },
    };
  },

  async publishToFacebookPage({
    graphApiVersion,
    pageId,
    pageAccessToken,
    mediaKind,
    mediaUrl,
    title,
    caption,
    firstComment,
  }): Promise<FacebookPublishResult> {
    const edge = mediaKind === 'image' ? 'photos' : 'videos';
    const endpoint = `https://graph.facebook.com/${graphApiVersion}/${encodeURIComponent(
      pageId
    )}/${edge}`;

    const params = new URLSearchParams();
    if (mediaKind === 'image') {
      params.set('url', mediaUrl);
      if (caption.trim()) {
        params.set('caption', caption);
      }
      params.set('published', 'true');
    } else {
      params.set('file_url', mediaUrl);
      if (caption.trim()) {
        params.set('description', caption);
      }
      if (title.trim()) {
        params.set('title', title.trim());
      }
    }
    params.set('access_token', pageAccessToken);

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
      signal: AbortSignal.timeout(
        mediaKind === 'video' ? META_UPLOAD_TIMEOUT_MS : META_STANDARD_TIMEOUT_MS
      ),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || (!data.id && !data.post_id)) {
      throw parseMetaGraphApiError(
        res.status,
        data,
        `Failed to publish ${mediaKind} to Facebook Page.`
      );
    }

    const externalPostId = String(data.post_id || data.id);
    let publishedUrl: string | null = `https://www.facebook.com/${externalPostId}`;
    let firstCommentId: string | null = null;

    // Query official permalink_url if available
    try {
      const permEndpoint = new URL(
        `https://graph.facebook.com/${graphApiVersion}/${encodeURIComponent(
          String(data.id || externalPostId)
        )}`
      );
      permEndpoint.searchParams.set('fields', 'id,permalink_url');
      permEndpoint.searchParams.set('access_token', pageAccessToken);
      const permRes = await fetch(permEndpoint.toString(), {
        signal: AbortSignal.timeout(META_STANDARD_TIMEOUT_MS),
      });
      if (permRes.ok) {
        const permData = (await permRes.json()) as { permalink_url?: string };
        if (permData.permalink_url) {
          publishedUrl = permData.permalink_url.startsWith('http')
            ? permData.permalink_url
            : `https://www.facebook.com${permData.permalink_url}`;
        }
      }
    } catch {
      // Fallback to standard Facebook post URL
    }

    if (firstComment && firstComment.trim()) {
      try {
        const commentEndpoint = `https://graph.facebook.com/${graphApiVersion}/${encodeURIComponent(
          externalPostId
        )}/comments`;
        const commentParams = new URLSearchParams();
        commentParams.set('message', firstComment.trim());
        commentParams.set('access_token', pageAccessToken);
        const commentRes = await fetch(commentEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: commentParams.toString(),
          signal: AbortSignal.timeout(META_STANDARD_TIMEOUT_MS),
        });
        if (commentRes.ok) {
          const commentData = (await commentRes.json()) as { id?: string };
          if (commentData.id) firstCommentId = String(commentData.id);
        }
      } catch {
        // Non-fatal if optional first comment fails
      }
    }

    return {
      externalPostId,
      publishedUrl,
      firstCommentId,
      rawResponse: {
        id: data.id,
        post_id: data.post_id,
        permalink_url: publishedUrl,
        firstCommentId,
      },
    };
  },
};

let activeTransport: MetaGraphPublishingTransport = officialMetaGraphTransport;
let customMetaConfiguredOverride: boolean | null = null;

export function setPublishingTransportForTesting(
  transport: MetaGraphPublishingTransport | null,
  metaConfiguredOverride: boolean | null = null
): void {
  activeTransport = transport || officialMetaGraphTransport;
  customMetaConfiguredOverride = metaConfiguredOverride;
}

/**
 * Converts a local date ('YYYY-MM-DD') and time ('HH:mm') in a specified IANA timezone
 * into an exact UTC Date instance.
 */
export function parseScheduledDateTimeInTimezone(
  scheduledDate: string,
  scheduledTime: string,
  timezone = 'UTC'
): Date | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(scheduledDate.trim());
  const timeMatch = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(scheduledTime.trim());
  if (!dateMatch || !timeMatch) return null;

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3] || 0);

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }

  const naiveUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  let validTz = timezone.trim() || 'UTC';
  try {
    Intl.DateTimeFormat('en-US', { timeZone: validTz });
  } catch {
    validTz = 'UTC';
  }

  if (validTz.toUpperCase() === 'UTC') {
    return new Date(naiveUtcMs);
  }

  // Compute timezone offset at naiveUtcMs using Intl.DateTimeFormat parts
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: validTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const parts = formatter.formatToParts(new Date(naiveUtcMs));
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }

  const tzRepresentedUtcMs = Date.UTC(
    map.year,
    (map.month || 1) - 1,
    map.day || 1,
    map.hour || 0,
    map.minute || 0,
    map.second || 0
  );
  const offsetMs = tzRepresentedUtcMs - naiveUtcMs;
  return new Date(naiveUtcMs - offsetMs);
}

export interface DraftPublishingValidationResult {
  valid: boolean;
  errors: string[];
  scheduledForIso: string | null;
  timezone: string;
}

export function validateDraftForPublishing(
  draft: DraftPostRecord,
  timezone = 'UTC',
  options?: { allowPastScheduleForTesting?: boolean }
): DraftPublishingValidationResult {
  const errors: string[] = [];

  if (!draft.platforms || draft.platforms.length === 0) {
    errors.push(
      'At least one target platform (Instagram or Facebook) must be selected.'
    );
  }

  if (!draft.mediaMeta) {
    errors.push(
      'A valid video or image media asset must be attached before publishing.'
    );
  } else {
    const mediaCheck = validateMediaOnServer({
      originalFilename: draft.mediaMeta.name,
      mimeType: draft.mediaMeta.type,
      fileSizeBytes: draft.mediaMeta.sizeBytes,
    });
    if (!mediaCheck.valid) {
      errors.push(mediaCheck.error || 'Attached media failed server validation.');
    }
  }

  if (draft.caption.length > MAX_CAPTION_LENGTH) {
    errors.push(
      `Caption exceeds the ${MAX_CAPTION_LENGTH.toLocaleString()}-character Meta API limit.`
    );
  }

  const hashtagCount = (draft.caption.match(/#[a-zA-Z0-9_]+/g) || []).length;
  if (hashtagCount > MAX_HASHTAGS) {
    errors.push(
      `Caption contains ${hashtagCount} hashtags, exceeding the ${MAX_HASHTAGS}-hashtag limit.`
    );
  }

  if (draft.firstComment.length > MAX_FIRST_COMMENT_LENGTH) {
    errors.push(
      `First comment exceeds the ${MAX_FIRST_COMMENT_LENGTH.toLocaleString()}-character limit.`
    );
  }

  let scheduledForIso: string | null = null;
  if (draft.publishMode === 'scheduled') {
    if (!draft.scheduledDate || !draft.scheduledTime) {
      errors.push(
        'Both a scheduled publication date and time are required when scheduling a post.'
      );
    } else {
      const parsedDate = parseScheduledDateTimeInTimezone(
        draft.scheduledDate,
        draft.scheduledTime,
        timezone
      );
      if (!parsedDate || Number.isNaN(parsedDate.getTime())) {
        errors.push(
          'Invalid scheduled date or time format. Use YYYY-MM-DD and HH:mm.'
        );
      } else {
        if (
          !options?.allowPastScheduleForTesting &&
          parsedDate.getTime() <= Date.now() - 30000
        ) {
          errors.push(
            `Scheduled publication time (${draft.scheduledDate} ${draft.scheduledTime} ${timezone}) must be in the future.`
          );
        }
        scheduledForIso = parsedDate.toISOString();
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    scheduledForIso,
    timezone: timezone || 'UTC',
  };
}

/**
 * Verifies account eligibility and returns decrypted tokens for the target platform.
 */
function verifyAndExtractAccountCredentials(
  platform: PlatformId,
  account: ConnectedSocialAccountRecord | undefined,
  isMetaConfigured: boolean
): {
  targetAccountId: string;
  accessToken: string;
} {
  if (!isMetaConfigured) {
    throw new PublishingError({
      errorCode: 'CONFIGURATION_REQUIRED',
      message:
        'Configuration Required: META_APP_ID and META_APP_SECRET are not configured on the server.',
      isTemporary: false,
      retryEligible: true,
    });
  }

  if (!account || account.status === 'disconnected') {
    throw new PublishingError({
      errorCode: 'ACCOUNT_NOT_CONNECTED',
      message:
        platform === 'instagram'
          ? 'Account Not Connected: Connect an eligible Instagram Creator account in Connected Platforms before publishing.'
          : 'Account Not Connected: Connect and authorize a Facebook Page in Connected Platforms before publishing.',
      isTemporary: false,
      retryEligible: true,
    });
  }

  if (account.status === 'pending_page_selection') {
    throw new PublishingError({
      errorCode: 'PAGE_SELECTION_REQUIRED',
      message:
        'Facebook Page selection is incomplete. Please select a target Facebook Page in Connected Platforms.',
      isTemporary: false,
      retryEligible: true,
    });
  }

  if (
    account.status === 'expired' ||
    (account.tokenExpiresAt &&
      new Date(account.tokenExpiresAt).getTime() <= Date.now())
  ) {
    throw new PublishingError({
      errorCode: 'TOKEN_EXPIRED',
      message: `Your ${
        platform === 'instagram' ? 'Instagram Creator' : 'Facebook Page'
      } access token has expired. Please reconnect the account via Meta OAuth.`,
      isTemporary: false,
      retryEligible: true,
    });
  }

  if (account.status === 'error') {
    throw new PublishingError({
      errorCode: 'ACCOUNT_AUTHORIZATION_ERROR',
      message:
        account.lastErrorMessage ||
        `Your ${
          platform === 'instagram' ? 'Instagram' : 'Facebook'
        } connection reported an authorization error. Please reconnect.`,
      isTemporary: false,
      retryEligible: true,
    });
  }

  const encryptedToken =
    account.encryptedPageAccessToken || account.encryptedUserAccessToken;
  if (!encryptedToken) {
    throw new PublishingError({
      errorCode: 'ACCOUNT_NOT_CONNECTED',
      message: `Missing encrypted access token for ${
        platform === 'instagram' ? 'Instagram Creator account' : 'Facebook Page'
      }. Please reconnect your account.`,
      isTemporary: false,
      retryEligible: true,
    });
  }

  let decryptedToken: string;
  try {
    decryptedToken = decryptTokenAtRest(encryptedToken);
  } catch {
    throw new PublishingError({
      errorCode: 'TOKEN_DECRYPTION_FAILED',
      message:
        'Stored OAuth token could not be decrypted with the current TOKEN_ENCRYPTION_KEY. Please reconnect your account.',
      isTemporary: false,
      retryEligible: false,
    });
  }

  const targetAccountId =
    platform === 'facebook'
      ? account.selectedFacebookPageId || account.platformAccountId
      : account.platformAccountId;

  if (!targetAccountId) {
    throw new PublishingError({
      errorCode: 'ACCOUNT_NOT_CONNECTED',
      message:
        platform === 'instagram'
          ? 'No eligible Instagram Creator account ID is linked. Connect a Facebook Page with a linked Instagram Creator account.'
          : 'No Facebook Page ID is selected for publishing.',
      isTemporary: false,
      retryEligible: true,
    });
  }

  return {
    targetAccountId,
    accessToken: decryptedToken,
  };
}

async function stampSuccessfulValidation(
  workspaceId: string,
  platform: PlatformId
): Promise<void> {
  // A successful publish proves the stored token works. Best-effort only.
  try {
    await dbRepository.upsertSocialAccount(workspaceId, platform, {
      lastValidatedAt: new Date().toISOString(),
    });
  } catch {
    // Never fail publishing on bookkeeping
  }
}

async function markAccountAuthFailure(params: {
  workspaceId: string;
  platform: PlatformId;
  code: number;
  subcode: number;
  httpStatus: number;
  traceId?: string | null;
}): Promise<void> {
  const verdict = classifyPublishingAuthFailure({
    code: params.code,
    subcode: params.subcode,
    httpStatus: params.httpStatus,
  });
  // D1: attach Meta's trace ID to the stored account message when present
  // so support can correlate with Meta-side logs.
  const messageWithTrace =
    params.traceId && typeof params.traceId === 'string'
      ? `${verdict.message} Meta trace: ${params.traceId.slice(0, 80)}.`
      : verdict.message;
  try {
    await dbRepository.upsertSocialAccount(params.workspaceId, params.platform, {
      status: verdict.accountStatus,
      lastErrorMessage: messageWithTrace,
    });
    await dbRepository.appendActivity(
      params.workspaceId,
      `${params.platform === 'instagram' ? 'Instagram' : 'Facebook'} authorization failure during publishing`,
      messageWithTrace.slice(0, 300),
      'oauth_error'
    );
    await dbRepository.createNotification({
      workspaceId: params.workspaceId,
      category: 'account_connection',
      severity: 'error',
      title:
        verdict.accountStatus === 'expired'
          ? `${params.platform === 'instagram' ? 'Instagram' : 'Facebook'} token expired`
          : `${params.platform === 'instagram' ? 'Instagram' : 'Facebook'} permission issue`,
      message: messageWithTrace,
      platform: params.platform,
    });
  } catch {
    // Best-effort: never mask the original publishing error
  }
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let isSchedulerTickRunning = false;

export const publishingService = {
  /**
   * Submits a draft for immediate or scheduled publishing across its selected platforms.
   * Includes ownership checks, pre-flight validation, and duplicate-job protection.
   */
  async submitPublishingRequest(params: {
    workspaceId: string;
    draftId: string;
    allowPastScheduleForTesting?: boolean;
  }): Promise<{
    draft: DraftPostRecord;
    jobs: PublishingJobRecord[];
    skippedPublishedPlatforms: PlatformId[];
  }> {
    const workspace = await dbRepository.getWorkspaceById(params.workspaceId);
    const timezone = workspace?.timezone || 'UTC';

    const draft = await dbRepository.getDraftById(
      params.draftId,
      params.workspaceId
    );
    if (!draft) {
      throw new PublishingError({
        errorCode: 'DRAFT_NOT_FOUND',
        message: 'Draft post not found in your workspace.',
        retryEligible: false,
      });
    }

    const validation = validateDraftForPublishing(draft, timezone, {
      allowPastScheduleForTesting: params.allowPastScheduleForTesting,
    });
    if (!validation.valid) {
      throw new PublishingError({
        errorCode: 'VALIDATION_ERROR',
        message: validation.errors.join(' '),
        retryEligible: false,
      });
    }

    const mediaMeta = draft.mediaMeta!;
    const createdJobs: PublishingJobRecord[] = [];
    const skippedPublishedPlatforms: PlatformId[] = [];

    // Check duplicate protection for each selected platform
    for (const platform of draft.platforms) {
      const existing = await dbRepository.findExistingJobForDraftPlatform(
        params.workspaceId,
        draft.id,
        platform
      );

      if (existing.activeJob) {
        throw new PublishingError({
          errorCode: 'DUPLICATE_ACTIVE_JOB',
          message: `A publishing job for ${
            platform === 'instagram' ? 'Instagram' : 'Facebook'
          } is already ${existing.activeJob.status} for this post.`,
          retryEligible: false,
        });
      }

      if (existing.publishedJob) {
        // Never duplicate an already-published platform for the same draft
        skippedPublishedPlatforms.push(platform);
        continue;
      }
    }

    if (
      skippedPublishedPlatforms.length === draft.platforms.length &&
      draft.platforms.length > 0
    ) {
      throw new PublishingError({
        errorCode: 'ALREADY_PUBLISHED',
        message:
          'This post has already been published to all selected platforms.',
        retryEligible: false,
      });
    }

    const isScheduled = draft.publishMode === 'scheduled';
    const initialStatus = isScheduled ? 'scheduled' : 'pending';

    for (const platform of draft.platforms) {
      if (skippedPublishedPlatforms.includes(platform)) continue;

      const jobId = `job_${Date.now()}_${platform}_${Math.random()
        .toString(36)
        .slice(2, 7)}`;
      const idempotencyKey = `${params.workspaceId}:${draft.id}:${platform}:${
        isScheduled ? validation.scheduledForIso : Date.now()
      }`;

      const job = await dbRepository.createPublishingJob({
        id: jobId,
        workspaceId: params.workspaceId,
        draftId: draft.id,
        platform,
        status: initialStatus,
        publishMode: draft.publishMode,
        scheduledFor: validation.scheduledForIso,
        timezone: validation.timezone,
        title: draft.title,
        caption: draft.caption,
        firstComment: draft.firstComment,
        mediaKind: mediaMeta.kind,
        mediaName: mediaMeta.name,
        mediaMimeType: mediaMeta.type,
        mediaSizeBytes: mediaMeta.sizeBytes,
        mediaStorageUrl: mediaMeta.storageUrl,
        mediaProvider: mediaMeta.provider,
        isPermanentCloud: mediaMeta.isPermanentCloud,
        idempotencyKey,
        attemptCount: 0,
        maxAttempts: 3,
        nextRetryAt: null,
        externalContainerId: null,
        containerStatusCode: null,
        externalPostId: null,
        publishedUrl: null,
        firstCommentId: null,
        platformResponse: {},
        errorCode: null,
        errorMessage: null,
        retryEligible: true,
        lockedAt: null,
        publishedAt: null,
      });

      createdJobs.push(job);
    }

    await dbRepository.syncDraftStatusFromJobs(draft.id, params.workspaceId);

    const targetLabel = createdJobs
      .map((j) => (j.platform === 'instagram' ? 'Instagram' : 'Facebook'))
      .join(' + ');

    if (isScheduled) {
      await dbRepository.appendActivity(
        params.workspaceId,
        'Scheduled post for publication',
        `${
          draft.title.trim() || mediaMeta.name
        } · ${targetLabel} (${draft.scheduledDate} ${draft.scheduledTime} ${timezone})`,
        'post_scheduled'
      );
      await dbRepository.createNotification({
        workspaceId: params.workspaceId,
        category: 'scheduled_processing',
        severity: 'info',
        title: `Scheduled post queued (${targetLabel})`,
        message: `"${
          draft.title.trim() || mediaMeta.name
        }" is scheduled for ${draft.scheduledDate} at ${draft.scheduledTime} (${timezone}).`,
        relatedDraftId: draft.id,
        relatedJobId: createdJobs[0]?.id || null,
      });
    } else {
      await dbRepository.appendActivity(
        params.workspaceId,
        'Submitted post to publishing engine',
        `${draft.title.trim() || mediaMeta.name} · ${targetLabel}`,
        'publish_submitted'
      );

      // Process immediate jobs right away
      for (const job of createdJobs) {
        await this.processPublishingJob(job.id, params.workspaceId);
      }
    }

    const updatedDraft =
      (await dbRepository.getDraftById(draft.id, params.workspaceId)) || draft;
    const allDraftJobs = await dbRepository.listPublishingJobsForDraft(
      draft.id,
      params.workspaceId
    );

    return {
      draft: updatedDraft,
      jobs: allDraftJobs,
      skippedPublishedPlatforms,
    };
  },

  /**
   * Executes a single platform publishing job independently.
   * Handles Instagram 3-step container workflow, Facebook Page photo/video workflow,
   * rate limits, and controlled retries.
   */
  async processPublishingJob(
    jobId: string,
    workspaceId?: string,
    options?: { alreadyClaimed?: boolean }
  ): Promise<PublishingJobRecord | null> {
    const initialJob = await dbRepository.getPublishingJobById(
      jobId,
      workspaceId
    );
    if (!initialJob) return null;

    if (
      initialJob.status === 'published' ||
      initialJob.status === 'cancelled'
    ) {
      return initialJob;
    }

    const wksId = initialJob.workspaceId;

    // Atomically transition to 'processing' and increment attempt_count so concurrent
    // callers (immediate request + retry + scheduler worker) cannot double-publish.
    const claimedJob = await dbRepository.claimPublishingJobForProcessing(
      jobId,
      wksId,
      { allowAlreadyProcessing: Boolean(options?.alreadyClaimed) }
    );
    if (!claimedJob) {
      return dbRepository.getPublishingJobById(jobId, wksId);
    }

    const attemptNumber = claimedJob.attemptCount;

    if (claimedJob.draftId) {
      await dbRepository.syncDraftStatusFromJobs(claimedJob.draftId, wksId);
    }

    const config = getConfig();
    const isMetaConfigured =
      customMetaConfiguredOverride !== null
        ? customMetaConfiguredOverride
        : config.meta.isConfigured;

    try {
      // 1. Verify Meta App configuration & connected social account for this specific platform
      const accounts = await dbRepository.listSocialAccounts(wksId);
      const platformAccount = accounts.find(
        (a) => a.platform === initialJob.platform
      );

      const { targetAccountId, accessToken } =
        verifyAndExtractAccountCredentials(
          initialJob.platform,
          platformAccount,
          isMetaConfigured
        );

      // 2. Verify public HTTPS media URL requirement for Meta Graph API ingestion
      const hasPublicHttpsMediaUrl =
        initialJob.isPermanentCloud &&
        initialJob.mediaStorageUrl.startsWith('https://');

      if (!hasPublicHttpsMediaUrl) {
        throw new PublishingError({
          errorCode: 'CLOUD_STORAGE_REQUIRED',
          message:
            'Cloud Media Storage Required: Meta Graph API requires a publicly reachable HTTPS media URL. Configure Cloudinary (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET) and re-upload the media.',
          isTemporary: false,
          retryEligible: true,
        });
      }

      // 3. Execute platform-specific official Meta Graph API workflow
      if (initialJob.platform === 'instagram') {
        let containerId = initialJob.externalContainerId;

        // Step 3a: Create container if not already created in a prior attempt
        if (!containerId) {
          const created = await activeTransport.createInstagramContainer({
            graphApiVersion: config.meta.graphApiVersion,
            igUserId: targetAccountId,
            accessToken,
            mediaKind: initialJob.mediaKind,
            mediaUrl: initialJob.mediaStorageUrl,
            caption: initialJob.caption,
          });
          containerId = created.containerId;

          await dbRepository.updatePublishingJob(jobId, wksId, {
            externalContainerId: containerId,
            containerStatusCode: 'IN_PROGRESS',
            platformResponse: created.rawResponse,
          });
        }

        // Step 3b: Query container processing status
        const statusResult = await activeTransport.getInstagramContainerStatus({
          graphApiVersion: config.meta.graphApiVersion,
          containerId,
          accessToken,
        });

        if (statusResult.statusCode === 'IN_PROGRESS') {
          // Container still transcoding on Meta servers -> schedule controlled poll retry
          if (attemptNumber < initialJob.maxAttempts + 3) {
            const nextPollIso = new Date(Date.now() + 4000).toISOString();
            const pendingJob = await dbRepository.updatePublishingJob(
              jobId,
              wksId,
              {
                status: 'pending',
                externalContainerId: containerId,
                containerStatusCode: 'IN_PROGRESS',
                nextRetryAt: nextPollIso,
                lockedAt: null,
                platformResponse: statusResult.rawResponse,
              }
            );
            if (initialJob.draftId) {
              await dbRepository.syncDraftStatusFromJobs(
                initialJob.draftId,
                wksId
              );
            }
            return pendingJob;
          }

          throw new PublishingError({
            errorCode: 'CONTAINER_PROCESSING_TIMEOUT',
            message:
              'Instagram media container is still transcoding (IN_PROGRESS). Click Retry in a moment to complete publication.',
            isTemporary: true,
            retryEligible: true,
          });
        }

        if (
          statusResult.statusCode === 'ERROR' ||
          statusResult.statusCode === 'EXPIRED'
        ) {
          throw new PublishingError({
            errorCode: 'META_CONTAINER_ERROR',
            message:
              statusResult.statusMessage ||
              `Instagram media container failed processing with status ${statusResult.statusCode}.`,
            isTemporary: false,
            retryEligible: true,
            rawDetails: statusResult.rawResponse,
          });
        }

        // Step 3c: Publish finished container (skip /media_publish if Meta already reports PUBLISHED)
        let pubResult: InstagramPublishResult;
        if (statusResult.statusCode === 'PUBLISHED') {
          pubResult = {
            externalPostId: initialJob.externalPostId || containerId,
            publishedUrl: initialJob.publishedUrl || null,
            firstCommentId: initialJob.firstCommentId || null,
            rawResponse: statusResult.rawResponse,
          };
        } else {
          pubResult = await activeTransport.publishInstagramContainer({
            graphApiVersion: config.meta.graphApiVersion,
            igUserId: targetAccountId,
            containerId,
            accessToken,
            firstComment: initialJob.firstComment,
          });
        }

        const completedJob = await dbRepository.updatePublishingJob(
          jobId,
          wksId,
          {
            status: 'published',
            externalContainerId: containerId,
            containerStatusCode: 'PUBLISHED',
            externalPostId: pubResult.externalPostId,
            publishedUrl: pubResult.publishedUrl,
            firstCommentId: pubResult.firstCommentId || null,
            platformResponse: pubResult.rawResponse,
            errorCode: null,
            errorMessage: null,
            nextRetryAt: null,
            lockedAt: null,
            publishedAt: new Date().toISOString(),
          }
        );

        if (initialJob.draftId) {
          await dbRepository.syncDraftStatusFromJobs(initialJob.draftId, wksId);
        }

        await dbRepository.appendActivity(
          wksId,
          'Published to Instagram Creator Account',
          `${initialJob.title.trim() || initialJob.mediaName} · Media ID: ${
            pubResult.externalPostId
          }`,
          'published_instagram'
        );

        await dbRepository.createNotification({
          workspaceId: wksId,
          category: 'publishing_success',
          severity: 'success',
          title: 'Published to Instagram',
          message: `"${
            initialJob.title.trim() || initialJob.mediaName
          }" was published to your Instagram Creator account (ID: ${
            pubResult.externalPostId
          }).`,
          relatedDraftId: initialJob.draftId,
          relatedJobId: jobId,
          platform: 'instagram',
        });

        await stampSuccessfulValidation(wksId, 'instagram');
        return completedJob;
      } else {
        // Facebook Page Publishing Workflow
        const fbResult = await activeTransport.publishToFacebookPage({
          graphApiVersion: config.meta.graphApiVersion,
          pageId: targetAccountId,
          pageAccessToken: accessToken,
          mediaKind: initialJob.mediaKind,
          mediaUrl: initialJob.mediaStorageUrl,
          title: initialJob.title,
          caption: initialJob.caption,
          firstComment: initialJob.firstComment,
        });

        const completedJob = await dbRepository.updatePublishingJob(
          jobId,
          wksId,
          {
            status: 'published',
            containerStatusCode: 'PUBLISHED',
            externalPostId: fbResult.externalPostId,
            publishedUrl: fbResult.publishedUrl,
            firstCommentId: fbResult.firstCommentId || null,
            platformResponse: fbResult.rawResponse,
            errorCode: null,
            errorMessage: null,
            nextRetryAt: null,
            lockedAt: null,
            publishedAt: new Date().toISOString(),
          }
        );

        if (initialJob.draftId) {
          await dbRepository.syncDraftStatusFromJobs(initialJob.draftId, wksId);
        }

        await dbRepository.appendActivity(
          wksId,
          'Published to Facebook Page',
          `${initialJob.title.trim() || initialJob.mediaName} · Post ID: ${
            fbResult.externalPostId
          }`,
          'published_facebook'
        );

        await dbRepository.createNotification({
          workspaceId: wksId,
          category: 'publishing_success',
          severity: 'success',
          title: 'Published to Facebook Page',
          message: `"${
            initialJob.title.trim() || initialJob.mediaName
          }" was published to your Facebook Page (ID: ${
            fbResult.externalPostId
          }).`,
          relatedDraftId: initialJob.draftId,
          relatedJobId: jobId,
          platform: 'facebook',
        });

        await stampSuccessfulValidation(wksId, 'facebook');
        return completedJob;
      }
    } catch (err: unknown) {
      const pubErr =
        err instanceof PublishingError
          ? err
          : new PublishingError({
              errorCode: 'UNEXPECTED_PUBLISHING_ERROR',
              message:
                err instanceof Error
                  ? err.message
                  : 'Unexpected error during platform publishing.',
              isTemporary: false,
              retryEligible: true,
            });

      const safeErrorMsg = redactSensitiveText(pubErr.message);

      // Controlled automatic retry if temporary failure and attempts remain
      if (pubErr.isTemporary && attemptNumber < initialJob.maxAttempts) {
        const backoffMs = Math.min(30000, Math.pow(2, attemptNumber) * 2000);
        const nextRetryIso = new Date(Date.now() + backoffMs).toISOString();

        const retryScheduledJob = await dbRepository.updatePublishingJob(
          jobId,
          wksId,
          {
            status: 'pending',
            errorCode: pubErr.errorCode,
            errorMessage: `${safeErrorMsg} (Auto-retry ${attemptNumber}/${initialJob.maxAttempts} scheduled)`,
            retryEligible: true,
            nextRetryAt: nextRetryIso,
            lockedAt: null,
          }
        );

        if (initialJob.draftId) {
          await dbRepository.syncDraftStatusFromJobs(initialJob.draftId, wksId);
        }

        return retryScheduledJob;
      }

      const failedJob = await dbRepository.updatePublishingJob(jobId, wksId, {
        status: 'failed',
        errorCode: pubErr.errorCode,
        errorMessage: safeErrorMsg,
        retryEligible: pubErr.retryEligible,
        nextRetryAt: null,
        lockedAt: null,
        platformResponse: pubErr.rawDetails || initialJob.platformResponse,
      });

      // If stored credentials cannot be decrypted with the current key, mark
      // the account as needing reconnection so the UI prompts the user.
      // Best-effort: never mask the original publishing error.
      if (pubErr.errorCode === 'TOKEN_DECRYPTION_FAILED') {
        try {
          await dbRepository.upsertSocialAccount(wksId, initialJob.platform, {
            status: 'error',
            lastErrorMessage: safeErrorMsg,
          });
        } catch {
          // Ignore account-status update failures
        }
      }

      // Meta auth failures (codes 10/102/190/200-299): distinguish expired or
      // revoked tokens (status 'expired', reconnect refreshes the token) from
      // permission/asset problems (status 'error' with actionable guidance).
      if (pubErr.errorCode === 'META_PERMISSION_OR_TOKEN_ERROR') {
        const details = (pubErr.rawDetails || {}) as Record<string, unknown>;
        const code = typeof details.code === 'number' ? details.code : 0;
        const subcode =
          typeof details.subcode === 'number' ? details.subcode : 0;
        const httpStatus =
          typeof details.httpStatus === 'number' ? details.httpStatus : 0;
        const traceId =
          typeof details.traceId === 'string' ? details.traceId : null;
        await markAccountAuthFailure({
          workspaceId: wksId,
          platform: initialJob.platform,
          code,
          subcode,
          httpStatus,
          traceId,
        });
      }

      if (initialJob.draftId) {
        await dbRepository.syncDraftStatusFromJobs(initialJob.draftId, wksId);
      }

      await dbRepository.appendActivity(
        wksId,
        `${
          initialJob.platform === 'instagram' ? 'Instagram' : 'Facebook'
        } publishing failed`,
        `${
          initialJob.title.trim() || initialJob.mediaName
        } · ${safeErrorMsg.slice(0, 120)}`,
        'publish_failed'
      );

      const isAccountIssue =
        pubErr.errorCode === 'ACCOUNT_NOT_CONNECTED' ||
        pubErr.errorCode === 'CONFIGURATION_REQUIRED' ||
        pubErr.errorCode === 'PAGE_SELECTION_REQUIRED' ||
        pubErr.errorCode === 'TOKEN_EXPIRED' ||
        pubErr.errorCode === 'ACCOUNT_AUTHORIZATION_ERROR' ||
        pubErr.errorCode === 'META_PERMISSION_OR_TOKEN_ERROR';

      await dbRepository.createNotification({
        workspaceId: wksId,
        category: isAccountIssue ? 'account_connection' : 'publishing_failure',
        severity: 'error',
        title: `${
          initialJob.platform === 'instagram' ? 'Instagram' : 'Facebook'
        } ${isAccountIssue ? 'account connection required' : 'publishing failed'}`,
        message: `"${
          initialJob.title.trim() || initialJob.mediaName
        }": ${safeErrorMsg}`,
        relatedDraftId: initialJob.draftId,
        relatedJobId: jobId,
        platform: initialJob.platform,
      });

      return failedJob;
    }
  },

  /**
   * Retries a single failed platform job.
   */
  async retryPublishingJob(params: {
    workspaceId: string;
    jobId: string;
  }): Promise<PublishingJobRecord> {
    const job = await dbRepository.getPublishingJobById(
      params.jobId,
      params.workspaceId
    );
    if (!job) {
      throw new PublishingError({
        errorCode: 'JOB_NOT_FOUND',
        message: 'Publishing job not found in your workspace.',
        retryEligible: false,
      });
    }

    if (job.status === 'published') {
      throw new PublishingError({
        errorCode: 'ALREADY_PUBLISHED',
        message: `This ${
          job.platform === 'instagram' ? 'Instagram' : 'Facebook'
        } job has already been published.`,
        retryEligible: false,
      });
    }

    if (job.status === 'processing') {
      throw new PublishingError({
        errorCode: 'JOB_IN_PROGRESS',
        message: 'This publishing job is currently processing.',
        retryEligible: false,
      });
    }

    // Refresh media/caption snapshot from parent draft if available
    if (job.draftId) {
      const draft = await dbRepository.getDraftById(
        job.draftId,
        params.workspaceId
      );
      if (draft && draft.mediaMeta) {
        await dbRepository.updatePublishingJob(job.id, params.workspaceId, {
          status: 'pending',
          attemptCount: 0,
          title: draft.title,
          caption: draft.caption,
          firstComment: draft.firstComment,
          mediaKind: draft.mediaMeta.kind,
          mediaName: draft.mediaMeta.name,
          mediaMimeType: draft.mediaMeta.type,
          mediaSizeBytes: draft.mediaMeta.sizeBytes,
          mediaStorageUrl: draft.mediaMeta.storageUrl,
          mediaProvider: draft.mediaMeta.provider,
          isPermanentCloud: draft.mediaMeta.isPermanentCloud,
          errorCode: null,
          errorMessage: null,
          nextRetryAt: null,
        });
      } else {
        await dbRepository.updatePublishingJob(job.id, params.workspaceId, {
          status: 'pending',
          attemptCount: 0,
          errorCode: null,
          errorMessage: null,
          nextRetryAt: null,
        });
      }
    } else {
      await dbRepository.updatePublishingJob(job.id, params.workspaceId, {
        status: 'pending',
        attemptCount: 0,
        errorCode: null,
        errorMessage: null,
        nextRetryAt: null,
      });
    }

    const processed = await this.processPublishingJob(
      job.id,
      params.workspaceId
    );
    return processed!;
  },

  /**
   * Retries all failed platform jobs for a draft without re-publishing platforms that already succeeded.
   */
  async retryFailedPlatformsForDraft(params: {
    workspaceId: string;
    draftId: string;
  }): Promise<{
    draft: DraftPostRecord | null;
    retriedJobs: PublishingJobRecord[];
  }> {
    const jobs = await dbRepository.listPublishingJobsForDraft(
      params.draftId,
      params.workspaceId
    );

    // Find latest job per platform
    const latestByPlatform = new Map<PlatformId, PublishingJobRecord>();
    for (const j of jobs) {
      if (!latestByPlatform.has(j.platform)) {
        latestByPlatform.set(j.platform, j);
      }
    }

    const failedJobs = Array.from(latestByPlatform.values()).filter(
      (j) => j.status === 'failed'
    );

    if (failedJobs.length === 0) {
      throw new PublishingError({
        errorCode: 'NO_FAILED_PLATFORMS',
        message: 'No failed platform publishing jobs found for this post.',
        retryEligible: false,
      });
    }

    const retriedJobs: PublishingJobRecord[] = [];
    for (const failed of failedJobs) {
      const updated = await this.retryPublishingJob({
        workspaceId: params.workspaceId,
        jobId: failed.id,
      });
      retriedJobs.push(updated);
    }

    const draft = await dbRepository.getDraftById(
      params.draftId,
      params.workspaceId
    );
    return { draft, retriedJobs };
  },

  /**
   * Cancels a scheduled job or all scheduled jobs for a draft before processing begins.
   */
  async cancelScheduledForDraft(params: {
    workspaceId: string;
    draftId: string;
  }): Promise<{
    draft: DraftPostRecord | null;
    cancelledCount: number;
  }> {
    const jobs = await dbRepository.listPublishingJobsForDraft(
      params.draftId,
      params.workspaceId
    );
    const cancellable = jobs.filter(
      (j) => j.status === 'scheduled' || j.status === 'pending'
    );

    if (cancellable.length === 0) {
      throw new PublishingError({
        errorCode: 'NO_SCHEDULED_JOBS',
        message:
          'No active scheduled jobs found to cancel (post may already be processing or published).',
        retryEligible: false,
      });
    }

    for (const job of cancellable) {
      await dbRepository.updatePublishingJob(job.id, params.workspaceId, {
        status: 'cancelled',
        nextRetryAt: null,
        lockedAt: null,
      });
    }

    await dbRepository.updateDraftStatus(
      params.draftId,
      params.workspaceId,
      'draft'
    );

    const draft = await dbRepository.getDraftById(
      params.draftId,
      params.workspaceId
    );

    await dbRepository.appendActivity(
      params.workspaceId,
      'Cancelled scheduled publication',
      `${draft?.title?.trim() || 'Scheduled post'} reverted to editable draft`,
      'schedule_cancelled'
    );

    return {
      draft,
      cancelledCount: cancellable.length,
    };
  },

  /**
   * Updates the scheduled date/time on an existing scheduled post before processing begins.
   */
  async updateScheduledPostTiming(params: {
    workspaceId: string;
    draftId: string;
    scheduledDate: string;
    scheduledTime: string;
    allowPastScheduleForTesting?: boolean;
  }): Promise<{
    draft: DraftPostRecord;
    updatedJobs: PublishingJobRecord[];
  }> {
    const workspace = await dbRepository.getWorkspaceById(params.workspaceId);
    const timezone = workspace?.timezone || 'UTC';
    const draft = await dbRepository.getDraftById(
      params.draftId,
      params.workspaceId
    );
    if (!draft) {
      throw new PublishingError({
        errorCode: 'DRAFT_NOT_FOUND',
        message: 'Draft post not found.',
        retryEligible: false,
      });
    }

    const parsedDate = parseScheduledDateTimeInTimezone(
      params.scheduledDate,
      params.scheduledTime,
      timezone
    );
    if (!parsedDate || Number.isNaN(parsedDate.getTime())) {
      throw new PublishingError({
        errorCode: 'VALIDATION_ERROR',
        message: 'Invalid scheduled date or time.',
        retryEligible: false,
      });
    }

    if (
      !params.allowPastScheduleForTesting &&
      parsedDate.getTime() <= Date.now() - 30000
    ) {
      throw new PublishingError({
        errorCode: 'VALIDATION_ERROR',
        message: 'Updated scheduled time must be in the future.',
        retryEligible: false,
      });
    }

    const scheduledForIso = parsedDate.toISOString();

    await dbRepository.upsertDraft(params.workspaceId, {
      id: draft.id,
      title: draft.title,
      internalNotes: draft.internalNotes,
      caption: draft.caption,
      firstComment: draft.firstComment,
      platforms: draft.platforms,
      publishMode: 'scheduled',
      scheduledDate: params.scheduledDate,
      scheduledTime: params.scheduledTime,
      mediaMeta: draft.mediaMeta
        ? {
            mediaStorageId: draft.mediaMeta.mediaStorageId,
            kind: draft.mediaMeta.kind,
            name: draft.mediaMeta.name,
            type: draft.mediaMeta.type,
            sizeBytes: draft.mediaMeta.sizeBytes,
            storageUrl: draft.mediaMeta.storageUrl,
            publicId: draft.mediaMeta.publicId,
            provider: draft.mediaMeta.provider,
            isPermanentCloud: draft.mediaMeta.isPermanentCloud,
            durationSeconds: draft.mediaMeta.durationSeconds,
            width: draft.mediaMeta.width,
            height: draft.mediaMeta.height,
          }
        : null,
    });

    const jobs = await dbRepository.listPublishingJobsForDraft(
      draft.id,
      params.workspaceId
    );
    const updatedJobs: PublishingJobRecord[] = [];
    for (const job of jobs) {
      if (job.status === 'scheduled') {
        const u = await dbRepository.updatePublishingJob(
          job.id,
          params.workspaceId,
          {
            scheduledFor: scheduledForIso,
            timezone,
          }
        );
        if (u) updatedJobs.push(u);
      }
    }

    await dbRepository.syncDraftStatusFromJobs(draft.id, params.workspaceId);
    const refreshedDraft = (await dbRepository.getDraftById(
      draft.id,
      params.workspaceId
    ))!;

    await dbRepository.appendActivity(
      params.workspaceId,
      'Rescheduled publication timing',
      `${refreshedDraft.title.trim() || 'Post'} · ${params.scheduledDate} ${
        params.scheduledTime
      } (${timezone})`,
      'schedule_updated'
    );

    return {
      draft: refreshedDraft,
      updatedJobs,
    };
  },

  /**
   * Background worker tick: recovers stale interrupted jobs and processes all due
   * scheduled or retryable publishing jobs without requiring an open browser tab.
   */
  async processDuePublishingJobs(nowOverrideIso?: string): Promise<{
    recoveredCount: number;
    processedJobs: PublishingJobRecord[];
  }> {
    if (isSchedulerTickRunning) {
      return { recoveredCount: 0, processedJobs: [] };
    }

    isSchedulerTickRunning = true;
    try {
      const nowMs = nowOverrideIso
        ? new Date(nowOverrideIso).getTime()
        : Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const staleBeforeIso = new Date(
        nowMs - STALE_LOCK_TIMEOUT_MS
      ).toISOString();

      const recoveredCount =
        await dbRepository.recoverInterruptedPublishingJobs(staleBeforeIso);

      const claimedJobs = await dbRepository.claimDuePublishingJobs(nowIso, 10);
      const processedJobs: PublishingJobRecord[] = [];

      for (const claimed of claimedJobs) {
        if (claimed.publishMode === 'scheduled') {
          await dbRepository.createNotification({
            workspaceId: claimed.workspaceId,
            category: 'scheduled_processing',
            severity: 'info',
            title: `Processing scheduled ${
              claimed.platform === 'instagram' ? 'Instagram' : 'Facebook'
            } post`,
            message: `Background scheduler started processing "${
              claimed.title.trim() || claimed.mediaName
            }".`,
            relatedDraftId: claimed.draftId,
            relatedJobId: claimed.id,
            platform: claimed.platform,
          });
        }
        const result = await this.processPublishingJob(
          claimed.id,
          claimed.workspaceId,
          { alreadyClaimed: true }
        );
        if (result) {
          processedJobs.push(result);
        }
      }

      return { recoveredCount, processedJobs };
    } finally {
      isSchedulerTickRunning = false;
    }
  },

  startPublishingScheduler(intervalMs = 5000): void {
    if (schedulerTimer) return;
    schedulerTimer = setInterval(() => {
      void this.processDuePublishingJobs().catch((err) => {
        console.error(
          'Publishing scheduler tick error:',
          redactSensitiveText(err instanceof Error ? err.message : String(err))
        );
      });
    }, intervalMs);
    if (typeof schedulerTimer.unref === 'function') {
      schedulerTimer.unref();
    }
  },

  stopPublishingScheduler(): void {
    if (schedulerTimer) {
      clearInterval(schedulerTimer);
      schedulerTimer = null;
    }
  },
};
