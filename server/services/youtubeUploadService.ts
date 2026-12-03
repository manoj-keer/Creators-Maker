/**
 * Isolated YouTube resumable upload engine.
 *
 * Implements the documented resumable protocol directly over fetch (no new
 * dependencies):
 *   1. POST .../videos?uploadType=resumable&part=snippet,status → 200 + Location
 *   2. PUT session URI with Content-Range chunks → 308 (incomplete) / 201 (video)
 *   3. Status query: PUT with Content-Length 0 + Content-Range bytes *\/total
 *   4. 404 on a session URI means expired → start a new session.
 *
 * Retry policy mirrors the official sample: retry 500/502/503/504 + network
 * errors with exponential backoff + jitter (max 10). Auth/quota/validation
 * (4xx) errors are permanent and never blindly retried.
 */
import {
  YOUTUBE_API_BASE,
  YOUTUBE_UPLOAD_BASE,
} from '../config/youtubeEnv.ts';
import { validateShortsMetadata } from '../../shared/youtubeShorts.ts';
import {
  YoutubeError,
  toYoutubeError,
  type YoutubeFetchImpl,
} from './youtubeOAuthService.ts';

const defaultFetch: YoutubeFetchImpl = (input, init) => fetch(input, init);

/** 8 MiB — a multiple of the required 256 KiB chunk granularity. */
export const YOUTUBE_CHUNK_SIZE_BYTES = 8 * 1024 * 1024;
/** Official sample retries up to 10 times on transient failures. */
export const YOUTUBE_MAX_RETRIES = 10;
/**
 * App-side upload cap (Render/proxy + Shorts reality). This is an
 * application policy, NOT a YouTube rule — YouTube allows far larger files.
 */
export const YOUTUBE_MAX_FILE_SIZE_BYTES = 512 * 1024 * 1024;
/** Documented YouTube metadata limits. */
export const YOUTUBE_TITLE_MAX = 100;
export const YOUTUBE_DESCRIPTION_MAX = 5000;
export const YOUTUBE_TAGS_TOTAL_MAX = 500;
export const YOUTUBE_DEFAULT_CATEGORY_ID = '22';
/** Scheduling margin (app policy): publishAt must be >= 5 min in the future. */
export const YOUTUBE_MIN_SCHEDULE_AHEAD_MS = 5 * 60 * 1000;

export interface YoutubeVideoMetadata {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacyStatus: 'public' | 'unlisted' | 'private';
  /** RFC 3339 future timestamp; only valid with privacyStatus private. */
  publishAt?: string | null;
}

export interface YoutubeUploadedVideo {
  videoId: string;
  title: string;
  privacyStatus: string;
  publishAt: string | null;
  uploadStatus: string | null;
}

export interface YoutubeVideoLiveStatus {
  videoId: string;
  title: string;
  privacyStatus: string | null;
  publishAt: string | null;
  uploadStatus: string | null;
  processingStatus: string | null;
  processingFailureReason: string | null;
  thumbnailUrl: string | null;
  publishedAt: string | null;
}

export function buildVideoResource(metadata: YoutubeVideoMetadata): Record<string, unknown> {
  const status: Record<string, unknown> = {
    privacyStatus: metadata.privacyStatus,
  };
  // publishAt is only meaningful on a never-published private video.
  if (metadata.publishAt && metadata.privacyStatus === 'private') {
    status.publishAt = metadata.publishAt;
  }
  return {
    snippet: {
      title: metadata.title,
      description: metadata.description,
      tags: metadata.tags,
      categoryId: metadata.categoryId,
    },
    status,
  };
}

/** Validate metadata against documented YouTube limits. Returns error or null. */
export function validateVideoMetadata(metadata: {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacyStatus: string;
  publishAt?: string | null;
}): string | null {
  // Canonical rules live in shared/youtubeShorts.ts (also used by the React
  // composer); this wrapper preserves the single-message server signature.
  const result = validateShortsMetadata({
    title: metadata.title,
    description: metadata.description,
    tags: metadata.tags,
    categoryId: metadata.categoryId,
    privacyStatus: metadata.privacyStatus,
    publishAt: metadata.publishAt ?? null,
  });
  return result.errors[0] || null;
}

/** Step 1: start a resumable session → session URI (Location header). */
export async function initResumableSession(
  accessToken: string,
  metadata: YoutubeVideoMetadata,
  mimeType: string,
  fileSizeBytes: number,
  fetchImpl: YoutubeFetchImpl = defaultFetch
): Promise<string> {
  const res = await fetchImpl(
    `${YOUTUBE_UPLOAD_BASE}/videos?uploadType=resumable&part=snippet,status`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(fileSizeBytes),
        'X-Upload-Content-Type': mimeType,
      },
      body: JSON.stringify(buildVideoResource(metadata)),
    }
  );
  if (!res.ok) throw await toYoutubeError(res, 'YOUTUBE_SESSION_INIT_FAILED');
  const location = res.headers.get('location') || res.headers.get('Location');
  if (!location) {
    throw new YoutubeError(
      'YOUTUBE_SESSION_INIT_FAILED',
      'YouTube did not return an upload session URL.',
      { status: 502, retriable: true }
    );
  }
  return location;
}

function parseVideoResource(data: unknown): YoutubeUploadedVideo {
  const v = (data || {}) as {
    id?: string;
    snippet?: { title?: string; publishedAt?: string };
    status?: { privacyStatus?: string; publishAt?: string; uploadStatus?: string };
  };
  if (!v.id) {
    throw new YoutubeError(
      'YOUTUBE_UPLOAD_FAILED',
      'YouTube completed the upload without returning a video ID.',
      { status: 502, retriable: false }
    );
  }
  return {
    videoId: v.id,
    title: v.snippet?.title || '',
    privacyStatus: v.status?.privacyStatus || '',
    publishAt: v.status?.publishAt || null,
    uploadStatus: v.status?.uploadStatus || null,
  };
}

/**
 * Parse `Range: bytes=0-N` into total bytes received (N+1). Missing header
 * means nothing was received yet.
 */
export function parseRangeReceived(rangeHeader: string | null): number {
  if (!rangeHeader) return 0;
  const match = /bytes=\d+-(\d+)/.exec(rangeHeader);
  if (!match) return 0;
  const last = Number.parseInt(match[1], 10);
  return Number.isNaN(last) ? 0 : last + 1;
}

export type ChunkUploadResult =
  | { done: false; receivedBytes: number }
  | { done: true; video: YoutubeUploadedVideo };

/**
 * Steps 3-4: PUT one chunk (or the whole remainder) to the session URI.
 * Chunk bodies must be multiples of 256 KiB except for the final chunk.
 */
export async function uploadChunk(
  sessionUri: string,
  accessToken: string,
  chunk: Uint8Array,
  firstByte: number,
  totalBytes: number,
  contentType: string,
  fetchImpl: YoutubeFetchImpl = defaultFetch
): Promise<ChunkUploadResult> {
  const lastByte = firstByte + chunk.byteLength - 1;
  const res = await fetchImpl(sessionUri, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Length': String(chunk.byteLength),
      'Content-Type': contentType,
      'Content-Range': `bytes ${firstByte}-${lastByte}/${totalBytes}`,
    },
    // undici fetch accepts Uint8Array bodies directly.
    body: chunk as unknown as BodyInit,
  });
  if (res.status === 201 || res.status === 200) {
    const data = (await res.json()) as unknown;
    return { done: true, video: parseVideoResource(data) };
  }
  if (res.status === 308) {
    const received = parseRangeReceived(res.headers.get('range') || res.headers.get('Range'));
    return { done: false, receivedBytes: received };
  }
  if (res.status === 404) {
    throw new YoutubeError(
      'YOUTUBE_SESSION_EXPIRED',
      'The YouTube upload session expired. A new session is required.',
      { status: 404, retriable: false }
    );
  }
  throw await toYoutubeError(res, 'YOUTUBE_CHUNK_UPLOAD_FAILED');
}

/** Step 4.1: query how many bytes the server has (recovery after ambiguity). */
export async function querySessionStatus(
  sessionUri: string,
  accessToken: string,
  totalBytes: number,
  fetchImpl: YoutubeFetchImpl = defaultFetch
): Promise<{ complete: false; receivedBytes: number } | { complete: true; video: YoutubeUploadedVideo }> {
  const res = await fetchImpl(sessionUri, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Length': '0',
      'Content-Range': `bytes */${totalBytes}`,
    },
  });
  if (res.status === 201 || res.status === 200) {
    const data = (await res.json()) as unknown;
    return { complete: true, video: parseVideoResource(data) };
  }
  if (res.status === 308) {
    return {
      complete: false,
      receivedBytes: parseRangeReceived(res.headers.get('range') || res.headers.get('Range')),
    };
  }
  if (res.status === 404) {
    throw new YoutubeError(
      'YOUTUBE_SESSION_EXPIRED',
      'The YouTube upload session expired. A new session is required.',
      { status: 404, retriable: false }
    );
  }
  throw await toYoutubeError(res, 'YOUTUBE_STATUS_QUERY_FAILED');
}

/** videos.list status check (quota cost 1). Never called on a timer. */
export async function fetchVideoLiveStatus(
  accessToken: string,
  videoId: string,
  fetchImpl: YoutubeFetchImpl = defaultFetch
): Promise<YoutubeVideoLiveStatus> {
  const url =
    `${YOUTUBE_API_BASE}/videos?part=status,processingDetails,snippet&id=${encodeURIComponent(videoId)}`;
  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw await toYoutubeError(res, 'YOUTUBE_VIDEO_LOOKUP_FAILED');
  const data = (await res.json()) as {
    items?: Array<{
      id?: string;
      snippet?: {
        title?: string;
        publishedAt?: string;
        thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
      };
      status?: { privacyStatus?: string; publishAt?: string; uploadStatus?: string };
      processingDetails?: { processingStatus?: string; processingFailureReason?: string };
    }>;
  };
  const item = data.items?.[0];
  if (!item) {
    throw new YoutubeError(
      'YOUTUBE_VIDEO_NOT_FOUND',
      'YouTube no longer returns this video. It may have been deleted.',
      { status: 404, retriable: false }
    );
  }
  return {
    videoId: item.id || videoId,
    title: item.snippet?.title || '',
    privacyStatus: item.status?.privacyStatus || null,
    publishAt: item.status?.publishAt || null,
    uploadStatus: item.status?.uploadStatus || null,
    processingStatus: item.processingDetails?.processingStatus || null,
    processingFailureReason: item.processingDetails?.processingFailureReason || null,
    thumbnailUrl:
      item.snippet?.thumbnails?.medium?.url ||
      item.snippet?.thumbnails?.default?.url ||
      null,
    publishedAt: item.snippet?.publishedAt || null,
  };
}

/** videos.update for metadata-only fixes (quota cost 50). Never re-uploads. */
export async function updateVideoMetadata(
  accessToken: string,
  videoId: string,
  metadata: YoutubeVideoMetadata,
  fetchImpl: YoutubeFetchImpl = defaultFetch
): Promise<void> {
  const res = await fetchImpl(`${YOUTUBE_API_BASE}/videos?part=snippet,status`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify({ id: videoId, ...buildVideoResource(metadata) }),
  });
  if (!res.ok) throw await toYoutubeError(res, 'YOUTUBE_METADATA_UPDATE_FAILED');
}

/** thumbnails.set (quota cost 50). 403 = channel not eligible. */
export async function setVideoThumbnail(
  accessToken: string,
  videoId: string,
  imageBytes: Uint8Array,
  mimeType: string,
  fetchImpl: YoutubeFetchImpl = defaultFetch
): Promise<string | null> {
  const form = new FormData();
  form.append(
    'media',
    new Blob([imageBytes as unknown as BlobPart], { type: mimeType }),
    'thumbnail'
  );
  const res = await fetchImpl(
    `${YOUTUBE_UPLOAD_BASE}/thumbnails/set?videoId=${encodeURIComponent(videoId)}`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      body: form,
    }
  );
  if (!res.ok) {
    const err = await toYoutubeError(res, 'YOUTUBE_THUMBNAIL_FAILED');
    if (err.status === 403) {
      throw new YoutubeError(
        'YOUTUBE_THUMBNAIL_INELIGIBLE',
        'This channel is not eligible for custom thumbnails (phone verification required).',
        { status: 403, retriable: false }
      );
    }
    throw err;
  }
  const data = (await res.json()) as {
    items?: Array<{ default?: { url?: string } }>;
  };
  return data.items?.[0]?.default?.url || null;
}

/** Exponential backoff with jitter per the official sample (seconds). */
export function computeBackoffDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.min(10, Math.floor(attempt)));
  const maxSleepMs = Math.pow(2, safeAttempt) * 1000;
  return Math.min(60000, Math.floor(Math.random() * maxSleepMs));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isRetriableYoutubeError(err: unknown): boolean {
  return err instanceof YoutubeError && err.retriable === true;
}

export function toPublicYoutubeError(err: unknown): {
  errorCode: string;
  error: string;
  status: number;
  retriable: boolean;
} {
  if (err instanceof YoutubeError) {
    return {
      errorCode: err.code,
      error: err.message,
      status: err.status,
      retriable: err.retriable,
    };
  }
  return {
    errorCode: 'YOUTUBE_INTERNAL_ERROR',
    error: 'YouTube request failed. Please try again.',
    status: 500,
    retriable: false,
  };
}
