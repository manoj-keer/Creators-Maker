/**
 * YouTube Shorts validation suite (Phase 10).
 *
 * Covers the canonical shared spec (shared/youtubeShorts.ts) used by both
 * the Express backend and the React composer, plus constant parity with
 * the server upload service. Fully deterministic: no network, no DB.
 */
import assert from 'node:assert/strict';
import {
  formatBytes,
  formatDuration,
  SHORTS_CHUNK_SIZE_BYTES,
  SHORTS_DEFAULT_CATEGORY_ID,
  SHORTS_DESCRIPTION_MAX,
  SHORTS_MAX_DURATION_SECONDS,
  SHORTS_MAX_FILE_SIZE_BYTES,
  SHORTS_MIN_SCHEDULE_AHEAD_MS,
  SHORTS_TAGS_TOTAL_MAX,
  SHORTS_TITLE_MAX,
  validateShortsFile,
  validateShortsMetadata,
  YOUTUBE_CATEGORIES,
} from '../../shared/youtubeShorts.ts';
import {
  YOUTUBE_CHUNK_SIZE_BYTES,
  YOUTUBE_DEFAULT_CATEGORY_ID,
  YOUTUBE_DESCRIPTION_MAX,
  YOUTUBE_MAX_FILE_SIZE_BYTES,
  YOUTUBE_MIN_SCHEDULE_AHEAD_MS,
  YOUTUBE_TAGS_TOTAL_MAX,
  YOUTUBE_TITLE_MAX,
  validateVideoMetadata,
} from '../services/youtubeUploadService.ts';

const NOW_MS = Date.parse('2026-12-03T12:00:00.000Z');
const FUTURE_ISO = new Date(NOW_MS + 60 * 60 * 1000).toISOString();

async function runYoutubeShortsTests(): Promise<void> {
  // V1: server constants mirror the canonical shared spec (no drift).
  {
    assert.equal(YOUTUBE_TITLE_MAX, SHORTS_TITLE_MAX);
    assert.equal(YOUTUBE_DESCRIPTION_MAX, SHORTS_DESCRIPTION_MAX);
    assert.equal(YOUTUBE_TAGS_TOTAL_MAX, SHORTS_TAGS_TOTAL_MAX);
    assert.equal(YOUTUBE_DEFAULT_CATEGORY_ID, SHORTS_DEFAULT_CATEGORY_ID);
    assert.equal(YOUTUBE_MAX_FILE_SIZE_BYTES, SHORTS_MAX_FILE_SIZE_BYTES);
    assert.equal(YOUTUBE_MIN_SCHEDULE_AHEAD_MS, SHORTS_MIN_SCHEDULE_AHEAD_MS);
    assert.equal(YOUTUBE_CHUNK_SIZE_BYTES, SHORTS_CHUNK_SIZE_BYTES);
    assert.equal(SHORTS_MAX_DURATION_SECONDS, 180);
    console.log('✓ V1 passed: server/shared constant parity');
  }

  // V2: valid vertical Shorts file passes with zero errors/warnings.
  {
    const r = validateShortsFile({
      fileName: 'short.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 24 * 1024 * 1024,
      durationSeconds: 59.5,
      width: 1080,
      height: 1920,
    });
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
    const square = validateShortsFile({
      fileName: 'sq.mov',
      mimeType: 'video/quicktime',
      fileSizeBytes: 1024,
      durationSeconds: 180,
      width: 1080,
      height: 1080,
    });
    assert.deepEqual(square.errors, []);
    console.log('✓ V2 passed: valid vertical/square files accepted');
  }

  // V3: landscape, overlong, bad container, empty, oversize all blocked.
  {
    const landscape = validateShortsFile({
      fileName: 'wide.mp4', mimeType: 'video/mp4', fileSizeBytes: 1000,
      durationSeconds: 30, width: 1920, height: 1080,
    });
    assert.ok(landscape.errors.some((e) => e.includes('Landscape')));
    const overlong = validateShortsFile({
      fileName: 'long.mp4', mimeType: 'video/mp4', fileSizeBytes: 1000,
      durationSeconds: 181, width: 720, height: 1280,
    });
    assert.ok(overlong.errors.some((e) => e.includes('3 minutes')));
    const badMime = validateShortsFile({
      fileName: 'clip.avi', mimeType: 'video/avi', fileSizeBytes: 1000,
      durationSeconds: 30, width: 720, height: 1280,
    });
    assert.ok(badMime.errors.some((e) => e.includes('Unsupported video format')));
    const empty = validateShortsFile({
      fileName: 'e.mp4', mimeType: 'video/mp4', fileSizeBytes: 0,
      durationSeconds: 10, width: 720, height: 1280,
    });
    assert.ok(empty.errors.some((e) => e.includes('empty')));
    const huge = validateShortsFile({
      fileName: 'h.mp4', mimeType: 'video/mp4',
      fileSizeBytes: SHORTS_MAX_FILE_SIZE_BYTES + 1,
      durationSeconds: 10, width: 720, height: 1280,
    });
    assert.ok(huge.errors.some((e) => e.includes('512 MB')));
    console.log('✓ V3 passed: ineligible files blocked with actionable errors');
  }

  // V4: un-probeable media warns (does not block) — YouTube is the judge.
  {
    const r = validateShortsFile({
      fileName: 'm.mp4', mimeType: 'video/mp4', fileSizeBytes: 5000,
      durationSeconds: null, width: null, height: null,
    });
    assert.deepEqual(r.errors, []);
    assert.equal(r.warnings.length, 2);
    console.log('✓ V4 passed: unknown probe yields warnings only');
  }

  // V5: metadata limits enforced identically on both layers.
  {
    const bad = {
      title: 'x'.repeat(101),
      description: 'd'.repeat(5001),
      tags: ['t'.repeat(501)],
      categoryId: 'nope',
      privacyStatus: 'friends-only',
      publishAt: null,
      nowMs: NOW_MS,
    };
    const shared = validateShortsMetadata(bad);
    assert.ok(shared.errors.length >= 5);
    const single = validateVideoMetadata({ ...bad, publishAt: undefined });
    assert.equal(single, shared.errors[0]);
    const good = validateShortsMetadata({
      title: 'My Short', description: 'hello', tags: ['shorts', 'fun'],
      categoryId: '22', privacyStatus: 'unlisted', publishAt: null, nowMs: NOW_MS,
    });
    assert.deepEqual(good.errors, []);
    assert.equal(validateVideoMetadata({
      title: 'My Short', description: 'hello', tags: ['shorts'],
      categoryId: '22', privacyStatus: 'unlisted',
    }), null);
    console.log('✓ V5 passed: metadata limits + server wrapper parity');
  }

  // V6: scheduling rules (private-only, valid date, >= 5 min future).
  {
    const base = {
      title: 'S', description: '', tags: [], categoryId: '22', nowMs: NOW_MS,
    };
    const publicSched = validateShortsMetadata({ ...base, privacyStatus: 'public', publishAt: FUTURE_ISO });
    assert.ok(publicSched.errors.some((e) => e.includes('private')));
    const badDate = validateShortsMetadata({ ...base, privacyStatus: 'private', publishAt: 'not-a-date' });
    assert.ok(badDate.errors.some((e) => e.includes('valid date')));
    const tooSoon = validateShortsMetadata({
      ...base, privacyStatus: 'private',
      publishAt: new Date(NOW_MS + 60 * 1000).toISOString(),
    });
    assert.ok(tooSoon.errors.some((e) => e.includes('5 minutes')));
    const ok = validateShortsMetadata({ ...base, privacyStatus: 'private', publishAt: FUTURE_ISO });
    assert.deepEqual(ok.errors, []);
    console.log('✓ V6 passed: scheduling rules');
  }

  // V7: categories + formatters.
  {
    assert.ok(YOUTUBE_CATEGORIES.some((c) => c.id === '22' && c.label === 'People & Blogs'));
    assert.ok(YOUTUBE_CATEGORIES.length >= 10);
    assert.equal(formatDuration(59.4), '0:59');
    assert.equal(formatDuration(125), '2:05');
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(8 * 1024 * 1024), '8.0 MB');
    console.log('✓ V7 passed: categories + formatters');
  }

  console.log('\n✅ ALL YOUTUBE SHORTS VALIDATION TESTS PASSED!\n');
}

runYoutubeShortsTests().catch((err) => {
  console.error('\n❌ YOUTUBE SHORTS TESTS FAILED:', err);
  process.exit(1);
});
