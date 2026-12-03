import type { NavSection } from './workspace';

/** Standalone YouTube section id (kept out of protected NavSection). */
export type YoutubeSection = 'youtube-shorts';

/** App-wide navigation section: existing studio sections + YouTube. */
export type AppSection = NavSection | YoutubeSection;

export interface YoutubeCategoryOption {
  id: string;
  label: string;
}

export interface YoutubeStatusInfo {
  configured: boolean;
  missing: string[];
  dbOk: boolean;
  accountsConnected: number;
  chunkSizeBytes: number;
  categories: YoutubeCategoryOption[];
}

export type YoutubeConnectionStatus =
  | 'connected'
  | 'expired'
  | 'revoked'
  | 'error';

export interface YoutubeAccount {
  id: string;
  channelId: string;
  channelTitle: string;
  channelThumbnail: string;
  scopes: string[];
  connectionStatus: string;
  lastError: string | null;
  connectedAt: string;
  updatedAt: string;
}

export type YoutubeUploadStatus =
  | 'draft'
  | 'queued'
  | 'uploading'
  | 'paused'
  | 'uploaded'
  | 'processing'
  | 'scheduled'
  | 'published'
  | 'failed'
  | 'cancelled';

export interface YoutubeUpload {
  id: string;
  accountId: string | null;
  channelId: string;
  channelTitle: string;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacyStatus: string;
  publishAt: string | null;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number | null;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  bytesReceived: number;
  youtubeVideoId: string | null;
  youtubeUrl: string | null;
  thumbnailUrl: string | null;
  status: YoutubeUploadStatus;
  processingStatus: string | null;
  attemptCount: number;
  errorCode: string | null;
  errorMessage: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface YoutubeAnalyticsReport {
  rows: Array<Array<string | number>>;
  totals: Record<string, number>;
  cacheHit: boolean;
  fetchedAt: string;
}

export interface YoutubeApiError {
  success: false;
  errorCode?: string;
  error?: string;
  retriable?: boolean;
  receivedBytes?: number;
  retryFromByte?: number;
}
