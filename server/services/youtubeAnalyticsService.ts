/**
 * Isolated YouTube Analytics API service (v2 reports.query).
 *
 * Real metrics via the official API with minimum scope
 * yt-analytics.readonly. Every report is cached in youtube_analytics_cache
 * (quota protection: reports are fetched on explicit user request only and
 * served from cache until TTL). No polling, no scheduler involvement.
 */
import { YOUTUBE_ANALYTICS_BASE } from '../config/youtubeEnv.ts';
import {
  toYoutubeError,
  YoutubeError,
  type YoutubeFetchImpl,
} from './youtubeOAuthService.ts';
import {
  getYoutubeAnalyticsCache,
  setYoutubeAnalyticsCache,
  type YoutubeDbClient,
} from '../db/youtubeRepository.ts';

const defaultFetch: YoutubeFetchImpl = (input, init) => fetch(input, init);

/** Channel overview changes slowly — 6h cache. */
export const YOUTUBE_CHANNEL_REPORT_TTL_SECONDS = 6 * 60 * 60;
/** Per-video stats are fresher — 1h cache. */
export const YOUTUBE_VIDEO_REPORT_TTL_SECONDS = 60 * 60;
export const YOUTUBE_ANALYTICS_MAX_RANGE_DAYS = 366;

export const CHANNEL_OVERVIEW_METRICS =
  'views,likes,comments,shares,estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost';

export const VIDEO_METRICS =
  'views,likes,comments,shares,averageViewDuration,estimatedMinutesWatched';

export interface AnalyticsQueryParams {
  startDate: string;
  endDate: string;
  metrics: string;
  dimensions?: string;
  filters?: string;
  sort?: string;
  maxResults?: number;
}

export interface AnalyticsReport {
  rows: Array<Array<string | number>>;
  totals: Record<string, number>;
  cacheHit: boolean;
  fetchedAt: string;
}

export function validateAnalyticsDates(
  startDate: string,
  endDate: string
): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate || '')) {
    return 'startDate must be YYYY-MM-DD.';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate || '')) {
    return 'endDate must be YYYY-MM-DD.';
  }
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    return 'Invalid analytics date range.';
  }
  if (startMs > endMs) {
    return 'startDate must be on or before endDate.';
  }
  const todayMs = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
  if (endMs > todayMs) {
    return 'endDate cannot be in the future.';
  }
  const rangeDays = Math.round((endMs - startMs) / 86400000) + 1;
  if (rangeDays > YOUTUBE_ANALYTICS_MAX_RANGE_DAYS) {
    return `Analytics range cannot exceed ${YOUTUBE_ANALYTICS_MAX_RANGE_DAYS} days.`;
  }
  return null;
}

function buildCacheKey(prefix: string, params: AnalyticsQueryParams): string {
  return [
    prefix,
    params.startDate,
    params.endDate,
    params.metrics,
    params.dimensions || '',
    params.filters || '',
    params.sort || '',
    String(params.maxResults || ''),
  ].join('|');
}

function toReportTotals(
  data: { columnHeaders?: Array<{ name?: string }>; rows?: Array<Array<string | number>> }
): Record<string, number> {
  const totals: Record<string, number> = {};
  const headers = data.columnHeaders || [];
  const metricIndexes: number[] = [];
  headers.forEach((h, i) => {
    if (h?.name && !['day', 'video', 'channel'].includes(h.name)) {
      metricIndexes.push(i);
      totals[h.name] = 0;
    }
  });
  for (const row of data.rows || []) {
    for (const i of metricIndexes) {
      const name = headers[i]?.name;
      const value = row?.[i];
      if (name && typeof value === 'number') totals[name] += value;
    }
  }
  return totals;
}

async function queryReports(
  accessToken: string,
  params: AnalyticsQueryParams,
  fetchImpl: YoutubeFetchImpl
): Promise<{ columnHeaders?: Array<{ name?: string }>; rows?: Array<Array<string | number>> }> {
  const search = new URLSearchParams({
    ids: 'channel==MINE',
    startDate: params.startDate,
    endDate: params.endDate,
    metrics: params.metrics,
  });
  if (params.dimensions) search.set('dimensions', params.dimensions);
  if (params.filters) search.set('filters', params.filters);
  if (params.sort) search.set('sort', params.sort);
  if (params.maxResults) search.set('maxResults', String(params.maxResults));
  const res = await fetchImpl(
    `${YOUTUBE_ANALYTICS_BASE}/reports?${search.toString()}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) throw await toYoutubeError(res, 'YOUTUBE_ANALYTICS_FAILED');
  return (await res.json()) as {
    columnHeaders?: Array<{ name?: string }>;
    rows?: Array<Array<string | number>>;
  };
}

/**
 * Channel overview report (daily rows). Cached 6h. Returns cacheHit so the
 * UI can show when data was fetched.
 */
export async function getChannelOverviewReport(
  workspaceId: string,
  accountId: string,
  accessToken: string,
  startDate: string,
  endDate: string,
  options?: { db?: YoutubeDbClient; fetchImpl?: YoutubeFetchImpl }
): Promise<AnalyticsReport> {
  const dateError = validateAnalyticsDates(startDate, endDate);
  if (dateError) {
    throw new YoutubeError('YOUTUBE_ANALYTICS_INVALID_RANGE', dateError, {
      status: 400,
      retriable: false,
    });
  }
  const db = options?.db;
  const fetchImpl = options?.fetchImpl || defaultFetch;
  const params: AnalyticsQueryParams = {
    startDate,
    endDate,
    metrics: CHANNEL_OVERVIEW_METRICS,
    dimensions: 'day',
    sort: 'day',
  };
  const cacheKey = buildCacheKey('channel-overview', params);
  const cached = await getYoutubeAnalyticsCache(workspaceId, accountId, cacheKey, db);
  if (cached) {
    const payload = JSON.parse(cached.payload_json) as {
      rows: Array<Array<string | number>>;
      totals: Record<string, number>;
      fetchedAt: string;
    };
    return { ...payload, cacheHit: true };
  }
  const data = await queryReports(accessToken, params, fetchImpl);
  const report: AnalyticsReport = {
    rows: data.rows || [],
    totals: toReportTotals(data),
    cacheHit: false,
    fetchedAt: new Date().toISOString(),
  };
  await setYoutubeAnalyticsCache(
    workspaceId,
    accountId,
    'channel-overview',
    cacheKey,
    JSON.stringify({ rows: report.rows, totals: report.totals, fetchedAt: report.fetchedAt }),
    YOUTUBE_CHANNEL_REPORT_TTL_SECONDS,
    db
  );
  return report;
}

/**
 * Per-video report for explicit video IDs (our published Shorts). Cached 1h.
 * Video IDs are validated to the 11-char YouTube alphabet before sending.
 */
export async function getVideoReport(
  workspaceId: string,
  accountId: string,
  accessToken: string,
  videoIds: string[],
  startDate: string,
  endDate: string,
  options?: { db?: YoutubeDbClient; fetchImpl?: YoutubeFetchImpl }
): Promise<AnalyticsReport> {
  const dateError = validateAnalyticsDates(startDate, endDate);
  if (dateError) {
    throw new YoutubeError('YOUTUBE_ANALYTICS_INVALID_RANGE', dateError, {
      status: 400,
      retriable: false,
    });
  }
  const clean = [...new Set(videoIds)].filter((id) =>
    /^[A-Za-z0-9_-]{11}$/.test(id)
  );
  if (clean.length === 0) {
    throw new YoutubeError(
      'YOUTUBE_ANALYTICS_NO_VIDEOS',
      'No valid YouTube video IDs were provided.',
      { status: 400, retriable: false }
    );
  }
  if (clean.length > 50) {
    throw new YoutubeError(
      'YOUTUBE_ANALYTICS_TOO_MANY_VIDEOS',
      'Analytics supports at most 50 videos per request.',
      { status: 400, retriable: false }
    );
  }
  const db = options?.db;
  const fetchImpl = options?.fetchImpl || defaultFetch;
  const params: AnalyticsQueryParams = {
    startDate,
    endDate,
    metrics: VIDEO_METRICS,
    dimensions: 'video',
    filters: `video==${clean.join(',')}`,
    sort: '-views',
    maxResults: 50,
  };
  const cacheKey = buildCacheKey('video-report', params);
  const cached = await getYoutubeAnalyticsCache(workspaceId, accountId, cacheKey, db);
  if (cached) {
    const payload = JSON.parse(cached.payload_json) as {
      rows: Array<Array<string | number>>;
      totals: Record<string, number>;
      fetchedAt: string;
    };
    return { ...payload, cacheHit: true };
  }
  const data = await queryReports(accessToken, params, fetchImpl);
  const report: AnalyticsReport = {
    rows: data.rows || [],
    totals: toReportTotals(data),
    cacheHit: false,
    fetchedAt: new Date().toISOString(),
  };
  await setYoutubeAnalyticsCache(
    workspaceId,
    accountId,
    'video-report',
    cacheKey,
    JSON.stringify({ rows: report.rows, totals: report.totals, fetchedAt: report.fetchedAt }),
    YOUTUBE_VIDEO_REPORT_TTL_SECONDS,
    db
  );
  return report;
}
