/**
 * Unified Publisher platform adapters.
 *
 * Thin orchestration over the EXISTING integrations — nothing is
 * reimplemented:
 * - Meta legs call publishingService.submitPublishingRequest() with a
 *   single-platform draft (existing pipeline, existing transport, existing
 *   first-comment behavior). Protected Meta files are imported, never
 *   modified.
 * - YouTube legs reuse resolveYoutubeAccountAccess, the resumable-upload
 *   primitives, setVideoThumbnail, and the youtube_uploads table for
 *   isolated retry state. First comments use the additive official
 *   commentThreads.insert helper (youtubeCommentService).
 *
 * Every external dependency (draft/submit gateways, fetch, DB clients,
 * media byte readers) is injectable so automated tests run fully mocked.
 * Mocked tests prove orchestration logic only — never live Meta/Google
 * behavior.
 */
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SHORTS_CHUNK_SIZE_BYTES } from '../../shared/youtubeShorts.ts';
import { getConfig } from '../config/env.ts';
import type { UnifiedPlatform } from '../../shared/unifiedContentModel.ts';
import { dbRepository } from '../db/repository.ts';
import {
  createYoutubeUpload,
  getYoutubeUploadById,
  updateYoutubeUpload,
  type YoutubeDbClient,
} from '../db/youtubeRepository.ts';
import { decryptTokenAtRest, encryptTokenAtRest } from './cryptoService.ts';
import { publishingService, PublishingError } from './publishingService.ts';
import { postVideoTopLevelComment } from './youtubeCommentService.ts';
import { resolveYoutubeAccountAccess } from './youtubeAccountAccess.ts';
import { YoutubeError, type YoutubeFetchImpl } from './youtubeOAuthService.ts';
import {
  computeBackoffDelayMs,
  fetchVideoLiveStatus,
  initResumableSession,
  isRetriableYoutubeError,
  querySessionStatus,
  setVideoThumbnail,
  sleep,
  uploadChunk,
  type YoutubeVideoMetadata,
} from './youtubeUploadService.ts';

// ---------------------------------------------------------------------------
// Shared outcome types
// ---------------------------------------------------------------------------

export type UnifiedVideoStatus = 'published' | 'scheduled' | 'processing' | 'failed';
export type UnifiedSidecarStatus =
  | 'published'
  | 'failed'
  | 'skipped'
  | 'unsupported'
  | 'none'
  | 'pending';

export interface UnifiedVideoResult {
  status: UnifiedVideoStatus;
  externalId: string | null;
  publishedUrl: string | null;
  errorCode: string | null;
  /** Safe user-facing message (upstream errors are pre-redacted). */
  errorMessage: string | null;
  retryEligible: boolean;
}

export interface UnifiedSidecarResult {
  status: UnifiedSidecarStatus;
  externalId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  retryEligible: boolean;
}

export interface UnifiedLegOutcome {
  video: UnifiedVideoResult;
  thumbnail: UnifiedSidecarResult;
  comment: UnifiedSidecarResult;
  metaDraftId: string | null;
  metaJobId: string | null;
  youtubeUploadId: string | null;
}

function failedVideo(errorCode: string, errorMessage: string, retryEligible: boolean): UnifiedVideoResult {
  return {
    status: 'failed',
    externalId: null,
    publishedUrl: null,
    errorCode,
    errorMessage,
    retryEligible,
  };
}

function skippedSidecar(): UnifiedSidecarResult {
  return { status: 'skipped', externalId: null, errorCode: null, errorMessage: null, retryEligible: false };
}

function noneSidecar(): UnifiedSidecarResult {
  return { status: 'none', externalId: null, errorCode: null, errorMessage: null, retryEligible: false };
}

function safeError(err: unknown, fallbackCode: string): { code: string; message: string; retryEligible: boolean } {
  if (err instanceof PublishingError) {
    // Message already passed through redactSensitiveText at construction.
    return { code: err.errorCode, message: err.message, retryEligible: err.retryEligible };
  }
  if (err instanceof YoutubeError) {
    return { code: err.code, message: err.message, retryEligible: err.retriable };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { code: fallbackCode, message: message.slice(0, 300), retryEligible: true };
}

// ---------------------------------------------------------------------------
// Meta adapter (existing pipeline, single-platform draft per leg)
// ---------------------------------------------------------------------------

export interface MetaLegMedia {
  mediaStorageId: string | null;
  kind: 'video' | 'image';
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

export interface PublishMetaLegInput {
  workspaceId: string;
  platform: 'instagram' | 'facebook';
  title: string;
  caption: string;
  firstComment: string;
  media: MetaLegMedia;
  publishMode: 'immediate' | 'scheduled';
  /** YYYY-MM-DD + HH:mm in the workspace timezone (Meta draft convention). */
  scheduledDate: string;
  scheduledTime: string;
  /**
   * Retry path: resubmit this existing Meta draft instead of creating one.
   * Safe against duplicates — submitPublishingRequest skips already-published
   * platforms and refuses while a job is still active.
   */
  reuseDraftId?: string;
}

export interface MetaAdapterDeps {
  upsertDraft: typeof dbRepository.upsertDraft;
  submitPublishingRequest: typeof publishingService.submitPublishingRequest;
}

const defaultMetaDeps: MetaAdapterDeps = {
  upsertDraft: (...args) => dbRepository.upsertDraft(...args),
  submitPublishingRequest: (...args) => publishingService.submitPublishingRequest(...args),
};

export async function publishMetaLeg(
  input: PublishMetaLegInput,
  deps: MetaAdapterDeps = defaultMetaDeps
): Promise<UnifiedLegOutcome> {
  const commentRequested = input.firstComment.trim().length > 0;
  try {
    // One draft per leg: the Meta draft model holds a single caption, so a
    // dedicated draft preserves independent IG/FB captions without touching
    // protected Meta code. Retries resubmit the SAME draft (submit skips
    // published platforms and refuses active ones — no duplicates).
    const draft = input.reuseDraftId
      ? { id: input.reuseDraftId }
      : await deps.upsertDraft(input.workspaceId, {
          title: input.title,
          internalNotes: 'Created by Unified Publisher.',
          caption: input.caption,
          firstComment: input.firstComment,
          platforms: [input.platform],
          publishMode: input.publishMode,
          scheduledDate: input.scheduledDate,
          scheduledTime: input.scheduledTime,
          mediaMeta: { ...input.media },
        });
    const submitted = await deps.submitPublishingRequest({
      workspaceId: input.workspaceId,
      draftId: draft.id,
    });
    const job = submitted.jobs.find((j) => j.platform === input.platform) || null;

    if (!job) {
      return {
        video: failedVideo(
          'UNIFIED_META_NO_JOB',
          'Meta publishing did not return a job for this platform.',
          true
        ),
        thumbnail: { status: 'unsupported', externalId: null, errorCode: null, errorMessage: null, retryEligible: false },
        comment: commentRequested ? skippedSidecar() : noneSidecar(),
        metaDraftId: draft.id,
        metaJobId: null,
        youtubeUploadId: null,
      };
    }

    if (job.status === 'scheduled') {
      return {
        video: {
          status: 'scheduled',
          externalId: null,
          publishedUrl: null,
          errorCode: null,
          errorMessage: null,
          retryEligible: false,
        },
        thumbnail: { status: 'unsupported', externalId: null, errorCode: null, errorMessage: null, retryEligible: false },
        comment: commentRequested
          ? { status: 'pending', externalId: null, errorCode: null, errorMessage: null, retryEligible: false }
          : noneSidecar(),
        metaDraftId: draft.id,
        metaJobId: job.id,
        youtubeUploadId: null,
      };
    }

    if (job.status !== 'published') {
      return {
        video: failedVideo(
          job.errorCode || 'UNIFIED_META_PUBLISH_FAILED',
          job.errorMessage || 'Meta publishing failed.',
          job.retryEligible !== false
        ),
        thumbnail: { status: 'unsupported', externalId: null, errorCode: null, errorMessage: null, retryEligible: false },
        comment: commentRequested ? skippedSidecar() : noneSidecar(),
        metaDraftId: draft.id,
        metaJobId: job.id,
        youtubeUploadId: null,
      };
    }

    // Video published. The Meta pipeline attempted the first comment
    // non-fatally; only a returned comment id counts as published.
    const comment: UnifiedSidecarResult = !commentRequested
      ? noneSidecar()
      : job.firstCommentId
        ? { status: 'published', externalId: job.firstCommentId, errorCode: null, errorMessage: null, retryEligible: false }
        : {
            status: 'failed',
            externalId: null,
            errorCode: 'UNIFIED_META_COMMENT_UNCONFIRMED',
            errorMessage: 'Video published, but the first comment could not be confirmed.',
            retryEligible: true,
          };
    return {
      video: {
        status: 'published',
        externalId: job.externalPostId,
        publishedUrl: job.publishedUrl,
        errorCode: null,
        errorMessage: null,
        retryEligible: false,
      },
      thumbnail: { status: 'unsupported', externalId: null, errorCode: null, errorMessage: null, retryEligible: false },
      comment,
      metaDraftId: draft.id,
      metaJobId: job.id,
      youtubeUploadId: null,
    };
  } catch (err) {
    const safe = safeError(err, 'UNIFIED_META_PUBLISH_FAILED');
    return {
      video: failedVideo(safe.code, safe.message, safe.retryEligible),
      thumbnail: { status: 'unsupported', externalId: null, errorCode: null, errorMessage: null, retryEligible: false },
      comment: commentRequested ? skippedSidecar() : noneSidecar(),
      metaDraftId: null,
      metaJobId: null,
      youtubeUploadId: null,
    };
  }
}

export interface MetaCommentRetryDeps {
  listSocialAccounts: typeof dbRepository.listSocialAccounts;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  graphApiVersion?: string;
}

/**
 * Comment-only retry for Meta legs: posts directly to the official
 * /{media-id}/comments Graph endpoint using the existing stored credentials
 * (read-only reuse — no protected file is modified). Never republishes media.
 */
export async function retryMetaCommentOnly(
  input: {
    workspaceId: string;
    platform: 'instagram' | 'facebook';
    externalPostId: string;
    text: string;
  },
  deps: MetaCommentRetryDeps
): Promise<UnifiedSidecarResult> {
  const fetchImpl = deps.fetchImpl || fetch;
  const version = deps.graphApiVersion || getConfig().meta.graphApiVersion;
  try {
    const accounts = await deps.listSocialAccounts(input.workspaceId);
    const account = accounts.find((a) => a.platform === input.platform);
    const encrypted =
      account?.encryptedPageAccessToken || account?.encryptedUserAccessToken;
    if (!account || !encrypted) {
      return {
        status: 'failed',
        externalId: null,
        errorCode: 'UNIFIED_META_NOT_CONNECTED',
        errorMessage: 'Account is no longer connected. Reconnect before retrying.',
        retryEligible: false,
      };
    }
    let token: string;
    try {
      token = decryptTokenAtRest(encrypted);
    } catch {
      return {
        status: 'failed',
        externalId: null,
        errorCode: 'UNIFIED_META_TOKEN_UNREADABLE',
        errorMessage: 'Stored credentials cannot be decrypted. Reconnect the account.',
        retryEligible: false,
      };
    }
    // Mirror the protected transport exactly: access_token in the body for
    // both platforms, plus appsecret_proof for Instagram when configured.
    const params = new URLSearchParams();
    params.set('message', input.text.trim());
    params.set('access_token', token);
    if (input.platform === 'instagram') {
      const appSecret = getConfig().meta.appSecret;
      if (appSecret) {
        const proof = createHmac('sha256', appSecret).update(token).digest('hex');
        params.set('appsecret_proof', proof);
      }
    }
    const url = `https://graph.facebook.com/${version}/${encodeURIComponent(input.externalPostId)}/comments`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
    if (!res.ok) {
      return {
        status: 'failed',
        externalId: null,
        errorCode: 'UNIFIED_META_COMMENT_FAILED',
        errorMessage: `First-comment retry failed (HTTP ${res.status}).`,
        retryEligible: res.status >= 500,
      };
    }
    const data = (await res.json()) as { id?: string };
    if (!data?.id) {
      return {
        status: 'failed',
        externalId: null,
        errorCode: 'UNIFIED_META_COMMENT_UNCONFIRMED',
        errorMessage: 'First-comment retry could not be confirmed.',
        retryEligible: true,
      };
    }
    return { status: 'published', externalId: String(data.id), errorCode: null, errorMessage: null, retryEligible: false };
  } catch (err) {
    const safe = safeError(err, 'UNIFIED_META_COMMENT_FAILED');
    return { status: 'failed', externalId: null, errorCode: safe.code, errorMessage: safe.message, retryEligible: safe.retryEligible };
  }
}

// ---------------------------------------------------------------------------
// YouTube adapter (existing OAuth + resumable primitives + uploads table)
// ---------------------------------------------------------------------------

/** Read [start, endExclusive) media bytes. Memory-safe: 8 MB slices. */
export type MediaRangeReader = (start: number, endExclusive: number) => Promise<Buffer>;

export interface YoutubeLegMedia {
  storageUrl: string;
  publicId: string;
  provider: 'cloudinary' | 'local_dev_fallback';
  fileSizeBytes: number;
  mimeType: string;
  fileName: string;
}

export interface PublishYoutubeLegInput {
  workspaceId: string;
  accountId: string;
  /** Resume an existing isolated upload row (retry path). Omit to create. */
  uploadId?: string;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacyStatus: 'public' | 'unlisted' | 'private';
  publishAtIso: string | null;
  media: YoutubeLegMedia;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  thumbnailMimeType?: string;
  firstComment?: string;
}

export interface YoutubeAdapterDeps {
  db?: YoutubeDbClient;
  fetchImpl?: YoutubeFetchImpl;
  readMediaRange?: MediaRangeReader;
  readThumbnailBytes?: () => Promise<{ bytes: Buffer; mimeType: string } | null>;
}

const LOCAL_UPLOAD_DIR = path.resolve(process.cwd(), 'uploads_dev');
const CHUNK_ATTEMPTS = 3;

/**
 * Default range reader: local files via positional reads (never loads the
 * whole file); remote URLs via HTTP Range (Cloudinary honors it). Path
 * traversal is neutralized with basename().
 */
export function createMediaRangeReader(
  media: YoutubeLegMedia,
  fetchImpl: YoutubeFetchImpl = (input: string, init?: RequestInit) => fetch(input, init)
): MediaRangeReader {
  if (media.provider === 'local_dev_fallback' || !/^https?:\/\//i.test(media.storageUrl)) {
    const safeName = path.basename(media.publicId);
    const fullPath = path.join(LOCAL_UPLOAD_DIR, safeName);
    return async (start, endExclusive) => {
      const fd = await fs.promises.open(fullPath, 'r');
      try {
        const length = endExclusive - start;
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await fd.read(buffer, 0, length, start);
        return buffer.subarray(0, bytesRead);
      } finally {
        await fd.close();
      }
    };
  }
  return async (start, endExclusive) => {
    const res = await fetchImpl(media.storageUrl, {
      headers: { Range: `bytes=${start}-${endExclusive - 1}` },
    });
    if (res.status !== 206) {
      throw new Error(
        `Media host did not honor range requests (HTTP ${res.status}); cannot stream the upload.`
      );
    }
    return Buffer.from(await res.arrayBuffer());
  };
}

async function pumpBytesToSession(options: {
  workspaceId: string;
  uploadId: string;
  sessionUri: string;
  accessToken: string;
  totalBytes: number;
  mimeType: string;
  metadata: YoutubeVideoMetadata;
  readRange: MediaRangeReader;
  fetchImpl: YoutubeFetchImpl;
  db?: YoutubeDbClient;
}): Promise<{ videoId: string; videoUrl: string }> {
  const { workspaceId, uploadId, accessToken, totalBytes, mimeType, metadata, readRange, fetchImpl, db } = options;
  let sessionUri = options.sessionUri;
  // Resume from the authoritative server offset (survives restarts).
  const status = await querySessionStatus(sessionUri, accessToken, totalBytes, fetchImpl);
  if (status.complete) {
    return {
      videoId: status.video.videoId,
      videoUrl: `https://www.youtube.com/shorts/${status.video.videoId}`,
    };
  }
  let offset = status.receivedBytes;
  await updateYoutubeUpload(workspaceId, uploadId, { bytesReceived: offset, uploadStatus: 'uploading' }, db);

  let sessionsMinted = 1;
  while (offset < totalBytes) {
    const end = Math.min(offset + SHORTS_CHUNK_SIZE_BYTES, totalBytes);
    const bytes = await readRange(offset, end);
    if (bytes.length === 0) {
      throw new YoutubeError(
        'YOUTUBE_MEDIA_READ_FAILED',
        'Stored media ended before the declared file size.',
        { status: 502, retriable: false }
      );
    }
    let attempt = 0;
    for (;;) {
      try {
        const result = await uploadChunk(
          sessionUri,
          accessToken,
          new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          offset,
          totalBytes,
          mimeType,
          fetchImpl
        );
        if (result.done) {
          await updateYoutubeUpload(
            workspaceId,
            uploadId,
            {
              uploadStatus: 'uploaded',
              bytesReceived: totalBytes,
              youtubeVideoId: result.video.videoId,
              youtubeUrl: `https://www.youtube.com/shorts/${result.video.videoId}`,
              errorCode: null,
              errorMessage: null,
              nextRetryAt: null,
            },
            db
          );
          return {
            videoId: result.video.videoId,
            videoUrl: `https://www.youtube.com/shorts/${result.video.videoId}`,
          };
        }
        offset += bytes.length;
        await updateYoutubeUpload(workspaceId, uploadId, { bytesReceived: offset, uploadStatus: 'uploading' }, db);
        break;
      } catch (err) {
        if (err instanceof YoutubeError && err.code === 'YOUTUBE_SESSION_EXPIRED' && sessionsMinted < 2) {
          sessionsMinted += 1;
          sessionUri = await initResumableSession(accessToken, metadata, mimeType, totalBytes, fetchImpl);
          await updateYoutubeUpload(
            workspaceId,
            uploadId,
            { sessionUriEncrypted: encryptTokenAtRest(sessionUri), bytesReceived: 0, uploadStatus: 'uploading' },
            db
          );
          offset = 0;
          break;
        }
        if (isRetriableYoutubeError(err) && attempt + 1 < CHUNK_ATTEMPTS) {
          await sleep(computeBackoffDelayMs(attempt));
          attempt += 1;
          continue;
        }
        throw err;
      }
    }
  }
  // Exact-multiple edge: loop exits at totalBytes without done; confirm.
  const final = await querySessionStatus(sessionUri, accessToken, totalBytes, fetchImpl);
  if (!final.complete) {
    throw new YoutubeError(
      'YOUTUBE_UPLOAD_INCOMPLETE',
      'All bytes were sent but YouTube did not finalize the video.',
      { status: 502, retriable: true }
    );
  }
  await updateYoutubeUpload(
    workspaceId,
    uploadId,
    {
      uploadStatus: 'uploaded',
      bytesReceived: totalBytes,
      youtubeVideoId: final.video.videoId,
      youtubeUrl: `https://www.youtube.com/shorts/${final.video.videoId}`,
      errorCode: null,
      errorMessage: null,
      nextRetryAt: null,
    },
    db
  );
  return { videoId: final.video.videoId, videoUrl: `https://www.youtube.com/shorts/${final.video.videoId}` };
}

export async function publishYoutubeLeg(
  input: PublishYoutubeLegInput,
  deps: YoutubeAdapterDeps = {}
): Promise<UnifiedLegOutcome> {
  const fetchImpl = deps.fetchImpl || ((i, init) => fetch(i, init));
  const readRange = deps.readMediaRange || createMediaRangeReader(input.media, fetchImpl);
  const commentRequested = (input.firstComment || '').trim().length > 0;
  const thumbnailRequested = Boolean(deps.readThumbnailBytes);
  const noVideo = (code: string, message: string, retryEligible: boolean, uploadId: string | null): UnifiedLegOutcome => ({
    video: failedVideo(code, message, retryEligible),
    thumbnail: thumbnailRequested ? skippedSidecar() : noneSidecar(),
    comment: commentRequested ? skippedSidecar() : noneSidecar(),
    metaDraftId: null,
    metaJobId: null,
    youtubeUploadId: uploadId,
  });

  // 1. Credentials (existing OAuth + refresh — never reimplemented).
  let access: { accessToken: string; channelId: string; channelTitle: string };
  try {
    access = await resolveYoutubeAccountAccess(input.workspaceId, input.accountId, {
      db: deps.db,
      fetchImpl,
    });
  } catch (err) {
    const safe = safeError(err, 'UNIFIED_YOUTUBE_AUTH_FAILED');
    return noVideo(safe.code, safe.message, safe.retryEligible, input.uploadId || null);
  }

  // 2. Isolated upload row (new, or resume the retry row).
  const metadata: YoutubeVideoMetadata = {
    title: input.title,
    description: input.description,
    tags: input.tags,
    categoryId: input.categoryId,
    privacyStatus: input.privacyStatus,
    publishAt: input.publishAtIso,
  };
  let uploadId = input.uploadId || null;
  try {
    if (uploadId) {
      const existing = await getYoutubeUploadById(input.workspaceId, uploadId, deps.db);
      if (!existing) {
        return noVideo('YOUTUBE_UPLOAD_NOT_FOUND', 'Upload not found.', false, null);
      }
      if (existing.youtube_account_id && existing.youtube_account_id !== input.accountId) {
        return noVideo(
          'UNIFIED_YOUTUBE_ACCOUNT_MISMATCH',
          'This upload belongs to a different YouTube channel.',
          false,
          uploadId
        );
      }
    } else {
      const created = await createYoutubeUpload(
        {
          workspaceId: input.workspaceId,
          youtubeAccountId: input.accountId,
          channelId: access.channelId,
          channelTitle: access.channelTitle,
          title: input.title,
          description: input.description,
          tags: input.tags,
          categoryId: input.categoryId,
          privacyStatus: input.privacyStatus,
          publishAt: input.publishAtIso ? new Date(input.publishAtIso) : null,
          fileName: input.media.fileName,
          mimeType: input.media.mimeType,
          fileSizeBytes: input.media.fileSizeBytes,
          durationSeconds: input.durationSeconds,
          width: input.width,
          height: input.height,
        },
        deps.db
      );
      uploadId = created.id;
    }
  } catch (err) {
    const safe = safeError(err, 'UNIFIED_YOUTUBE_ROW_FAILED');
    return noVideo(safe.code, safe.message, safe.retryEligible, uploadId);
  }

  // 3. Byte pump (skipped entirely when the row already has a video id —
  // retries and sidecar-only runs never re-upload).
  let row = await getYoutubeUploadById(input.workspaceId, uploadId!, deps.db);
  if (!row) return noVideo('YOUTUBE_UPLOAD_NOT_FOUND', 'Upload not found.', false, uploadId);
  let videoId = row.youtube_video_id;
  let videoUrl = row.youtube_url;
  if (!videoId) {
    try {
      let sessionUri: string | null = null;
      if (row.session_uri_encrypted) {
        try {
          sessionUri = decryptTokenAtRest(row.session_uri_encrypted);
        } catch {
          sessionUri = null;
        }
      }
      if (!sessionUri) {
        sessionUri = await initResumableSession(
          access.accessToken,
          metadata,
          input.media.mimeType,
          input.media.fileSizeBytes,
          fetchImpl
        );
        await updateYoutubeUpload(
          input.workspaceId,
          uploadId!,
          { sessionUriEncrypted: encryptTokenAtRest(sessionUri), uploadStatus: 'uploading' },
          deps.db
        );
      }
      await updateYoutubeUpload(
        input.workspaceId,
        uploadId!,
        { attemptCount: (row.attempt_count || 0) + 1 },
        deps.db
      );
      const pumped = await pumpBytesToSession({
        workspaceId: input.workspaceId,
        uploadId: uploadId!,
        sessionUri,
        accessToken: access.accessToken,
        totalBytes: input.media.fileSizeBytes,
        mimeType: input.media.mimeType,
        metadata,
        readRange,
        fetchImpl,
        db: deps.db,
      });
      videoId = pumped.videoId;
      videoUrl = pumped.videoUrl;
      // One quota-1 status lookup (best-effort, mirrors the router).
      try {
        const live = await fetchVideoLiveStatus(access.accessToken, videoId, fetchImpl);
        await updateYoutubeUpload(
          input.workspaceId,
          uploadId!,
          {
            processingStatus: live.processingStatus || live.uploadStatus || undefined,
            thumbnailUrl: live.thumbnailUrl || undefined,
          },
          deps.db
        );
      } catch {
        // Processing state resolves on refresh; upload still counts.
      }
    } catch (err) {
      const safe = safeError(err, 'UNIFIED_YOUTUBE_UPLOAD_FAILED');
      await updateYoutubeUpload(
        input.workspaceId,
        uploadId!,
        { uploadStatus: 'failed', errorCode: safe.code, errorMessage: safe.message },
        deps.db
      ).catch(() => undefined);
      return noVideo(safe.code, safe.message, safe.retryEligible, uploadId);
    }
  }

  // 4. Thumbnail + comment run independently; failures never unpublish video.
  let thumbnail: UnifiedSidecarResult = noneSidecar();
  if (thumbnailRequested) {
    try {
      const thumb = await deps.readThumbnailBytes!();
      if (!thumb) {
        thumbnail = { status: 'skipped', externalId: null, errorCode: null, errorMessage: null, retryEligible: false };
      } else {
        const url = await setVideoThumbnail(access.accessToken, videoId!, new Uint8Array(thumb.bytes), thumb.mimeType, fetchImpl);
        await updateYoutubeUpload(input.workspaceId, uploadId!, { thumbnailUrl: url || undefined }, deps.db).catch(
          () => undefined
        );
        thumbnail = { status: 'published', externalId: null, errorCode: null, errorMessage: null, retryEligible: false };
      }
    } catch (err) {
      const safe = safeError(err, 'UNIFIED_YOUTUBE_THUMBNAIL_FAILED');
      thumbnail = { status: 'failed', externalId: null, errorCode: safe.code, errorMessage: safe.message, retryEligible: safe.retryEligible };
    }
  }

  let comment: UnifiedSidecarResult = noneSidecar();
  if (commentRequested) {
    try {
      const posted = await postVideoTopLevelComment(access.accessToken, videoId!, input.firstComment!, fetchImpl);
      comment = { status: 'published', externalId: posted.commentThreadId, errorCode: null, errorMessage: null, retryEligible: false };
    } catch (err) {
      const safe = safeError(err, 'UNIFIED_YOUTUBE_COMMENT_FAILED');
      comment = { status: 'failed', externalId: null, errorCode: safe.code, errorMessage: safe.message, retryEligible: safe.retryEligible };
    }
  }

  return {
    video: {
      status: 'published',
      externalId: videoId,
      publishedUrl: videoUrl,
      errorCode: null,
      errorMessage: null,
      retryEligible: false,
    },
    thumbnail,
    comment,
    metaDraftId: null,
    metaJobId: null,
    youtubeUploadId: uploadId,
  };
}

export interface YoutubeSidecarRetryInput {
  workspaceId: string;
  accountId: string;
  uploadId: string;
  wantThumbnail: boolean;
  wantComment: boolean;
  firstComment?: string;
}

/**
 * Sidecar-only retry: requires an already-uploaded video (youtube_video_id
 * present) and never pumps bytes. Thumbnail/comment run independently.
 */
export async function retryYoutubeSidecars(
  input: YoutubeSidecarRetryInput,
  deps: YoutubeAdapterDeps = {}
): Promise<{ thumbnail: UnifiedSidecarResult; comment: UnifiedSidecarResult; videoId: string }> {
  const fetchImpl = deps.fetchImpl || ((i, init) => fetch(i, init));
  const row = await getYoutubeUploadById(input.workspaceId, input.uploadId, deps.db);
  if (!row?.youtube_video_id) {
    throw new YoutubeError(
      'UNIFIED_YOUTUBE_SIDECARS_REQUIRE_VIDEO',
      'Sidecars can only run after the video upload completes.',
      { status: 409, retriable: false }
    );
  }
  const access = await resolveYoutubeAccountAccess(input.workspaceId, input.accountId, {
    db: deps.db,
    fetchImpl,
  });
  const videoId = row.youtube_video_id;

  let thumbnail: UnifiedSidecarResult = noneSidecar();
  if (input.wantThumbnail) {
    if (!deps.readThumbnailBytes) {
      thumbnail = { status: 'skipped', externalId: null, errorCode: null, errorMessage: null, retryEligible: false };
    } else {
      try {
        const thumb = await deps.readThumbnailBytes();
        if (!thumb) {
          thumbnail = { status: 'skipped', externalId: null, errorCode: null, errorMessage: null, retryEligible: false };
        } else {
          const url = await setVideoThumbnail(access.accessToken, videoId, new Uint8Array(thumb.bytes), thumb.mimeType, fetchImpl);
          await updateYoutubeUpload(input.workspaceId, input.uploadId, { thumbnailUrl: url || undefined }, deps.db).catch(
            () => undefined
          );
          thumbnail = { status: 'published', externalId: null, errorCode: null, errorMessage: null, retryEligible: false };
        }
      } catch (err) {
        const safe = safeError(err, 'UNIFIED_YOUTUBE_THUMBNAIL_FAILED');
        thumbnail = { status: 'failed', externalId: null, errorCode: safe.code, errorMessage: safe.message, retryEligible: safe.retryEligible };
      }
    }
  }

  let comment: UnifiedSidecarResult = noneSidecar();
  if (input.wantComment) {
    try {
      const posted = await postVideoTopLevelComment(access.accessToken, videoId, input.firstComment || '', fetchImpl);
      comment = { status: 'published', externalId: posted.commentThreadId, errorCode: null, errorMessage: null, retryEligible: false };
    } catch (err) {
      const safe = safeError(err, 'UNIFIED_YOUTUBE_COMMENT_FAILED');
      comment = { status: 'failed', externalId: null, errorCode: safe.code, errorMessage: safe.message, retryEligible: safe.retryEligible };
    }
  }
  return { thumbnail, comment, videoId };
}

export type { UnifiedPlatform };
