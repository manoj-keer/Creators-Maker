/**
 * Unified Publisher adapter suite (Phase 2).
 *
 * Proves failure isolation across platforms with fully mocked transports:
 * Mock Meta gateway (upsertDraft/submit), mock Google fetch, fake YouTube
 * DB, in-memory media readers. These tests prove ORCHESTRATION logic only —
 * they never touch live Meta/Google APIs and prove nothing about live
 * platform behavior.
 */
import assert from 'node:assert/strict';
import { encryptTokenAtRest } from '../services/cryptoService.ts';
import { PublishingError } from '../services/publishingService.ts';
import {
  createMediaRangeReader,
  publishMetaLeg,
  publishYoutubeLeg,
  retryMetaCommentOnly,
  retryYoutubeSidecars,
  type PublishMetaLegInput,
} from '../services/unifiedAdapters.ts';
import {
  createYoutubeUpload,
  getYoutubeUploadById,
  updateYoutubeUpload,
  upsertYoutubeAccount,
} from '../db/youtubeRepository.ts';
import {
  createFakeYoutubeDb,
  createMockFetch,
  jsonResponse,
} from './youtubeTestUtils.ts';

const TEST_KEY = 'yt-adapter-test-key-' + 'k'.repeat(48);

function setEnv(): void {
  process.env.TOKEN_ENCRYPTION_KEY = TEST_KEY;
  delete process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
  process.env.YOUTUBE_CLIENT_ID = 'id';
  process.env.YOUTUBE_CLIENT_SECRET = 'secret';
  process.env.YOUTUBE_REDIRECT_URI = 'http://localhost/cb';
}

const META_MEDIA = {
  mediaStorageId: 'ms-1',
  kind: 'video' as const,
  name: 'clip.mp4',
  type: 'video/mp4',
  sizeBytes: 1024,
  storageUrl: 'https://cdn.example.com/clip.mp4',
  publicId: 'clip',
  provider: 'cloudinary' as const,
  isPermanentCloud: true,
  durationSeconds: 60,
  width: 1080,
  height: 1920,
};

function metaInput(overrides: Partial<PublishMetaLegInput> = {}): PublishMetaLegInput {
  return {
    workspaceId: 'ws-a',
    platform: 'instagram',
    title: 'Title',
    caption: 'Caption',
    firstComment: 'First!',
    media: META_MEDIA,
    publishMode: 'immediate',
    scheduledDate: '',
    scheduledTime: '',
    ...overrides,
  };
}

function ytAccountSeed(db: ReturnType<typeof createFakeYoutubeDb>, expiresAt: Date) {
  return upsertYoutubeAccount(
    {
      workspaceId: 'ws-a',
      channelId: 'UC_test',
      channelTitle: 'Test',
      channelThumbnail: '',
      encryptedAccessToken: encryptTokenAtRest('access-1'),
      encryptedRefreshToken: encryptTokenAtRest('refresh-1'),
      tokenExpiresAt: expiresAt,
      scopes: 's',
    },
    db
  );
}

const MB = 1024 * 1024;

async function runUnifiedAdapterTests(): Promise<void> {
  setEnv();

  // D1: Meta IG success — single-platform draft, caption passthrough,
  // published video + confirmed comment, thumbnail honestly unsupported.
  {
    const drafts: unknown[] = [];
    let submits = 0;
    const deps = {
      upsertDraft: (async (_ws: string, payload: unknown) => {
        drafts.push(payload);
        return { id: 'draft-ig-1' };
      }) as never,
      submitPublishingRequest: (async () => {
        submits += 1;
        return {
          draft: { id: 'draft-ig-1' },
          jobs: [
            {
              id: 'job-ig-1',
              platform: 'instagram',
              status: 'published',
              externalPostId: 'ig-media-1',
              publishedUrl: 'https://instagram.com/p/1',
              firstCommentId: 'ig-c-1',
              errorCode: null,
              errorMessage: null,
              retryEligible: false,
            },
          ],
          skippedPublishedPlatforms: [],
        };
      }) as never,
    };
    const out = await publishMetaLeg(metaInput({ caption: 'IG ONLY CAPTION' }), deps);
    assert.equal(out.video.status, 'published');
    assert.equal(out.video.externalId, 'ig-media-1');
    assert.equal(out.comment.status, 'published');
    assert.equal(out.comment.externalId, 'ig-c-1');
    assert.equal(out.thumbnail.status, 'unsupported');
    assert.equal(out.metaDraftId, 'draft-ig-1');
    assert.equal(out.metaJobId, 'job-ig-1');
    assert.equal(submits, 1);
    const payload = drafts[0] as { platforms: string[]; caption: string };
    assert.deepEqual(payload.platforms, ['instagram']);
    assert.equal(payload.caption, 'IG ONLY CAPTION');
    console.log('✓ D1 passed: Meta IG success mapping');
  }

  // D2: Meta FB failure — PublishingError maps to failed video, skipped
  // comment, retry eligibility preserved, nothing thrown.
  {
    const deps = {
      upsertDraft: (async () => ({ id: 'draft-fb-1' })) as never,
      submitPublishingRequest: (async () => {
        throw new PublishingError({
          errorCode: 'TOKEN_EXPIRED',
          message: 'Facebook token expired. Reconnect.',
          retryEligible: true,
        });
      }) as never,
    };
    const out = await publishMetaLeg(metaInput({ platform: 'facebook' }), deps);
    assert.equal(out.video.status, 'failed');
    assert.equal(out.video.errorCode, 'TOKEN_EXPIRED');
    assert.equal(out.video.retryEligible, true);
    assert.equal(out.comment.status, 'skipped');
    assert.equal(out.youtubeUploadId, null);
    console.log('✓ D2 passed: Meta FB failure isolation');
  }

  // D3: Meta scheduled leg — video scheduled, comment pending, no publish.
  {
    let submits = 0;
    const deps = {
      upsertDraft: (async () => ({ id: 'draft-sch-1' })) as never,
      submitPublishingRequest: (async () => {
        submits += 1;
        return {
          draft: { id: 'draft-sch-1' },
          jobs: [{ id: 'job-sch-1', platform: 'instagram', status: 'scheduled' }],
          skippedPublishedPlatforms: [],
        };
      }) as never,
    };
    const out = await publishMetaLeg(
      metaInput({ publishMode: 'scheduled', scheduledDate: '2030-01-02', scheduledTime: '10:00' }),
      deps
    );
    assert.equal(out.video.status, 'scheduled');
    assert.equal(out.comment.status, 'pending');
    assert.equal(submits, 1);
    console.log('✓ D3 passed: Meta scheduled mapping');
  }

  // D4: Meta comment unconfirmed after publish → video stays published,
  // comment failed+retryable; comment-only retry posts directly WITHOUT
  // republishing (submit call count unchanged).
  {
    let submits = 0;
    const deps = {
      upsertDraft: (async () => ({ id: 'draft-c-1' })) as never,
      submitPublishingRequest: (async () => {
        submits += 1;
        return {
          draft: { id: 'draft-c-1' },
          jobs: [
            {
              id: 'job-c-1',
              platform: 'instagram',
              status: 'published',
              externalPostId: 'ig-media-9',
              publishedUrl: 'https://instagram.com/p/9',
              firstCommentId: null,
              errorCode: null,
              errorMessage: null,
              retryEligible: false,
            },
          ],
          skippedPublishedPlatforms: [],
        };
      }) as never,
    };
    const out = await publishMetaLeg(metaInput({ firstComment: 'needs-retry' }), deps);
    assert.equal(out.video.status, 'published');
    assert.equal(out.comment.status, 'failed');
    assert.equal(out.comment.retryEligible, true);

    const bodies: string[] = [];
    const retry = await retryMetaCommentOnly(
      { workspaceId: 'ws-a', platform: 'instagram', externalPostId: 'ig-media-9', text: 'needs-retry' },
      {
        listSocialAccounts: (async () => [
          {
            platform: 'instagram',
            encryptedPageAccessToken: null,
            encryptedUserAccessToken: encryptTokenAtRest('meta-token-1'),
          },
        ]) as never,
        fetchImpl: (async (url: string, init?: RequestInit) => {
          bodies.push(String(init?.body));
          assert.ok(url.includes('/ig-media-9/comments'));
          return jsonResponse({ id: 'ig-c-99' });
        }) as never,
        graphApiVersion: 'v21.0',
      }
    );
    assert.equal(retry.status, 'published');
    assert.equal(retry.externalId, 'ig-c-99');
    assert.equal(submits, 1);
    assert.ok(bodies[0].includes('access_token='));
    assert.ok(!bodies[0].includes('meta-token-1') || bodies[0].includes('access_token=meta-token-1'));
    console.log('✓ D4 passed: Meta comment-only retry without republish');
  }

  // D5: YouTube full success — pump + thumbnail + comment all published,
  // isolated upload row completed, no credential material in the outcome.
  {
    const db = createFakeYoutubeDb();
    const account = await ytAccountSeed(db, new Date(Date.now() + 3600_000));
    const bytes = Buffer.alloc(20 * MB, 7);
    const readCalls: Array<[number, number]> = [];
    const sessionUri = 'https://upload.example.com/session-1';
    const puts: string[] = [];
    const fetchImpl = createMockFetch((url, init) => {
      if (url.includes('uploadType=resumable')) {
        return new Response('{}', {
          status: 200,
          headers: { Location: sessionUri, 'Content-Type': 'application/json' },
        });
      }
      if (url === sessionUri && (init?.headers as Record<string, string>)?.['Content-Range'] === `bytes */${bytes.length}`) {
        return new Response('', { status: 308 });
      }
      if (url === sessionUri) {
        puts.push((init?.headers as Record<string, string>)['Content-Range']);
        const range = (init?.headers as Record<string, string>)['Content-Range'];
        if (range.endsWith(`/${bytes.length}`) && range.startsWith(`bytes ${16 * MB}-`)) {
          return jsonResponse({ id: 'vid-123' }, 201);
        }
        const last = Number(range.split('/')[0].split('-')[1]);
        return new Response('', { status: 308, headers: { Range: `bytes=0-${last}` } });
      }
      if (url.includes('/youtube/v3/videos?')) {
        return jsonResponse({ items: [{ status: { uploadStatus: 'processed' }, snippet: { thumbnails: { medium: { url: 'https://t/m.jpg' } } } }] });
      }
      if (url.includes('/youtube/v3/thumbnails')) {
        return jsonResponse({ items: [{ default: { url: 'https://t/thumb.jpg' } }] });
      }
      if (url.includes('/youtube/v3/commentThreads')) {
        return jsonResponse({ id: 'thread-1', snippet: { topLevelComment: { id: 'c-1' } } }, 201);
      }
      throw new Error(`unexpected url ${url}`);
    });
    const out = await publishYoutubeLeg(
      {
        workspaceId: 'ws-a',
        accountId: account.id,
        title: 'YT Title',
        description: 'YT Desc',
        tags: ['a'],
        categoryId: '22',
        privacyStatus: 'unlisted',
        publishAtIso: null,
        media: { storageUrl: 'https://cdn.example.com/clip.mp4', publicId: 'clip.mp4', provider: 'cloudinary', fileSizeBytes: bytes.length, mimeType: 'video/mp4', fileName: 'clip.mp4' },
        durationSeconds: 60,
        width: 1080,
        height: 1920,
        thumbnailMimeType: 'image/jpeg',
        firstComment: 'hello',
      },
      {
        db,
        fetchImpl,
        readMediaRange: async (s, e) => {
          readCalls.push([s, e]);
          return bytes.subarray(s, e);
        },
        readThumbnailBytes: async () => ({ bytes: Buffer.alloc(100), mimeType: 'image/jpeg' }),
      }
    );
    assert.equal(out.video.status, 'published');
    assert.equal(out.video.externalId, 'vid-123');
    assert.equal(out.thumbnail.status, 'published');
    assert.equal(out.comment.status, 'published');
    assert.equal(out.comment.externalId, 'thread-1');
    assert.ok(out.youtubeUploadId);
    assert.equal(puts.length, 3);
    assert.ok(!/access-1|refresh-1|ya29/i.test(JSON.stringify(out)));
    const row = await getYoutubeUploadById('ws-a', out.youtubeUploadId!, db);
    assert.equal(row!.youtube_video_id, 'vid-123');
    assert.equal(row!.upload_status, 'uploaded');
    console.log('✓ D5 passed: YouTube full success');
  }

  // D6: YouTube thumbnail failure after publish → video stays published;
  // sidecar-only retry publishes the thumbnail with ZERO new byte PUTs.
  {
    const db = createFakeYoutubeDb();
    const account = await ytAccountSeed(db, new Date(Date.now() + 3600_000));
    const bytes = Buffer.alloc(2 * MB, 3);
    const sessionUri = 'https://upload.example.com/session-2';
    let chunkPuts = 0;
    let thumbCalls = 0;
    const fetchImpl = createMockFetch((url, init) => {
      if (url.includes('uploadType=resumable')) {
        return new Response('{}', { status: 200, headers: { Location: sessionUri } });
      }
      if (url === sessionUri && (init?.headers as Record<string, string>)?.['Content-Range'] === `bytes */${bytes.length}`) {
        return new Response('', { status: 308 });
      }
      if (url === sessionUri) {
        chunkPuts += 1;
        return jsonResponse({ id: 'vid-456' }, 201);
      }
      if (url.includes('/youtube/v3/videos?')) {
        return jsonResponse({ items: [{ status: { uploadStatus: 'processed' } }] });
      }
      if (url.includes('/youtube/v3/thumbnails')) {
        thumbCalls += 1;
        if (thumbCalls === 1) {
          return jsonResponse({ error: { code: 400, message: 'Bad image', errors: [{ reason: 'badRequest' }] } }, 400);
        }
        return jsonResponse({ items: [{ default: { url: 'https://t/x.jpg' } }] });
      }
      throw new Error(`unexpected url ${url}`);
    });
    const input = {
      workspaceId: 'ws-a',
      accountId: account.id,
      title: 'T',
      description: 'D',
      tags: [] as string[],
      categoryId: '22' as string,
      privacyStatus: 'unlisted' as const,
      publishAtIso: null,
      media: { storageUrl: 'https://cdn.example.com/c.mp4', publicId: 'c.mp4', provider: 'cloudinary' as const, fileSizeBytes: bytes.length, mimeType: 'video/mp4', fileName: 'c.mp4' },
      durationSeconds: 30,
      width: 1080,
      height: 1920,
      thumbnailMimeType: 'image/jpeg',
    };
    const deps = {
      db,
      fetchImpl,
      readMediaRange: async (s: number, e: number) => bytes.subarray(s, e),
      readThumbnailBytes: async () => ({ bytes: Buffer.alloc(50), mimeType: 'image/jpeg' }),
    };
    const out = await publishYoutubeLeg(input, deps);
    assert.equal(out.video.status, 'published');
    assert.equal(out.thumbnail.status, 'failed');
    assert.equal(chunkPuts, 1);
    const retried = await retryYoutubeSidecars(
      { workspaceId: 'ws-a', accountId: account.id, uploadId: out.youtubeUploadId!, wantThumbnail: true, wantComment: false },
      deps
    );
    assert.equal(retried.thumbnail.status, 'published');
    assert.equal(retried.videoId, 'vid-456');
    assert.equal(chunkPuts, 1);
    assert.equal(thumbCalls, 2);
    console.log('✓ D6 passed: thumbnail retry never re-uploads');
  }

  // D7: YouTube comment failure after publish → video stays published;
  // comment-only retry succeeds with ZERO new byte PUTs.
  {
    const db = createFakeYoutubeDb();
    const account = await ytAccountSeed(db, new Date(Date.now() + 3600_000));
    const bytes = Buffer.alloc(MB, 5);
    const sessionUri = 'https://upload.example.com/session-3';
    let chunkPuts = 0;
    let commentCalls = 0;
    const fetchImpl = createMockFetch((url, init) => {
      if (url.includes('uploadType=resumable')) {
        return new Response('{}', { status: 200, headers: { Location: sessionUri } });
      }
      if (url === sessionUri && (init?.headers as Record<string, string>)?.['Content-Range'] === `bytes */${bytes.length}`) {
        return new Response('', { status: 308 });
      }
      if (url === sessionUri) {
        chunkPuts += 1;
        return jsonResponse({ id: 'vid-789' }, 201);
      }
      if (url.includes('/youtube/v3/videos?')) {
        return jsonResponse({ items: [{ status: { uploadStatus: 'processed' } }] });
      }
      if (url.includes('/youtube/v3/commentThreads')) {
        commentCalls += 1;
        if (commentCalls === 1) {
          return jsonResponse({ error: { code: 403, message: 'Disabled', errors: [{ reason: 'forbidden' }] } }, 403);
        }
        return jsonResponse({ id: 'thread-2' }, 201);
      }
      throw new Error(`unexpected url ${url}`);
    });
    const deps = {
      db,
      fetchImpl,
      readMediaRange: async (s: number, e: number) => bytes.subarray(s, e),
    };
    const out = await publishYoutubeLeg(
      {
        workspaceId: 'ws-a',
        accountId: account.id,
        title: 'T',
        description: 'D',
        tags: [],
        categoryId: '22',
        privacyStatus: 'unlisted',
        publishAtIso: null,
        media: { storageUrl: 'https://cdn.example.com/d.mp4', publicId: 'd.mp4', provider: 'cloudinary', fileSizeBytes: bytes.length, mimeType: 'video/mp4', fileName: 'd.mp4' },
        durationSeconds: 20,
        width: 1080,
        height: 1920,
        firstComment: 'c1',
      },
      deps
    );
    assert.equal(out.video.status, 'published');
    assert.equal(out.comment.status, 'failed');
    const retried = await retryYoutubeSidecars(
      { workspaceId: 'ws-a', accountId: account.id, uploadId: out.youtubeUploadId!, wantThumbnail: false, wantComment: true, firstComment: 'c1' },
      deps
    );
    assert.equal(retried.comment.status, 'published');
    assert.equal(retried.thumbnail.status, 'none');
    assert.equal(chunkPuts, 1);
    assert.equal(commentCalls, 2);
    console.log('✓ D7 passed: comment retry never re-uploads');
  }

  // D8: YouTube resume — existing session + server offset restarts mid-file;
  // bytes below the offset are never re-read.
  {
    const db = createFakeYoutubeDb();
    const account = await ytAccountSeed(db, new Date(Date.now() + 3600_000));
    const bytes = Buffer.alloc(20 * MB, 9);
    const created = await createYoutubeUpload(
      {
        workspaceId: 'ws-a',
        youtubeAccountId: account.id,
        channelId: 'UC_test',
        channelTitle: 'Test',
        title: 'T',
        description: 'D',
        tags: [],
        categoryId: '22',
        privacyStatus: 'unlisted',
        publishAt: null,
        fileName: 'r.mp4',
        mimeType: 'video/mp4',
        fileSizeBytes: bytes.length,
        durationSeconds: 60,
        width: 1080,
        height: 1920,
      },
      db
    );
    const sessionUri = 'https://upload.example.com/session-resume';
    await updateYoutubeUpload(
      'ws-a',
      created.id,
      { sessionUriEncrypted: encryptTokenAtRest(sessionUri), bytesReceived: 8 * MB, uploadStatus: 'uploading' },
      db
    );
    const readStarts: number[] = [];
    const puts: string[] = [];
    const fetchImpl = createMockFetch((url, init) => {
      if (url === sessionUri && (init?.headers as Record<string, string>)?.['Content-Range'] === `bytes */${bytes.length}`) {
        return new Response('', { status: 308, headers: { Range: `bytes=0-${8 * MB - 1}` } });
      }
      if (url === sessionUri) {
        puts.push((init?.headers as Record<string, string>)['Content-Range']);
        const range = (init?.headers as Record<string, string>)['Content-Range'];
        if (range.startsWith(`bytes ${16 * MB}-`)) return jsonResponse({ id: 'vid-resume' }, 201);
        const last = Number(range.split('/')[0].split('-')[1]);
        return new Response('', { status: 308, headers: { Range: `bytes=0-${last}` } });
      }
      if (url.includes('/youtube/v3/videos?')) {
        return jsonResponse({ items: [{ status: { uploadStatus: 'processed' } }] });
      }
      throw new Error(`unexpected url ${url}`);
    });
    const out = await publishYoutubeLeg(
      {
        workspaceId: 'ws-a',
        accountId: account.id,
        uploadId: created.id,
        title: 'T',
        description: 'D',
        tags: [],
        categoryId: '22',
        privacyStatus: 'unlisted',
        publishAtIso: null,
        media: { storageUrl: 'https://cdn.example.com/r.mp4', publicId: 'r.mp4', provider: 'cloudinary', fileSizeBytes: bytes.length, mimeType: 'video/mp4', fileName: 'r.mp4' },
        durationSeconds: 60,
        width: 1080,
        height: 1920,
      },
      {
        db,
        fetchImpl,
        readMediaRange: async (s, e) => {
          readStarts.push(s);
          return bytes.subarray(s, e);
        },
      }
    );
    assert.equal(out.video.status, 'published');
    assert.equal(out.youtubeUploadId, created.id);
    assert.ok(readStarts.length > 0 && readStarts.every((s) => s >= 8 * MB));
    assert.equal(puts.length, 2);
    console.log('✓ D8 passed: resumable offset honored');
  }

  // D9: platform isolation — Meta success and YouTube auth failure coexist;
  // each outcome is independent and nothing throws.
  {
    const metaOut = await publishMetaLeg(
      metaInput({ platform: 'facebook', caption: 'FB WINS' }),
      {
        upsertDraft: (async () => ({ id: 'draft-mix' })) as never,
        submitPublishingRequest: (async () => ({
          draft: { id: 'draft-mix' },
          jobs: [{ id: 'j', platform: 'facebook', status: 'published', externalPostId: 'fb-1', publishedUrl: 'https://fb/1', firstCommentId: null, errorCode: null, errorMessage: null, retryEligible: false }],
          skippedPublishedPlatforms: [],
        })) as never,
      }
    );
    const db = createFakeYoutubeDb();
    const account = await ytAccountSeed(db, new Date(Date.now() - 1000));
    const ytOut = await publishYoutubeLeg(
      {
        workspaceId: 'ws-a',
        accountId: account.id,
        title: 'T',
        description: 'D',
        tags: [],
        categoryId: '22',
        privacyStatus: 'unlisted',
        publishAtIso: null,
        media: { storageUrl: 'https://cdn.example.com/e.mp4', publicId: 'e.mp4', provider: 'cloudinary', fileSizeBytes: 100, mimeType: 'video/mp4', fileName: 'e.mp4' },
        durationSeconds: 10,
        width: 1080,
        height: 1920,
      },
      {
        db,
        fetchImpl: createMockFetch(() =>
          jsonResponse({ error: 'invalid_grant', error_description: 'revoked' }, 400)
        ),
        readMediaRange: async () => {
          throw new Error('must not read media when auth fails');
        },
      }
    );
    assert.equal(metaOut.video.status, 'published');
    assert.equal(ytOut.video.status, 'failed');
    assert.equal(ytOut.youtubeUploadId, null);
    console.log('✓ D9 passed: cross-platform failure isolation');
  }

  // D10: chunk 5xx exhausts bounded retries → failed video, error persisted
  // on the isolated row, sidecars skipped.
  {
    const db = createFakeYoutubeDb();
    const account = await ytAccountSeed(db, new Date(Date.now() + 3600_000));
    const bytes = Buffer.alloc(MB, 1);
    const sessionUri = 'https://upload.example.com/session-5xx';
    let puts = 0;
    const fetchImpl = createMockFetch((url, init) => {
      if (url.includes('uploadType=resumable')) {
        return new Response('{}', { status: 200, headers: { Location: sessionUri } });
      }
      if (url === sessionUri && (init?.headers as Record<string, string>)?.['Content-Range'] === `bytes */${bytes.length}`) {
        return new Response('', { status: 308 });
      }
      if (url === sessionUri) {
        puts += 1;
        return jsonResponse({ error: { code: 500, message: 'Backend Error', errors: [{ reason: 'backendError' }] } }, 500);
      }
      throw new Error(`unexpected url ${url}`);
    });
    const out = await publishYoutubeLeg(
      {
        workspaceId: 'ws-a',
        accountId: account.id,
        title: 'T',
        description: 'D',
        tags: [],
        categoryId: '22',
        privacyStatus: 'unlisted',
        publishAtIso: null,
        media: { storageUrl: 'https://cdn.example.com/f.mp4', publicId: 'f.mp4', provider: 'cloudinary', fileSizeBytes: bytes.length, mimeType: 'video/mp4', fileName: 'f.mp4' },
        durationSeconds: 10,
        width: 1080,
        height: 1920,
        firstComment: 'c',
      },
      { db, fetchImpl, readMediaRange: async (s, e) => bytes.subarray(s, e) }
    );
    assert.equal(out.video.status, 'failed');
    assert.equal(out.video.retryEligible, true);
    assert.equal(out.comment.status, 'skipped');
    assert.equal(puts, 3);
    const row = await getYoutubeUploadById('ws-a', out.youtubeUploadId!, db);
    assert.equal(row!.upload_status, 'failed');
    assert.ok(row!.error_code);
    console.log('✓ D10 passed: bounded chunk retries');
  }

  // D11: range reader — remote honors 206 slices; non-206 fails loudly.
  {
    const reader = createMediaRangeReader(
      { storageUrl: 'https://cdn.example.com/g.mp4', publicId: 'g.mp4', provider: 'cloudinary', fileSizeBytes: 100, mimeType: 'video/mp4', fileName: 'g.mp4' },
      createMockFetch((url, init) => {
        assert.equal((init?.headers as Record<string, string>).Range, 'bytes=10-19');
        return new Response(Buffer.alloc(10, 4), { status: 206 });
      })
    );
    const slice = await reader(10, 20);
    assert.equal(slice.length, 10);
    const bad = createMediaRangeReader(
      { storageUrl: 'https://cdn.example.com/h.mp4', publicId: 'h.mp4', provider: 'cloudinary', fileSizeBytes: 100, mimeType: 'video/mp4', fileName: 'h.mp4' },
      createMockFetch(() => new Response(Buffer.alloc(100), { status: 200 }))
    );
    await assert.rejects(bad(0, 10), /range requests/);
    console.log('✓ D11 passed: media range reader');
  }

  console.log('\n✅ ALL UNIFIED ADAPTER TESTS PASSED!\n');
}

runUnifiedAdapterTests().catch((err) => {
  console.error('\n❌ UNIFIED ADAPTER TESTS FAILED:', err);
  process.exit(1);
});
