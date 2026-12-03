import { apiFetch } from './apiClient';
import type { YoutubeApiError, YoutubeUpload } from '../types/youtube';

export class YoutubePumpError extends Error {
  code?: string;
  retriable: boolean;

  constructor(message: string, options?: { code?: string; retriable?: boolean }) {
    super(message);
    this.name = 'YoutubePumpError';
    this.code = options?.code;
    this.retriable = options?.retriable ?? false;
  }
}

export interface ParsedYoutubeError {
  message: string;
  code?: string;
  retriable: boolean;
  receivedBytes?: number;
  retryFromByte?: number;
}

export async function parseYoutubeErrorResponse(
  res: Response,
  fallback: string
): Promise<ParsedYoutubeError> {
  let data: YoutubeApiError | null = null;
  try {
    data = (await res.json()) as YoutubeApiError;
  } catch {
    data = null;
  }
  return {
    message: data?.error || fallback,
    code: data?.errorCode,
    retriable: data?.retriable ?? [502, 503, 504].includes(res.status),
    receivedBytes: data?.receivedBytes,
    retryFromByte: data?.retryFromByte,
  };
}

function pumpDelayMs(attempt: number): number {
  const capped = Math.min(4, Math.max(0, attempt));
  return Math.min(8000, 500 * Math.pow(2, capped) + Math.floor(Math.random() * 250));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface PumpOptions {
  uploadId: string;
  file: Blob;
  startByte: number;
  chunkSize: number;
  onProgress: (receivedBytes: number, totalBytes: number) => void;
  isCancelled: () => boolean;
  isPaused: () => boolean;
}

export interface PumpResult {
  upload: YoutubeUpload;
}

/**
 * Drive the resumable chunk protocol for one upload: sequential
 * Content-Range PUTs through the backend proxy with offset-recovery
 * (409 OFFSET_MISMATCH → seek), session-renewal restart (409
 * SESSION_EXPIRED → byte 0), and bounded backoff on transient failures.
 * Throws YoutubePumpError on permanent failure or cancellation.
 */
export async function pumpUploadChunks(options: PumpOptions): Promise<PumpResult> {
  const { uploadId, file, chunkSize, onProgress, isCancelled, isPaused } = options;
  const totalBytes = file.size;
  let offset = Math.max(0, Math.min(options.startByte, totalBytes));
  let attempts = 0;
  onProgress(offset, totalBytes);

  while (offset < totalBytes) {
    if (isCancelled()) {
      throw new YoutubePumpError('Upload cancelled.', { code: 'CLIENT_CANCELLED' });
    }
    while (isPaused() && !isCancelled()) {
      await sleep(250);
    }
    if (isCancelled()) {
      throw new YoutubePumpError('Upload cancelled.', { code: 'CLIENT_CANCELLED' });
    }

    const end = Math.min(totalBytes, offset + chunkSize);
    const slice = file.slice(offset, end);
    let res: Response;
    try {
      res = await apiFetch(
        `/api/youtube/uploads/${encodeURIComponent(uploadId)}/chunks?offset=${offset}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          credentials: 'include',
          body: slice,
        }
      );
    } catch {
      if (attempts >= 4) {
        throw new YoutubePumpError('Network error while uploading. Check your connection and resume.', {
          code: 'CLIENT_NETWORK_ERROR',
          retriable: true,
        });
      }
      await sleep(pumpDelayMs(attempts));
      attempts += 1;
      continue;
    }

    if (res.ok) {
      const data = (await res.json()) as {
        success?: boolean;
        done?: boolean;
        receivedBytes?: number;
        upload?: YoutubeUpload;
      };
      offset = typeof data.receivedBytes === 'number' ? data.receivedBytes : end;
      attempts = 0;
      onProgress(offset, totalBytes);
      if (data.done) {
        if (!data.upload) {
          throw new YoutubePumpError('Upload finished but the server returned no state.', {
            code: 'CLIENT_PROTOCOL_ERROR',
          });
        }
        return { upload: data.upload };
      }
      continue;
    }

    const parsed = await parseYoutubeErrorResponse(res, 'Chunk upload failed.');
    if (res.status === 409 && parsed.code === 'YOUTUBE_OFFSET_MISMATCH' && typeof parsed.receivedBytes === 'number') {
      offset = parsed.receivedBytes;
      attempts = 0;
      onProgress(offset, totalBytes);
      continue;
    }
    if (res.status === 409 && parsed.code === 'YOUTUBE_SESSION_EXPIRED') {
      offset = typeof parsed.retryFromByte === 'number' ? parsed.retryFromByte : 0;
      attempts = 0;
      onProgress(offset, totalBytes);
      continue;
    }
    if (parsed.retriable && attempts < 4) {
      await sleep(pumpDelayMs(attempts));
      attempts += 1;
      continue;
    }
    throw new YoutubePumpError(parsed.message, { code: parsed.code, retriable: parsed.retriable });
  }

  // Zero-byte guard (server rejects empty files, but never loop forever).
  throw new YoutubePumpError('Nothing to upload: the file is empty.', { code: 'CLIENT_EMPTY_FILE' });
}

export interface VideoProbeResult {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
}

/** Probe duration + dimensions via a <video> element. Never throws. */
export function probeVideoFile(file: Blob): Promise<VideoProbeResult> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    const done = (result: VideoProbeResult) => {
      URL.revokeObjectURL(url);
      resolve(result);
    };
    const timer = window.setTimeout(
      () => done({ durationSeconds: null, width: null, height: null }),
      10000
    );
    video.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const duration = Number.isFinite(video.duration) ? video.duration : null;
      const width = video.videoWidth > 0 ? video.videoWidth : null;
      const height = video.videoHeight > 0 ? video.videoHeight : null;
      done({ durationSeconds: duration, width, height });
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      done({ durationSeconds: null, width: null, height: null });
    };
    video.src = url;
  });
}

export function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromDatetimeLocalValue(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toISOString();
}
