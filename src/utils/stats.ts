/**
 * Local-only workspace statistics.
 *
 * Every helper in this module is pure and derives insight exclusively from
 * data the studio already holds (drafts + publishing jobs). No Meta Graph API
 * calls, no network access, no new backend endpoints — safe under the frozen
 * Meta implementation.
 */
import type {
  DraftPost,
  MediaKind,
  PlatformId,
  PublishingJobDTO,
} from '../types/workspace';

export interface PlatformBreakdown {
  platform: PlatformId;
  published: number;
  failed: number;
  scheduled: number;
  pending: number;
  successRate: number | null;
}

export interface WorkspaceStatsSummary {
  totalDrafts: number;
  scheduledCount: number;
  publishedPosts: number;
  publishedDispatches: number;
  failedDispatches: number;
  overallSuccessRate: number | null;
  activeJobs: number;
  byPlatform: PlatformBreakdown[];
  videoShare: number | null;
  last30DaysPublished: number;
}

export interface WeeklyBucket {
  /** ISO date (YYYY-MM-DD) of the bucket's Monday in UTC. */
  weekStart: string;
  published: number;
  failed: number;
  scheduled: number;
}

function startOfUtcDay(timestampMs: number): number {
  const d = new Date(timestampMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function startOfUtcMonday(timestampMs: number): number {
  const dayStart = startOfUtcDay(timestampMs);
  // getUTCDay: 0=Sunday..6=Saturday; Monday-start offset:
  const dow = new Date(dayStart).getUTCDay();
  const daysSinceMonday = (dow + 6) % 7;
  return dayStart - daysSinceMonday * 24 * 60 * 60 * 1000;
}

function toIsoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function parseTimeMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function successRate(published: number, failed: number): number | null {
  const total = published + failed;
  if (total === 0) return null;
  return Math.round((published / total) * 1000) / 10;
}

export function computeWorkspaceStats(
  drafts: DraftPost[],
  jobs: PublishingJobDTO[],
  nowMs: number = Date.now()
): WorkspaceStatsSummary {
  const scheduledCount = drafts.filter(
    (d) => d.status === 'scheduled' || (d.publishMode === 'scheduled' && d.scheduledDate)
  ).length;
  const publishedPosts = drafts.filter((d) => d.status === 'published').length;

  const publishedDispatches = jobs.filter((j) => j.status === 'published').length;
  const failedDispatches = jobs.filter((j) => j.status === 'failed').length;
  const activeJobs = jobs.filter(
    (j) => j.status === 'pending' || j.status === 'processing' || j.status === 'scheduled'
  ).length;

  const thirtyDaysAgo = nowMs - 30 * 24 * 60 * 60 * 1000;
  const last30DaysPublished = jobs.filter((j) => {
    if (j.status !== 'published') return false;
    const at = parseTimeMs(j.publishedAt) ?? parseTimeMs(j.updatedAt) ?? parseTimeMs(j.createdAt);
    return at !== null && at >= thirtyDaysAgo;
  }).length;

  const byPlatform: PlatformBreakdown[] = (['instagram', 'facebook'] as PlatformId[]).map(
    (platform) => {
      const scoped = jobs.filter((j) => j.platform === platform);
      const published = scoped.filter((j) => j.status === 'published').length;
      const failed = scoped.filter((j) => j.status === 'failed').length;
      const scheduled = scoped.filter((j) => j.status === 'scheduled').length;
      const pending = scoped.filter(
        (j) => j.status === 'pending' || j.status === 'processing'
      ).length;
      return { platform, published, failed, scheduled, pending, successRate: successRate(published, failed) };
    }
  );

  const withKind = jobs.filter((j) => j.mediaKind === 'video' || j.mediaKind === 'image');
  const videoCount = withKind.filter((j) => j.mediaKind === ('video' as MediaKind)).length;
  const videoShare =
    withKind.length === 0 ? null : Math.round((videoCount / withKind.length) * 1000) / 10;

  return {
    totalDrafts: drafts.length,
    scheduledCount,
    publishedPosts,
    publishedDispatches,
    failedDispatches,
    overallSuccessRate: successRate(publishedDispatches, failedDispatches),
    activeJobs,
    byPlatform,
    videoShare,
    last30DaysPublished,
  };
}

export function buildWeeklyPublishSeries(
  jobs: PublishingJobDTO[],
  weeks: number = 12,
  nowMs: number = Date.now()
): WeeklyBucket[] {
  const safeWeeks = Math.max(1, Math.min(52, Math.floor(weeks)));
  const currentMonday = startOfUtcMonday(nowMs);
  const buckets: WeeklyBucket[] = Array.from({ length: safeWeeks }, (_, i) => {
    const monday = currentMonday - (safeWeeks - 1 - i) * 7 * 24 * 60 * 60 * 1000;
    return { weekStart: toIsoDate(monday), published: 0, failed: 0, scheduled: 0 };
  });

  for (const job of jobs) {
    const at =
      parseTimeMs(job.publishedAt) ??
      parseTimeMs(job.scheduledFor) ??
      parseTimeMs(job.updatedAt) ??
      parseTimeMs(job.createdAt);
    if (at === null) continue;
    const monday = startOfUtcMonday(at);
    const idx = buckets.findIndex((b) => b.weekStart === toIsoDate(monday));
    if (idx < 0) continue;
    if (job.status === 'published') buckets[idx].published += 1;
    else if (job.status === 'failed') buckets[idx].failed += 1;
    else if (job.status === 'scheduled') buckets[idx].scheduled += 1;
  }

  return buckets;
}

/**
 * Suggests up to 3 UTC hours (0-23) with the most successful publishes,
 * derived only from this workspace's own history. Returns an empty array
 * when fewer than 3 successful publishes exist.
 */
export function computeBestPublishHours(jobs: PublishingJobDTO[]): number[] {
  const histogram = new Array<number>(24).fill(0);
  let total = 0;
  for (const job of jobs) {
    if (job.status !== 'published') continue;
    const at = parseTimeMs(job.publishedAt) ?? parseTimeMs(job.updatedAt);
    if (at === null) continue;
    histogram[new Date(at).getUTCHours()] += 1;
    total += 1;
  }
  if (total < 3) return [];
  return histogram
    .map((count, hour) => ({ count, hour }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count || a.hour - b.hour)
    .slice(0, 3)
    .map((entry) => entry.hour)
    .sort((a, b) => a - b);
}

const RELATIVE_DIVISORS: Array<{ limit: number; divisor: number; unit: string }> = [
  { limit: 60, divisor: 1, unit: 's' },
  { limit: 3600, divisor: 60, unit: 'm' },
  { limit: 86400, divisor: 3600, unit: 'h' },
  { limit: 86400 * 30, divisor: 86400, unit: 'd' },
  { limit: 86400 * 365, divisor: 86400 * 30, unit: 'mo' },
  { limit: Number.POSITIVE_INFINITY, divisor: 86400 * 365, unit: 'y' },
];

export function formatRelativeTime(
  isoValue: string | null | undefined,
  nowMs: number = Date.now()
): string {
  const at = parseTimeMs(isoValue);
  if (at === null) return '—';
  const diffSeconds = Math.floor((nowMs - at) / 1000);
  if (Math.abs(diffSeconds) < 5) return 'just now';
  const future = diffSeconds < 0;
  const abs = Math.abs(diffSeconds);
  for (const { limit, divisor, unit } of RELATIVE_DIVISORS) {
    if (abs < limit) {
      const value = Math.max(1, Math.floor(abs / divisor));
      return future ? `in ${value}${unit}` : `${value}${unit} ago`;
    }
  }
  return '—';
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  if (abs < 1000) return String(Math.round(value));
  const units = [
    { limit: 1_000_000_000, suffix: 'B' },
    { limit: 1_000_000, suffix: 'M' },
    { limit: 1_000, suffix: 'K' },
  ];
  for (const { limit, suffix } of units) {
    if (abs >= limit) {
      const scaled = value / limit;
      const rounded = scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10;
      return `${rounded}${suffix}`;
    }
  }
  return String(Math.round(value));
}

export function formatUtcHourLabel(hour: number): string {
  const h = ((Math.round(hour) % 24) + 24) % 24;
  const suffix = h < 12 ? 'AM' : 'PM';
  const twelve = h % 12 === 0 ? 12 : h % 12;
  return `${twelve} ${suffix} UTC`;
}
