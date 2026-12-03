/**
 * YouTube Analytics suite (Phase 10).
 *
 * Covers date validation, channel-overview + per-video reports, cache-hit
 * quota protection, video-ID sanitization, and API error surfacing. Fake
 * DB + mocked Analytics API — no live calls. Deterministic.
 */
import assert from 'node:assert/strict';
import {
  getChannelOverviewReport,
  getVideoReport,
  validateAnalyticsDates,
  YOUTUBE_CHANNEL_REPORT_TTL_SECONDS,
  YOUTUBE_VIDEO_REPORT_TTL_SECONDS,
} from '../services/youtubeAnalyticsService.ts';
import { YoutubeError } from '../services/youtubeOAuthService.ts';
import {
  createFakeYoutubeDb,
  createMockFetch,
  googleErrorResponse,
  jsonResponse,
} from './youtubeTestUtils.ts';

function utcDay(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}

async function runYoutubeAnalyticsTests(): Promise<void> {
  const START = utcDay(-6);
  const END = utcDay(0);

  // N1: date validation rejects malformed/future/inverted/oversized ranges.
  {
    assert.ok(validateAnalyticsDates('2026-11-01', '2026-11-30') === null);
    assert.ok((validateAnalyticsDates('11/01/2026', END) || '').includes('YYYY-MM-DD'));
    assert.ok((validateAnalyticsDates(END, START) || '').includes('on or before'));
    assert.ok((validateAnalyticsDates(START, utcDay(1)) || '').includes('future'));
    assert.ok((validateAnalyticsDates(utcDay(-400), END) || '').includes('366'));
    console.log('✓ N1 passed: date validation');
  }

  // N2: channel overview queries the documented shape and caches 6h.
  {
    const db = createFakeYoutubeDb();
    const fetchImpl = createMockFetch((url) => {
      const u = new URL(url);
      assert.ok(u.origin + u.pathname === 'https://youtubeanalytics.googleapis.com/v2/reports');
      assert.equal(u.searchParams.get('ids'), 'channel==MINE');
      assert.equal(u.searchParams.get('dimensions'), 'day');
      assert.equal(u.searchParams.get('sort'), 'day');
      assert.ok((u.searchParams.get('metrics') || '').includes('views'));
      return jsonResponse({
        columnHeaders: [{ name: 'day' }, { name: 'views' }, { name: 'likes' }],
        rows: [[START, 100, 5], [END, 50, 2]],
      });
    });
    const first = await getChannelOverviewReport('ws', 'acc-1', 'tok', START, END, { db, fetchImpl });
    assert.equal(first.cacheHit, false);
    assert.deepEqual(first.totals, { views: 150, likes: 7 });
    assert.equal(first.rows.length, 2);
    assert.equal(db.cache.size, 1);
    const cachedRow = [...db.cache.values()][0];
    const ttlMs = Date.parse(cachedRow.expires_at as string) - Date.now();
    assert.ok(ttlMs > (YOUTUBE_CHANNEL_REPORT_TTL_SECONDS - 60) * 1000);

    const second = await getChannelOverviewReport('ws', 'acc-1', 'tok', START, END, { db, fetchImpl });
    assert.equal(second.cacheHit, true);
    assert.deepEqual(second.totals, { views: 150, likes: 7 });
    assert.equal(fetchImpl.calls.length, 1);
    console.log('✓ N2 passed: channel report + cache protection');
  }

  // N3: per-video report filters explicit IDs and caches 1h.
  {
    const db = createFakeYoutubeDb();
    const fetchImpl = createMockFetch((url) => {
      const u = new URL(url);
      assert.equal(u.searchParams.get('dimensions'), 'video');
      assert.equal(u.searchParams.get('filters'), 'video==dQw4w9WgXcQ,V0000000001');
      assert.equal(u.searchParams.get('sort'), '-views');
      return jsonResponse({
        columnHeaders: [{ name: 'video' }, { name: 'views' }],
        rows: [['dQw4w9WgXcQ', 1000], ['V0000000001', 10]],
      });
    });
    const report = await getVideoReport(
      'ws', 'acc-1', 'tok',
      ['dQw4w9WgXcQ', 'V0000000001', 'bad!!', 'dQw4w9WgXcQ'],
      START, END, { db, fetchImpl }
    );
    assert.equal(report.cacheHit, false);
    assert.deepEqual(report.totals, { views: 1010 });
    const cachedRow = [...db.cache.values()][0];
    const ttlMs = Date.parse(cachedRow.expires_at as string) - Date.now();
    assert.ok(ttlMs > (YOUTUBE_VIDEO_REPORT_TTL_SECONDS - 60) * 1000);
    console.log('✓ N3 passed: video report + ID sanitization');
  }

  // N4: empty/invalid/oversized video lists fail with actionable errors.
  {
    const db = createFakeYoutubeDb();
    const fetchImpl = createMockFetch(() => {
      throw new Error('must not call API for invalid lists');
    });
    await assert.rejects(
      getVideoReport('ws', 'acc-1', 'tok', ['nope', '!!'], START, END, { db, fetchImpl }),
      (err: unknown) => {
        assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_ANALYTICS_NO_VIDEOS');
        return true;
      }
    );
    const fiftyOne = Array.from({ length: 51 }, (_, i) => `V${String(i).padStart(10, '0')}`);
    await assert.rejects(
      getVideoReport('ws', 'acc-1', 'tok', fiftyOne, START, END, { db, fetchImpl }),
      (err: unknown) => {
        assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_ANALYTICS_TOO_MANY_VIDEOS');
        return true;
      }
    );
    console.log('✓ N4 passed: video list guards');
  }

  // N5: Analytics API failures (quota/auth) surface without caching.
  {
    const db = createFakeYoutubeDb();
    const quota = createMockFetch(() => googleErrorResponse(403, 'quotaExceeded', 'Analytics quota hit'));
    await assert.rejects(
      getChannelOverviewReport('ws', 'acc-1', 'tok', START, END, { db, fetchImpl: quota }),
      (err: unknown) => {
        assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_QUOTA_EXCEEDED');
        return true;
      }
    );
    assert.equal(db.cache.size, 0);
    console.log('✓ N5 passed: API failure surfacing');
  }

  console.log('\n✅ ALL YOUTUBE ANALYTICS TESTS PASSED!\n');
}

runYoutubeAnalyticsTests().catch((err) => {
  console.error('\n❌ YOUTUBE ANALYTICS TESTS FAILED:', err);
  process.exit(1);
});
