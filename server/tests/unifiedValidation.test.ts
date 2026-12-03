/**
 * Unified Publisher validation suite (Phase 2).
 *
 * Proves per-platform rule sets from their real sources (storageService
 * allowlists, publishingService text limits, shared/youtubeShorts.ts,
 * youtubeRouter thumbnail cap). Pure logic — deterministic, no DB, no
 * network. Fixed nowMs everywhere time matters.
 */
import assert from 'node:assert/strict';
import {
  blockingIssues,
  hasBlockingIssues,
  validateMetaAccountReady,
  validateUnifiedContent,
  validateUnifiedMedia,
  validateUnifiedSchedule,
  validateUnifiedThumbnail,
  validateYoutubeAccountReady,
  type UnifiedMediaFacts,
} from '../services/unifiedValidation.ts';

const NOW = Date.parse('2030-06-01T12:00:00.000Z');

const GOOD_VIDEO: UnifiedMediaFacts = {
  fileName: 'clip.mp4',
  mimeType: 'video/mp4',
  fileSizeBytes: 10 * 1024 * 1024,
  durationSeconds: 60,
  width: 1080,
  height: 1920,
};

async function runUnifiedValidationTests(): Promise<void> {
  // V1: shared storage gate blocks bad media identically on all platforms.
  {
    for (const platform of ['instagram', 'facebook', 'youtube'] as const) {
      const badMime = validateUnifiedMedia(platform, { ...GOOD_VIDEO, fileName: 'c.avi', mimeType: 'video/avi' });
      assert.equal(hasBlockingIssues(badMime), true);
      assert.equal(badMime[0].code, 'UNIFIED_MEDIA_REJECTED');
      const empty = validateUnifiedMedia(platform, { ...GOOD_VIDEO, fileSizeBytes: 0 });
      assert.equal(hasBlockingIssues(empty), true);
      const huge = validateUnifiedMedia(platform, { ...GOOD_VIDEO, fileSizeBytes: 2 * 1024 ** 3 });
      assert.equal(hasBlockingIssues(huge), true);
      const good = validateUnifiedMedia(platform, GOOD_VIDEO);
      assert.equal(hasBlockingIssues(good), false);
    }
    console.log('✓ V1 passed: shared storage gate');
  }

  // V2: Instagram text rules (2200 / 30 / 2200) block; probe gaps warn.
  {
    const long = validateUnifiedContent('instagram', { caption: 'x'.repeat(2201), firstComment: '' });
    assert.deepEqual(blockingIssues(long).map((i) => i.code), ['UNIFIED_IG_CAPTION_TOO_LONG']);
    const tags = validateUnifiedContent(
      'instagram',
      { caption: Array.from({ length: 31 }, (_, i) => `#t${i}`).join(' '), firstComment: '' }
    );
    assert.deepEqual(blockingIssues(tags).map((i) => i.code), ['UNIFIED_IG_TOO_MANY_HASHTAGS']);
    const okTags = validateUnifiedContent(
      'instagram',
      { caption: Array.from({ length: 30 }, (_, i) => `#t${i}`).join(' '), firstComment: '' }
    );
    assert.equal(hasBlockingIssues(okTags), false);
    const comment = validateUnifiedContent('instagram', { caption: 'ok', firstComment: 'y'.repeat(2201) });
    assert.deepEqual(blockingIssues(comment).map((i) => i.code), ['UNIFIED_IG_FIRST_COMMENT_TOO_LONG']);
    const unknown = validateUnifiedMedia('instagram', { ...GOOD_VIDEO, durationSeconds: null, width: null, height: null });
    assert.equal(hasBlockingIssues(unknown), false);
    assert.equal(unknown.filter((i) => i.severity === 'warning').length, 2);
    console.log('✓ V2 passed: Instagram text rules');
  }

  // V3: Facebook mirrors the Meta text rules with FB-prefixed codes.
  {
    const long = validateUnifiedContent('facebook', { caption: 'x'.repeat(2201), firstComment: '' });
    assert.deepEqual(blockingIssues(long).map((i) => i.code), ['UNIFIED_FB_CAPTION_TOO_LONG']);
    const comment = validateUnifiedContent('facebook', { caption: 'ok', firstComment: 'y'.repeat(2201) });
    assert.deepEqual(blockingIssues(comment).map((i) => i.code), ['UNIFIED_FB_FIRST_COMMENT_TOO_LONG']);
    // Same input, different platform code — proves per-platform (not generic) rules.
    const ig = validateUnifiedContent('instagram', { caption: 'x'.repeat(2201), firstComment: '' });
    assert.notEqual(ig[0].code, long[0].code);
    console.log('✓ V3 passed: Facebook text rules');
  }

  // V4: YouTube Shorts file rules block (imported spec, not duplicated).
  {
    const landscape = validateUnifiedMedia('youtube', { ...GOOD_VIDEO, width: 1920, height: 1080 });
    assert.equal(hasBlockingIssues(landscape), true);
    const long = validateUnifiedMedia('youtube', { ...GOOD_VIDEO, durationSeconds: 181 });
    assert.equal(hasBlockingIssues(long), true);
    const edge = validateUnifiedMedia('youtube', { ...GOOD_VIDEO, durationSeconds: 180 });
    assert.equal(hasBlockingIssues(edge), false);
    const big = validateUnifiedMedia('youtube', { ...GOOD_VIDEO, fileSizeBytes: 513 * 1024 * 1024 });
    assert.equal(hasBlockingIssues(big), true);
    const webm = validateUnifiedMedia('youtube', { ...GOOD_VIDEO, fileName: 'c.webm', mimeType: 'video/webm' });
    assert.equal(hasBlockingIssues(webm), false);
    const unknown = validateUnifiedMedia('youtube', { ...GOOD_VIDEO, durationSeconds: null, width: null, height: null });
    assert.equal(hasBlockingIssues(unknown), false);
    assert.ok(unknown.some((i) => i.severity === 'warning'));
    console.log('✓ V4 passed: YouTube file rules');
  }

  // V5: YouTube metadata rules block per field.
  {
    const base = { title: 'T', description: 'D', tags: ['a'], categoryId: '22', privacyStatus: 'unlisted' };
    assert.equal(hasBlockingIssues(validateUnifiedContent('youtube', base)), false);
    assert.equal(validateUnifiedContent('youtube', { ...base, title: '' })[0].field, 'title');
    assert.ok(validateUnifiedContent('youtube', { ...base, title: 't'.repeat(101) }).some((i) => i.severity === 'blocking'));
    assert.ok(validateUnifiedContent('youtube', { ...base, description: 'd'.repeat(5001) }).some((i) => i.severity === 'blocking'));
    assert.ok(
      validateUnifiedContent('youtube', { ...base, tags: ['x'.repeat(501)] }).some((i) => i.severity === 'blocking')
    );
    assert.ok(validateUnifiedContent('youtube', { ...base, categoryId: 'nope' }).some((i) => i.severity === 'blocking'));
    const unknownCat = validateUnifiedContent('youtube', { ...base, categoryId: '99' });
    assert.equal(hasBlockingIssues(unknownCat), false);
    assert.ok(unknownCat.some((i) => i.severity === 'warning'));
    assert.ok(
      validateUnifiedContent('youtube', { ...base, privacyStatus: 'everyone' }).some((i) => i.severity === 'blocking')
    );
    console.log('✓ V5 passed: YouTube metadata rules');
  }

  // V6: schedule + timezone rules per platform.
  {
    for (const platform of ['instagram', 'facebook', 'youtube'] as const) {
      assert.deepEqual(validateUnifiedSchedule(platform, { publishMode: 'immediate', scheduledForIso: null, timezone: 'UTC' }, NOW), []);
      const tz = validateUnifiedSchedule(platform, { publishMode: 'immediate', scheduledForIso: null, timezone: 'Mars/Olympus' }, NOW);
      assert.deepEqual(blockingIssues(tz).map((i) => i.code), ['UNIFIED_TIMEZONE_INVALID']);
      const missing = validateUnifiedSchedule(platform, { publishMode: 'scheduled', scheduledForIso: null, timezone: 'UTC' }, NOW);
      assert.deepEqual(blockingIssues(missing).map((i) => i.code), ['UNIFIED_SCHEDULE_MISSING']);
    }
    const past = new Date(NOW - 3600_000).toISOString();
    const igPast = validateUnifiedSchedule('instagram', { publishMode: 'scheduled', scheduledForIso: past, timezone: 'UTC' }, NOW);
    assert.deepEqual(blockingIssues(igPast).map((i) => i.code), ['UNIFIED_IG_SCHEDULE_PAST']);
    const future = new Date(NOW + 3600_000).toISOString();
    assert.equal(
      hasBlockingIssues(validateUnifiedSchedule('facebook', { publishMode: 'scheduled', scheduledForIso: future, timezone: 'UTC' }, NOW)),
      false
    );
    // YouTube native publishAt: private-only + >= 5 min ahead.
    const ytPublic = validateUnifiedSchedule(
      'youtube',
      { publishMode: 'scheduled', scheduledForIso: future, timezone: 'UTC', youtubePrivacyStatus: 'public' },
      NOW
    );
    assert.ok(ytPublic.some((i) => i.severity === 'blocking' && /private/.test(i.message)));
    const ytSoon = validateUnifiedSchedule(
      'youtube',
      { publishMode: 'scheduled', scheduledForIso: new Date(NOW + 60_000).toISOString(), timezone: 'UTC', youtubePrivacyStatus: 'private' },
      NOW
    );
    assert.ok(ytSoon.some((i) => i.severity === 'blocking'));
    const ytOk = validateUnifiedSchedule(
      'youtube',
      { publishMode: 'scheduled', scheduledForIso: future, timezone: 'UTC', youtubePrivacyStatus: 'private' },
      NOW
    );
    assert.equal(hasBlockingIssues(ytOk), false);
    console.log('✓ V6 passed: schedule rules');
  }

  // V7: thumbnails — YouTube enforced, Meta honestly unsupported.
  {
    const gif = validateUnifiedThumbnail('youtube', { fileName: 't.gif', mimeType: 'image/gif', fileSizeBytes: 1000, width: 1280, height: 720 });
    assert.deepEqual(blockingIssues(gif).map((i) => i.code), ['UNIFIED_YOUTUBE_THUMBNAIL_TYPE']);
    const big = validateUnifiedThumbnail('youtube', { fileName: 't.jpg', mimeType: 'image/jpeg', fileSizeBytes: 3 * 1024 * 1024, width: 1280, height: 720 });
    assert.deepEqual(blockingIssues(big).map((i) => i.code), ['UNIFIED_YOUTUBE_THUMBNAIL_TOO_LARGE']);
    assert.equal(
      hasBlockingIssues(validateUnifiedThumbnail('youtube', { fileName: 't.png', mimeType: 'image/png', fileSizeBytes: 1024, width: 1280, height: 720 })),
      false
    );
    for (const platform of ['instagram', 'facebook'] as const) {
      const unsupported = validateUnifiedThumbnail(platform, { fileName: 't.jpg', mimeType: 'image/jpeg', fileSizeBytes: 1024, width: 1280, height: 720 });
      assert.equal(hasBlockingIssues(unsupported), false);
      assert.equal(unsupported.length, 1);
      assert.equal(unsupported[0].severity, 'warning');
      assert.ok(/UNSUPPORTED/.test(unsupported[0].code));
      assert.deepEqual(validateUnifiedThumbnail(platform, null), []);
    }
    console.log('✓ V7 passed: thumbnail rules');
  }

  // V8: account readiness mirrors the publishers' failure semantics.
  {
    const healthy = { status: 'connected', tokenExpiresAt: null, hasEncryptedToken: true, hasTargetId: true, lastErrorMessage: null, grantedScopes: [] as string[] };
    assert.deepEqual(validateMetaAccountReady('instagram', healthy, true, NOW), []);
    assert.deepEqual(validateMetaAccountReady('instagram', healthy, false, NOW).map((i) => i.code), ['UNIFIED_IG_NOT_CONFIGURED']);
    assert.deepEqual(validateMetaAccountReady('instagram', null, true, NOW).map((i) => i.code), ['UNIFIED_IG_NOT_CONNECTED']);
    assert.deepEqual(
      validateMetaAccountReady('facebook', { ...healthy, status: 'pending_page_selection' }, true, NOW).map((i) => i.code),
      ['UNIFIED_FB_PAGE_SELECTION_REQUIRED']
    );
    assert.deepEqual(
      validateMetaAccountReady('facebook', { ...healthy, status: 'expired' }, true, NOW).map((i) => i.code),
      ['UNIFIED_FB_TOKEN_EXPIRED']
    );
    assert.deepEqual(
      validateMetaAccountReady('instagram', { ...healthy, tokenExpiresAt: new Date(NOW - 1000).toISOString() }, true, NOW).map((i) => i.code),
      ['UNIFIED_IG_TOKEN_EXPIRED']
    );
    const errAcct = validateMetaAccountReady('instagram', { ...healthy, status: 'error', lastErrorMessage: 'OAuth revoked' }, true, NOW);
    assert.equal(errAcct[0].code, 'UNIFIED_IG_AUTHORIZATION_ERROR');
    assert.ok(errAcct[0].message.includes('OAuth revoked'));
    assert.deepEqual(
      validateMetaAccountReady('instagram', { ...healthy, hasEncryptedToken: false }, true, NOW).map((i) => i.code),
      ['UNIFIED_IG_NOT_CONNECTED']
    );
    assert.deepEqual(
      validateMetaAccountReady('facebook', { ...healthy, hasTargetId: false }, true, NOW).map((i) => i.code),
      ['UNIFIED_FB_NO_TARGET']
    );
    assert.deepEqual(validateYoutubeAccountReady(null).map((i) => i.code), ['UNIFIED_YOUTUBE_NO_ACCOUNT']);
    assert.deepEqual(
      validateYoutubeAccountReady({ connectionStatus: 'expired', hasRefreshToken: true }).map((i) => i.code),
      ['UNIFIED_YOUTUBE_AUTH_INVALID']
    );
    assert.deepEqual(validateYoutubeAccountReady({ connectionStatus: 'connected', hasRefreshToken: true }), []);
    console.log('✓ V8 passed: account readiness');
  }

  console.log('\n✅ ALL UNIFIED VALIDATION TESTS PASSED!\n');
}

runUnifiedValidationTests().catch((err) => {
  console.error('\n❌ UNIFIED VALIDATION TESTS FAILED:', err);
  process.exit(1);
});
