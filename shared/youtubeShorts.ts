/**
 * Canonical YouTube Shorts validation spec — framework-free, shared by the
 * Express backend and the React frontend (imported via relative path from
 * both sides). No Node or DOM dependencies.
 *
 * Sources (verified in Phase 1):
 * - Shorts eligibility: square/vertical video, duration <= 3 min
 *   (post-2024-10-15 rule; support.google.com/youtube/answer/15424877).
 * - Metadata limits: title <= 100 chars, description <= 5000 chars,
 *   tags total <= 500 chars (YouTube Data API documentation).
 * - Scheduled publish (publishAt) only on never-published private videos.
 */

/** 3 minutes — current Shorts eligibility ceiling. */
export const SHORTS_MAX_DURATION_SECONDS = 180;

/**
 * App-side upload cap (Render/proxy + memory reality for the chunk proxy).
 * Application policy, NOT a YouTube rule — YouTube allows far larger files.
 */
export const SHORTS_MAX_FILE_SIZE_BYTES = 512 * 1024 * 1024;

/** Documented YouTube metadata limits. */
export const SHORTS_TITLE_MAX = 100;
export const SHORTS_DESCRIPTION_MAX = 5000;
export const SHORTS_TAGS_TOTAL_MAX = 500;
export const SHORTS_DEFAULT_CATEGORY_ID = '22';

/** App policy: scheduled publish must be >= 5 min in the future. */
export const SHORTS_MIN_SCHEDULE_AHEAD_MS = 5 * 60 * 1000;

/** Containers accepted by the Shorts composer (app policy). */
export const SHORTS_ALLOWED_MIME_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
] as const;

/** Chunk size for the browser→server→YouTube proxy (8 MiB). */
export const SHORTS_CHUNK_SIZE_BYTES = 8 * 1024 * 1024;

export interface YoutubeCategory {
  id: string;
  label: string;
}

/** Documented YouTube video category IDs (subset relevant to Shorts). */
export const YOUTUBE_CATEGORIES: YoutubeCategory[] = [
  { id: '1', label: 'Film & Animation' },
  { id: '2', label: 'Autos & Vehicles' },
  { id: '10', label: 'Music' },
  { id: '15', label: 'Pets & Animals' },
  { id: '17', label: 'Sports' },
  { id: '19', label: 'Travel & Events' },
  { id: '20', label: 'Gaming' },
  { id: '22', label: 'People & Blogs' },
  { id: '23', label: 'Comedy' },
  { id: '24', label: 'Entertainment' },
  { id: '25', label: 'News & Politics' },
  { id: '26', label: 'Howto & Style' },
  { id: '27', label: 'Education' },
  { id: '28', label: 'Science & Technology' },
  { id: '29', label: 'Nonprofits & Activism' },
];

export interface ShortsFileProbe {
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  /** Null when the client could not probe media metadata. */
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
}

export interface ShortsValidation {
  errors: string[];
  warnings: string[];
}

export function emptyValidation(): ShortsValidation {
  return { errors: [], warnings: [] };
}

/**
 * Validate an uploaded file for Shorts eligibility. Hard failures are
 * errors (block upload); un-probeable media produces warnings because
 * YouTube itself remains the source of truth for Shorts classification.
 */
export function validateShortsFile(probe: ShortsFileProbe): ShortsValidation {
  const result = emptyValidation();

  if (!probe.fileName || !probe.fileName.trim()) {
    result.errors.push('A video file is required.');
    return result;
  }
  if (
    !(SHORTS_ALLOWED_MIME_TYPES as readonly string[]).includes(probe.mimeType)
  ) {
    result.errors.push(
      'Unsupported video format. Upload MP4, MOV, or WebM.'
    );
  }
  if (!Number.isFinite(probe.fileSizeBytes) || probe.fileSizeBytes <= 0) {
    result.errors.push('The video file appears to be empty.');
  } else if (probe.fileSizeBytes > SHORTS_MAX_FILE_SIZE_BYTES) {
    result.errors.push(
      `Video exceeds the ${Math.round(
        SHORTS_MAX_FILE_SIZE_BYTES / 1024 / 1024
      )} MB app upload limit.`
    );
  }

  if (probe.durationSeconds === null || probe.durationSeconds === undefined) {
    result.warnings.push(
      'Video duration could not be read. Shorts must be 3 minutes or shorter — YouTube will classify the upload.'
    );
  } else if (!Number.isFinite(probe.durationSeconds) || probe.durationSeconds <= 0) {
    result.errors.push('Video duration could not be determined.');
  } else if (probe.durationSeconds > SHORTS_MAX_DURATION_SECONDS) {
    result.errors.push(
      `Video is ${formatDuration(probe.durationSeconds)} — Shorts must be 3 minutes or shorter.`
    );
  }

  const { width, height } = probe;
  if (width === null || height === null || width === undefined || height === undefined) {
    result.warnings.push(
      'Video dimensions could not be read. Shorts must be vertical or square — YouTube will classify the upload.'
    );
  } else if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    result.errors.push('Video dimensions are invalid.');
  } else if (width > height) {
    result.errors.push(
      'Landscape video detected. Shorts must be vertical or square — rotate or crop to 9:16 or 1:1.'
    );
  }

  return result;
}

export interface ShortsMetadataInput {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacyStatus: string;
  publishAt?: string | null;
  nowMs?: number;
}

export function validateShortsMetadata(input: ShortsMetadataInput): ShortsValidation {
  const result = emptyValidation();
  const nowMs = typeof input.nowMs === 'number' ? input.nowMs : Date.now();

  if (!input.title || !input.title.trim()) {
    result.errors.push('A video title is required.');
  } else if (input.title.length > SHORTS_TITLE_MAX) {
    result.errors.push(
      `Title must be ${SHORTS_TITLE_MAX} characters or fewer (YouTube limit).`
    );
  }
  if ((input.description || '').length > SHORTS_DESCRIPTION_MAX) {
    result.errors.push(
      `Description must be ${SHORTS_DESCRIPTION_MAX} characters or fewer (YouTube limit).`
    );
  }
  if (!Array.isArray(input.tags)) {
    result.errors.push('Tags must be an array.');
  } else if (input.tags.join(',').length > SHORTS_TAGS_TOTAL_MAX) {
    result.errors.push(
      `Tags must total ${SHORTS_TAGS_TOTAL_MAX} characters or fewer (YouTube limit).`
    );
  }
  if (!/^\d+$/.test(input.categoryId || '')) {
    result.errors.push('A valid category is required.');
  } else if (!YOUTUBE_CATEGORIES.some((c) => c.id === input.categoryId)) {
    result.warnings.push('This category is not in the known YouTube list — YouTube will validate it.');
  }
  if (!['public', 'unlisted', 'private'].includes(input.privacyStatus)) {
    result.errors.push('Privacy must be public, unlisted, or private.');
  }
  if (input.publishAt) {
    if (input.privacyStatus !== 'private') {
      result.errors.push(
        'Scheduled publication requires the video to be uploaded as private.'
      );
    } else {
      const at = Date.parse(input.publishAt);
      if (Number.isNaN(at)) {
        result.errors.push('Scheduled time is not a valid date.');
      } else if (at - nowMs < SHORTS_MIN_SCHEDULE_AHEAD_MS) {
        result.errors.push(
          'Scheduled time must be at least 5 minutes in the future.'
        );
      }
    }
  }
  return result;
}

export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return `${m}:${String(rest).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
