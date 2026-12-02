/**
 * Workspace Stats regression suite (rebuild Phase 15).
 *
 * Covers the pure local-only analytics helpers in src/utils/stats.ts that
 * power the Dashboard "Publishing Insights" module. Fully deterministic:
 * every time-dependent helper receives an injected `now`, no network, no DB,
 * no Meta API access.
 */
import assert from 'node:assert/strict';
import type {
  DraftPost,
  PublishingJobDTO,
} from '../../src/types/workspace.ts';
import {
  buildWeeklyPublishSeries,
  computeBestPublishHours,
  computeWorkspaceStats,
  formatCompactNumber,
  formatRelativeTime,
  formatUtcHourLabel,
} from '../../src/utils/stats.ts';

// Fixed reference Monday: 2026-11-30T12:00:00Z (a Monday).
const NOW_MS = Date.parse('2026-11-30T12:00:00.000Z');

function makeJob(overrides: Partial<PublishingJobDTO> = {}): PublishingJobDTO {
  return {
    id: `job-${Math.random().toString(36).slice(2)}`,
    workspaceId: 'wks-test',
    draftId: null,
    platform: 'instagram',
    status: 'published',
    publishMode: 'immediate',
    scheduledFor: null,
    timezone: 'UTC',
    title: 'Test post',
    caption: 'hello',
    firstComment: '',
    mediaKind: 'video',
    mediaName: 'clip.mp4',
    mediaMimeType: 'video/mp4',
    mediaSizeBytes: 1024,
    mediaStorageUrl: 'https://example.invalid/clip.mp4',
    mediaProvider: 'local_dev_fallback',
    isPermanentCloud: false,
    attemptCount: 1,
    maxAttempts: 3,
    nextRetryAt: null,
    externalContainerId: null,
    containerStatusCode: null,
    externalPostId: null,
    publishedUrl: null,
    firstCommentId: null,
    errorCode: null,
    errorMessage: null,
    retryEligible: false,
    publishedAt: null,
    createdAt: new Date(NOW_MS).toISOString(),
    updatedAt: new Date(NOW_MS).toISOString(),
    ...overrides,
  };
}

function makeDraft(overrides: Partial<DraftPost> = {}): DraftPost {
  return {
    id: `draft-${Math.random().toString(36).slice(2)}`,
    title: 'Draft',
    internalNotes: '',
    caption: '',
    firstComment: '',
    platforms: ['instagram'],
    publishMode: 'immediate',
    scheduledDate: '',
    scheduledTime: '',
    mediaMeta: null,
    updatedAt: new Date(NOW_MS).toISOString(),
    status: 'draft',
    ...overrides,
  };
}

async function runWorkspaceStatsTests() {
  console.log('🧪 WORKSPACE STATS: local-only analytics helpers\n');

  // S1: summary counts + success rate + platform split.
  {
    const drafts = [
      makeDraft({ status: 'published' }),
      makeDraft({ status: 'published' }),
      makeDraft({ status: 'scheduled', publishMode: 'scheduled', scheduledDate: '2026-12-05' }),
      makeDraft({ status: 'draft' }),
    ];
    const jobs = [
      makeJob({ platform: 'instagram', status: 'published', mediaKind: 'video', publishedAt: '2026-11-29T10:00:00.000Z' }),
      makeJob({ platform: 'instagram', status: 'failed', mediaKind: 'image' }),
      makeJob({ platform: 'facebook', status: 'published', mediaKind: 'video', publishedAt: '2026-10-01T10:00:00.000Z' }),
      makeJob({ platform: 'facebook', status: 'scheduled', mediaKind: 'video' }),
      makeJob({ platform: 'facebook', status: 'pending', mediaKind: 'image' }),
    ];
    const stats = computeWorkspaceStats(drafts, jobs, NOW_MS);
    assert.equal(stats.totalDrafts, 4);
    assert.equal(stats.scheduledCount, 1);
    assert.equal(stats.publishedPosts, 2);
    assert.equal(stats.publishedDispatches, 2);
    assert.equal(stats.failedDispatches, 1);
    assert.equal(stats.overallSuccessRate, 66.7);
    assert.equal(stats.activeJobs, 2);
    assert.equal(stats.last30DaysPublished, 1);
    assert.equal(stats.videoShare, 60);
    const ig = stats.byPlatform.find((p) => p.platform === 'instagram')!;
    const fb = stats.byPlatform.find((p) => p.platform === 'facebook')!;
    assert.deepEqual(
      { published: ig.published, failed: ig.failed, successRate: ig.successRate },
      { published: 1, failed: 1, successRate: 50 }
    );
    assert.deepEqual(
      { published: fb.published, failed: fb.failed, scheduled: fb.scheduled, pending: fb.pending, successRate: fb.successRate },
      { published: 1, failed: 0, scheduled: 1, pending: 1, successRate: 100 }
    );
    console.log('✓ S1 passed: summary counts, success rates, platform split');
  }

  // S2: empty inputs yield nulls, never NaN.
  {
    const stats = computeWorkspaceStats([], [], NOW_MS);
    assert.equal(stats.totalDrafts, 0);
    assert.equal(stats.overallSuccessRate, null);
    assert.equal(stats.videoShare, null);
    assert.equal(stats.byPlatform[0].successRate, null);
    console.log('✓ S2 passed: empty inputs yield safe nulls');
  }

  // S3: weekly series buckets by UTC Monday; out-of-range + invalid ignored.
  {
    const jobs = [
      makeJob({ status: 'published', publishedAt: '2026-11-30T08:00:00.000Z' }), // current week
      makeJob({ status: 'failed', publishedAt: null, scheduledFor: null, updatedAt: '2026-11-24T08:00:00.000Z', createdAt: '2026-11-24T08:00:00.000Z' }), // prior week
      makeJob({ status: 'scheduled', publishedAt: null, scheduledFor: '2026-11-17T08:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', createdAt: '2026-11-01T00:00:00.000Z' }), // 2 weeks ago
      makeJob({ status: 'published', publishedAt: '2025-01-01T00:00:00.000Z' }), // out of range
      makeJob({ status: 'published', publishedAt: 'not-a-date', updatedAt: 'also-bad', createdAt: 'still-bad' }), // invalid
    ];
    const series = buildWeeklyPublishSeries(jobs, 4, NOW_MS);
    assert.equal(series.length, 4);
    assert.deepEqual(
      series.map((b) => b.weekStart),
      ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30']
    );
    assert.deepEqual(
      series.map((b) => [b.published, b.failed, b.scheduled]),
      [
        [0, 0, 0],
        [0, 0, 1],
        [0, 1, 0],
        [1, 0, 0],
      ]
    );
    // Week clamp: 0 -> 1 bucket, 99 -> 52 buckets.
    assert.equal(buildWeeklyPublishSeries([], 0, NOW_MS).length, 1);
    assert.equal(buildWeeklyPublishSeries([], 99, NOW_MS).length, 52);
    console.log('✓ S3 passed: weekly bucketing, range clamp, invalid-date tolerance');
  }

  // S4: best publish hours from own history.
  {
    const jobs = [
      makeJob({ status: 'published', publishedAt: '2026-11-20T09:10:00.000Z' }),
      makeJob({ status: 'published', publishedAt: '2026-11-21T09:40:00.000Z' }),
      makeJob({ status: 'published', publishedAt: '2026-11-22T18:05:00.000Z' }),
      makeJob({ status: 'published', publishedAt: '2026-11-23T18:55:00.000Z' }),
      makeJob({ status: 'published', publishedAt: '2026-11-24T18:15:00.000Z' }),
      makeJob({ status: 'failed', publishedAt: '2026-11-24T03:00:00.000Z' }),
    ];
    assert.deepEqual(computeBestPublishHours(jobs), [9, 18]);
    assert.deepEqual(computeBestPublishHours(jobs.slice(0, 2)), []);
    assert.deepEqual(computeBestPublishHours([]), []);
    console.log('✓ S4 passed: best-hour hints with minimum-history gate');
  }

  // S5: relative time (past + future + invalid).
  {
    assert.equal(formatRelativeTime(new Date(NOW_MS - 2000).toISOString(), NOW_MS), 'just now');
    assert.equal(formatRelativeTime(new Date(NOW_MS - 90 * 1000).toISOString(), NOW_MS), '1m ago');
    assert.equal(formatRelativeTime(new Date(NOW_MS - 3 * 3600 * 1000).toISOString(), NOW_MS), '3h ago');
    assert.equal(formatRelativeTime(new Date(NOW_MS - 9 * 86400 * 1000).toISOString(), NOW_MS), '9d ago');
    assert.equal(formatRelativeTime(new Date(NOW_MS + 2 * 86400 * 1000).toISOString(), NOW_MS), 'in 2d');
    assert.equal(formatRelativeTime(new Date(NOW_MS + 5 * 3600 * 1000).toISOString(), NOW_MS), 'in 5h');
    assert.equal(formatRelativeTime('garbage', NOW_MS), '—');
    assert.equal(formatRelativeTime(null, NOW_MS), '—');
    assert.equal(formatRelativeTime(undefined, NOW_MS), '—');
    console.log('✓ S5 passed: relative time past/future/invalid');
  }

  // S6: compact numbers + UTC hour labels.
  {
    assert.equal(formatCompactNumber(0), '0');
    assert.equal(formatCompactNumber(999), '999');
    assert.equal(formatCompactNumber(1500), '1.5K');
    assert.equal(formatCompactNumber(2500000), '2.5M');
    assert.equal(formatCompactNumber(3000000000), '3B');
    assert.equal(formatCompactNumber(Number.NaN), '0');
    assert.equal(formatUtcHourLabel(0), '12 AM UTC');
    assert.equal(formatUtcHourLabel(9), '9 AM UTC');
    assert.equal(formatUtcHourLabel(12), '12 PM UTC');
    assert.equal(formatUtcHourLabel(18), '6 PM UTC');
    assert.equal(formatUtcHourLabel(24), '12 AM UTC');
    console.log('✓ S6 passed: compact numbers + hour labels');
  }

  console.log('\n✅ ALL WORKSPACE STATS TESTS PASSED!\n');
}

runWorkspaceStatsTests().catch((err) => {
  console.error('\n❌ WORKSPACE STATS TESTS FAILED:', err);
  process.exit(1);
});
