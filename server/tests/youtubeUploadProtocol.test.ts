/**
 * YouTube resumable-upload protocol suite (Phase 10).
 *
 * Covers session init, chunk PUT semantics (308/201/404), status queries,
 * live status lookups, metadata updates, thumbnails, and backoff. The
 * YouTube API surface is fully mocked — no live calls. Deterministic.
 */
import assert from 'node:assert/strict';
import {
  buildVideoResource,
  computeBackoffDelayMs,
  fetchVideoLiveStatus,
  initResumableSession,
  isRetriableYoutubeError,
  parseRangeReceived,
  querySessionStatus,
  setVideoThumbnail,
  toPublicYoutubeError,
  updateVideoMetadata,
  uploadChunk,
} from '../services/youtubeUploadService.ts';
import { YoutubeError } from '../services/youtubeOAuthService.ts';
import type { YoutubeVideoMetadata } from '../services/youtubeUploadService.ts';
import {
  createMockFetch,
  googleErrorResponse,
  jsonResponse,
} from './youtubeTestUtils.ts';

const META: YoutubeVideoMetadata = {
  title: 'Short',
  description: 'desc',
  tags: ['a'],
  categoryId: '22',
  privacyStatus: 'unlisted',
  publishAt: null,
};

async function runYoutubeUploadProtocolTests(): Promise<void> {
  // P1: video resource keeps publishAt only on private videos.
  {
    const priv = buildVideoResource({ ...META, privacyStatus: 'private', publishAt: '2026-12-10T10:00:00Z' });
    assert.equal((priv.status as Record<string, unknown>).publishAt, '2026-12-10T10:00:00Z');
    const pub = buildVideoResource({ ...META, privacyStatus: 'public', publishAt: '2026-12-10T10:00:00Z' });
    assert.ok(!('publishAt' in (pub.status as Record<string, unknown>)));
    console.log('✓ P1 passed: publishAt gating');
  }

  // P2: session init sends the documented resumable handshake.
  {
    const fetchImpl = createMockFetch((url, init) => {
      assert.ok(url.includes('/upload/youtube/v3/videos?'));
      assert.ok(url.includes('uploadType=resumable'));
      assert.ok(url.includes('part=snippet%2Cstatus') || url.includes('part=snippet,status'));
      const headers = init?.headers as Record<string, string>;
      assert.equal(headers['X-Upload-Content-Length'], '100');
      assert.equal(headers['X-Upload-Content-Type'], 'video/mp4');
      const body = JSON.parse(init?.body as string) as Record<string, unknown>;
      assert.ok(body.snippet && body.status);
      return new Response(null, {
        status: 200,
        headers: { Location: 'https://session.example/upload/1' },
      });
    });
    const uri = await initResumableSession('tok', META, 'video/mp4', 100, fetchImpl);
    assert.equal(uri, 'https://session.example/upload/1');
    const noLocation = createMockFetch(() => new Response(null, { status: 200 }));
    await assert.rejects(initResumableSession('tok', META, 'video/mp4', 100, noLocation), (err: unknown) => {
      assert.ok(err instanceof YoutubeError && err.retriable === true);
      return true;
    });
    console.log('✓ P2 passed: session init handshake');
  }

  // P3: chunk PUT — 308 resume, 201 completion, 404 expiry, 5xx retriable.
  {
    const incomplete = createMockFetch((url, init) => {
      assert.equal((init?.headers as Record<string, string>)['Content-Range'], 'bytes 0-7/100');
      return new Response(null, { status: 308, headers: { Range: 'bytes=0-7' } });
    });
    const r1 = await uploadChunk('https://s/1', 'tok', new Uint8Array(8), 0, 100, 'video/mp4', incomplete);
    assert.deepEqual(r1, { done: false, receivedBytes: 8 });

    const noRange = createMockFetch(() => new Response(null, { status: 308 }));
    const r1b = await uploadChunk('https://s/1', 'tok', new Uint8Array(8), 0, 100, 'video/mp4', noRange);
    assert.deepEqual(r1b, { done: false, receivedBytes: 0 });

    const complete = createMockFetch(() =>
      jsonResponse(
        { id: 'vid12345678', snippet: { title: 'Short' }, status: { privacyStatus: 'unlisted', uploadStatus: 'uploaded' } },
        201
      )
    );
    const r2 = await uploadChunk('https://s/1', 'tok', new Uint8Array(92), 8, 100, 'video/mp4', complete);
    assert.equal(r2.done, true);
    assert.equal(r2.done && r2.video.videoId, 'vid12345678');

    const noId = createMockFetch(() => jsonResponse({ snippet: {} }, 201));
    await assert.rejects(
      uploadChunk('https://s/1', 'tok', new Uint8Array(1), 0, 1, 'video/mp4', noId),
      /without returning a video ID/
    );

    const expired = createMockFetch(() => new Response(null, { status: 404 }));
    await assert.rejects(
      uploadChunk('https://s/1', 'tok', new Uint8Array(1), 0, 1, 'video/mp4', expired),
      (err: unknown) => {
        assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_SESSION_EXPIRED');
        return true;
      }
    );

    const flaky = createMockFetch(() => googleErrorResponse(503, 'backendError', 'Overloaded'));
    await assert.rejects(
      uploadChunk('https://s/1', 'tok', new Uint8Array(1), 0, 1, 'video/mp4', flaky),
      (err: unknown) => {
        assert.ok(isRetriableYoutubeError(err));
        return true;
      }
    );
    console.log('✓ P3 passed: chunk PUT semantics');
  }

  // P4: status query uses the zero-length probe; maps all outcomes.
  {
    const probe = createMockFetch((url, init) => {
      const headers = init?.headers as Record<string, string>;
      assert.equal(headers['Content-Length'], '0');
      assert.equal(headers['Content-Range'], 'bytes */100');
      return new Response(null, { status: 308, headers: { Range: 'bytes=0-49' } });
    });
    const r = await querySessionStatus('https://s/1', 'tok', 100, probe);
    assert.deepEqual(r, { complete: false, receivedBytes: 50 });
    const done = createMockFetch(() => jsonResponse({ id: 'vid12345678' }, 200));
    const r2 = await querySessionStatus('https://s/1', 'tok', 100, done);
    assert.equal(r2.complete, true);
    console.log('✓ P4 passed: status query probe');
  }

  // P5: live status lookup maps processing + thumbnails; empty → not found.
  {
    const fetchImpl = createMockFetch((url) => {
      const u = new URL(url);
      assert.ok(u.pathname.endsWith('/youtube/v3/videos'));
      assert.ok((u.searchParams.get('part') || '').includes('processingDetails'));
      assert.equal(u.searchParams.get('id'), 'vid12345678');
      return jsonResponse({
        items: [{
          id: 'vid12345678',
          snippet: {
            title: 'T', publishedAt: '2026-12-01T00:00:00Z',
            thumbnails: { medium: { url: 'https://i/thumb.jpg' } },
          },
          status: { privacyStatus: 'public', uploadStatus: 'processed' },
          processingDetails: { processingStatus: 'succeeded' },
        }],
      });
    });
    const live = await fetchVideoLiveStatus('tok', 'vid12345678', fetchImpl);
    assert.equal(live.processingStatus, 'succeeded');
    assert.equal(live.thumbnailUrl, 'https://i/thumb.jpg');
    assert.equal(live.uploadStatus, 'processed');
    const empty = createMockFetch(() => jsonResponse({ items: [] }));
    await assert.rejects(fetchVideoLiveStatus('tok', 'gone1111111', empty), (err: unknown) => {
      assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_VIDEO_NOT_FOUND');
      return true;
    });
    console.log('✓ P5 passed: live status mapping');
  }

  // P6: metadata update PUTs id+resource; thumbnail maps eligibility.
  {
    const fetchImpl = createMockFetch((url, init) => {
      assert.equal(init?.method, 'PUT');
      assert.ok(url.includes('/youtube/v3/videos?'));
      const body = JSON.parse(init?.body as string) as { id?: string };
      assert.equal(body.id, 'vid12345678');
      return jsonResponse({ id: 'vid12345678' });
    });
    await updateVideoMetadata('tok', 'vid12345678', META, fetchImpl);

    const thumbOk = createMockFetch((url, init) => {
      assert.equal(init?.method, 'POST');
      assert.ok(url.includes('/upload/youtube/v3/thumbnails/set?'));
      assert.ok(url.includes('videoId=vid12345678'));
      return jsonResponse({ items: [{ default: { url: 'https://i/custom.jpg' } }] });
    });
    const thumbUrl = await setVideoThumbnail('tok', 'vid12345678', new Uint8Array([1, 2]), 'image/jpeg', thumbOk);
    assert.equal(thumbUrl, 'https://i/custom.jpg');

    const ineligible = createMockFetch(() => googleErrorResponse(403, 'forbidden', 'Not eligible'));
    await assert.rejects(
      setVideoThumbnail('tok', 'vid12345678', new Uint8Array([1]), 'image/jpeg', ineligible),
      (err: unknown) => {
        assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_THUMBNAIL_INELIGIBLE');
        return true;
      }
    );
    console.log('✓ P6 passed: metadata update + thumbnails');
  }

  // P7: Range parsing, backoff bounds, error helpers.
  {
    assert.equal(parseRangeReceived(null), 0);
    assert.equal(parseRangeReceived('bytes=0-99'), 100);
    assert.equal(parseRangeReceived('nonsense'), 0);
    for (let attempt = 0; attempt <= 10; attempt += 1) {
      const d = computeBackoffDelayMs(attempt);
      assert.ok(d >= 0 && d <= 60000, `backoff in bounds for attempt ${attempt}`);
    }
    assert.equal(computeBackoffDelayMs(0) < 1000, true);
    const retryErr = new YoutubeError('X', 'y', { retriable: true });
    assert.equal(isRetriableYoutubeError(retryErr), true);
    assert.equal(isRetriableYoutubeError(new Error('x')), false);
    const pub = toPublicYoutubeError(new Error('boom'));
    assert.equal(pub.errorCode, 'YOUTUBE_INTERNAL_ERROR');
    assert.equal(pub.status, 500);
    console.log('✓ P7 passed: range/backoff/error helpers');
  }

  console.log('\n✅ ALL YOUTUBE UPLOAD PROTOCOL TESTS PASSED!\n');
}

runYoutubeUploadProtocolTests().catch((err) => {
  console.error('\n❌ YOUTUBE UPLOAD PROTOCOL TESTS FAILED:', err);
  process.exit(1);
});
