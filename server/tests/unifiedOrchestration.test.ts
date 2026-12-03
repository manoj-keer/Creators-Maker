/**
 * Unified Publisher orchestration suite (Phase 3).
 *
 * Proves orchestration logic with fully mocked platform transports:
 * stub publish/retry/cancel legs, stub media + account readers, fake
 * unified DB. These tests prove ORCHESTRATION logic only — they never
 * touch live Meta/Google APIs and prove nothing about live behavior.
 */
import assert from 'node:assert/strict';
import type { MediaStorageRecord } from '../db/repository.ts';
import type {
  UnifiedLegOutcome,
  UnifiedSidecarResult,
  UnifiedVideoResult,
} from '../services/unifiedAdapters.ts';
import {
  cancelGroup,
  createAndDispatch,
  dryRunValidation,
  getHistoryPage,
  retryGroupLegs,
  retryLegSidecars,
  UnifiedOrchestrationError,
  type UnifiedCreateInput,
  type UnifiedOrchestrationDeps,
} from '../services/unifiedOrchestrationService.ts';
import { createFakeUnifiedDb } from './unifiedTestUtils.ts';

const WS = 'ws-orch';
const OTHER_WS = 'ws-other';

function mediaRecord(overrides: Partial<MediaStorageRecord> = {}): MediaStorageRecord {
  return {
    id: 'ms-1',
    workspaceId: WS,
    provider: 'cloudinary',
    publicId: 'clip',
    storageUrl: 'https://cdn.example.com/clip.mp4',
    originalFilename: 'clip.mp4',
    mimeType: 'video/mp4',
    mediaKind: 'video',
    fileSizeBytes: 1024,
    durationSeconds: 60,
    width: 1080,
    height: 1920,
    isPermanentCloud: true,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function thumbRecord(): MediaStorageRecord {
  return mediaRecord({
    id: 'thumb-1',
    publicId: 'thumb',
    storageUrl: 'https://cdn.example.com/thumb.jpg',
    originalFilename: 'thumb.jpg',
    mimeType: 'image/jpeg',
    mediaKind: 'image',
    durationSeconds: null,
  });
}

function video(overrides: Partial<UnifiedVideoResult> = {}): UnifiedVideoResult {
  return {
    status: 'published',
    externalId: 'ext-1',
    publishedUrl: 'https://example.com/p/ext-1',
    errorCode: null,
    errorMessage: null,
    retryEligible: true,
    ...overrides,
  };
}

function sidecar(overrides: Partial<UnifiedSidecarResult> = {}): UnifiedSidecarResult {
  return {
    status: 'none',
    externalId: null,
    errorCode: null,
    errorMessage: null,
    retryEligible: true,
    ...overrides,
  };
}

function outcome(overrides: Partial<UnifiedLegOutcome> = {}): UnifiedLegOutcome {
  return {
    video: video(),
    thumbnail: sidecar(),
    comment: sidecar(),
    metaDraftId: null,
    metaJobId: null,
    youtubeUploadId: null,
    ...overrides,
  };
}

interface Harness {
  db: ReturnType<typeof createFakeUnifiedDb>;
  deps: UnifiedOrchestrationDeps;
  calls: { meta: number; youtube: number; ytSidecar: number; metaComment: number };
}

function harness(behaviors: {
  meta?: (platform: string) => UnifiedLegOutcome;
  youtube?: () => UnifiedLegOutcome;
} = {}): Harness {
  const db = createFakeUnifiedDb();
  const calls = { meta: 0, youtube: 0, ytSidecar: 0, metaComment: 0 };
  const media = new Map<string, MediaStorageRecord>([
    ['ms-1', mediaRecord()],
    ['thumb-1', thumbRecord()],
  ]);
  const deps: UnifiedOrchestrationDeps = {
    udb: db as unknown as UnifiedOrchestrationDeps['udb'],
    mediaReader: async (workspaceId, id) =>
      workspaceId === WS ? media.get(id) || null : null,
    metaAccountReader: async () => ({
      status: 'connected',
      tokenExpiresAt: null,
      hasEncryptedToken: true,
      hasTargetId: true,
      lastErrorMessage: null,
      grantedScopes: [],
    }),
    ytAccountReader: async () => ({ connectionStatus: 'active', hasRefreshToken: true }),
    metaConfigured: () => true,
    youtubeConfigured: () => true,
    publishMeta: (async (input: { platform: string; publishMode: string }) => {
      calls.meta += 1;
      // Persistence must precede dispatch: the group row is visible already.
      assert.equal(db.groups.size >= 1, true, 'group row must exist before dispatch');
      if (behaviors.meta) return behaviors.meta(input.platform);
      // Mirror the real adapter: scheduled Meta legs come back scheduled.
      if (input.publishMode === 'scheduled') {
        return outcome({
          video: video({ status: 'scheduled', publishedUrl: null }),
          metaDraftId: `draft-${input.platform}`,
          metaJobId: `job-${input.platform}`,
        });
      }
      return outcome({ metaDraftId: `draft-${input.platform}`, metaJobId: `job-${input.platform}` });
    }) as unknown as UnifiedOrchestrationDeps['publishMeta'],
    publishYoutube: (async () => {
      calls.youtube += 1;
      assert.equal(db.groups.size >= 1, true, 'group row must exist before dispatch');
      return behaviors.youtube ? behaviors.youtube() : outcome({ youtubeUploadId: 'upl-1' });
    }) as unknown as UnifiedOrchestrationDeps['publishYoutube'],
    retryYoutubeSidecars: (async () => {
      calls.ytSidecar += 1;
      return {
        videoId: 'vid-1',
        thumbnail: sidecar({ status: 'published', externalId: 'th-1' }),
        comment: sidecar({ status: 'published', externalId: 'cm-1' }),
      };
    }) as unknown as UnifiedOrchestrationDeps['retryYoutubeSidecars'],
    retryMetaComment: (async () => {
      calls.metaComment += 1;
      return sidecar({ status: 'published', externalId: 'mc-1' });
    }) as unknown as UnifiedOrchestrationDeps['retryMetaComment'],
    cancelMetaScheduled: (async () => ({ draft: null, cancelledCount: 1 })) as unknown as UnifiedOrchestrationDeps['cancelMetaScheduled'],
  };
  return { db, deps, calls };
}

function baseInput(overrides: Partial<UnifiedCreateInput> = {}): UnifiedCreateInput {
  return {
    mediaStorageId: 'ms-1',
    master: {
      title: 'Launch day',
      description: 'Hello world',
      hashtags: '#launch',
      firstComment: 'First!',
    },
    platforms: ['instagram', 'youtube'],
    youtubeAccountId: 'yt-acct-1',
    publishMode: 'immediate',
    ...overrides,
  };
}

async function expectOrchError(
  fn: () => Promise<unknown>,
  code: string,
  status: number
): Promise<UnifiedOrchestrationError> {
  try {
    await fn();
  } catch (err) {
    assert.ok(err instanceof UnifiedOrchestrationError, `expected UnifiedOrchestrationError, got ${String(err)}`);
    assert.equal(err.code, code);
    assert.equal(err.status, status);
    return err;
  }
  throw new Error(`expected error ${code} but call succeeded`);
}

// O1: happy path — validate, persist once, dispatch both legs, roll up.
{
  const { db, deps, calls } = harness();
  const created = await createAndDispatch(WS, baseInput(), deps);
  assert.equal(created.deduped, false);
  assert.equal(created.group.status, 'published');
  assert.equal(created.group.masterTitle, 'Launch day');
  assert.ok((created.group.idempotencyKey || '').startsWith(`ws:${WS}:up:`));
  assert.equal(created.legs.length, 2);
  assert.ok(created.legs.every((l) => l.status === 'published'));
  assert.equal(calls.meta, 1);
  assert.equal(calls.youtube, 1);
  assert.equal(db.groups.size, 1);
  assert.equal(db.content.size, 3); // all three platform rows are seeded from master
  assert.equal(db.legs.size, 2); // legs only for requested platforms
  // Exactly one transaction wrapped group+content+legs persistence.
  const begins = db.queries.filter((q) => q.text === 'BEGIN').length;
  const commits = db.queries.filter((q) => q.text === 'COMMIT').length;
  assert.equal(begins, 1);
  assert.equal(commits, 1);
  console.log('O1 ok: happy-path create+dispatch persists once then dispatches');
}

// O2: validate-first — missing media writes zero records.
{
  const { db, deps } = harness();
  await expectOrchError(
    () => createAndDispatch(WS, baseInput({ mediaStorageId: 'ms-missing' }), deps),
    'UNIFIED_MEDIA_UNAVAILABLE',
    404
  );
  assert.equal(db.groups.size, 0);
  assert.equal(db.content.size, 0);
  assert.equal(db.legs.size, 0);
  console.log('O2 ok: missing media writes zero records');
}

// O2b: validate-first — blocking content issue returns 422 with zero records.
{
  const { db, deps } = harness();
  const err = await expectOrchError(
    () =>
      createAndDispatch(
        WS,
        baseInput({ overrides: { instagram: { caption: 'x'.repeat(2201) } } }),
        deps
      ),
    'UNIFIED_VALIDATION_FAILED',
    422
  );
  assert.ok(err.issues && err.issues.some((i) => i.code === 'UNIFIED_IG_CAPTION_TOO_LONG'));
  assert.equal(db.groups.size, 0);
  assert.equal(db.content.size, 0);
  assert.equal(db.legs.size, 0);
  console.log('O2b ok: blocking validation issue returns 422 with zero records');
}

// O3: idempotent duplicate returns the same group without redispatch.
{
  const { db, deps, calls } = harness();
  const first = await createAndDispatch(WS, baseInput({ idempotencyKey: 'client-key-1' }), deps);
  assert.equal(first.deduped, false);
  assert.equal(first.group.idempotencyKey, `ws:${WS}:up:client-key-1`);
  const second = await createAndDispatch(WS, baseInput({ idempotencyKey: 'client-key-1' }), deps);
  assert.equal(second.deduped, true);
  assert.equal(second.group.id, first.group.id);
  assert.equal(calls.meta, 1);
  assert.equal(calls.youtube, 1);
  assert.equal(db.groups.size, 1);
  console.log('O3 ok: equivalent replay dedupes without redispatch');
}

// O4: conflicting idempotency key -> 409, no new records.
{
  const { db, deps } = harness();
  await createAndDispatch(WS, baseInput({ idempotencyKey: 'client-key-2' }), deps);
  await expectOrchError(
    () =>
      createAndDispatch(
        WS,
        baseInput({
          idempotencyKey: 'client-key-2',
          master: { title: 'DIFFERENT', description: 'Hello world', hashtags: '#launch', firstComment: 'First!' },
        }),
        deps
      ),
    'UNIFIED_CONFLICTING_KEY',
    409
  );
  assert.equal(db.groups.size, 1);
  console.log('O4 ok: conflicting replay returns 409');
}

// O5: server-generated keys never collide across creates.
{
  const { db, deps } = harness();
  const a = await createAndDispatch(WS, baseInput(), deps);
  const b = await createAndDispatch(WS, baseInput(), deps);
  assert.equal(a.deduped, false);
  assert.equal(b.deduped, false);
  assert.notEqual(a.group.id, b.group.id);
  assert.equal(db.groups.size, 2);
  console.log('O5 ok: keyless creates produce distinct groups');
}

// O6: partial failure — legs are independent, rollup is honest.
{
  const { db, deps, calls } = harness({
    youtube: () =>
      outcome({
        video: video({
          status: 'failed',
          externalId: null,
          publishedUrl: null,
          errorCode: 'YOUTUBE_UPLOAD_FAILED',
          errorMessage: 'quota exceeded',
          retryEligible: true,
        }),
      }),
  });
  const created = await createAndDispatch(WS, baseInput(), deps);
  assert.equal(created.group.status, 'partially_published');
  const ig = created.legs.find((l) => l.platform === 'instagram')!;
  const yt = created.legs.find((l) => l.platform === 'youtube')!;
  assert.equal(ig.status, 'published');
  assert.equal(yt.status, 'failed');
  assert.equal(yt.errorCode, 'YOUTUBE_UPLOAD_FAILED');
  assert.equal(yt.errorMessage, 'quota exceeded');
  assert.equal(yt.retryEligible, true);
  assert.equal(calls.meta, 1);
  assert.equal(calls.youtube, 1);
  console.log('O6 ok: partial failure rolls up honestly with per-leg errors');
}

// O7: retry touches failed legs only — successes are never re-run.
{
  const { db, deps, calls } = harness({
    youtube: () =>
      outcome({
        video: video({ status: 'failed', externalId: null, publishedUrl: null, errorCode: 'E', errorMessage: 'boom', retryEligible: true }),
      }),
  });
  const created = await createAndDispatch(WS, baseInput(), deps);
  assert.equal(created.group.status, 'partially_published');
  // Flip YouTube to healthy for the retry.
  deps.publishYoutube = (async () => {
    calls.youtube += 1;
    return outcome({ youtubeUploadId: 'upl-2' });
  }) as unknown as UnifiedOrchestrationDeps['publishYoutube'];
  const retried = await retryGroupLegs(WS, created.group.id, { youtubeAccountId: 'yt-acct-1' }, deps);
  assert.equal(retried.group.status, 'published');
  assert.equal(retried.attempted.length, 1);
  assert.equal(retried.attempted[0]!.platform, 'youtube');
  assert.equal(retried.attempted[0]!.claimed, true);
  assert.equal(calls.meta, 1, 'meta leg must not re-run');
  assert.equal(calls.youtube, 2);
  console.log('O7 ok: retry claims failed legs only');
}

// O8: retry on a fully-published group is rejected (nothing retryable).
{
  const { db, deps } = harness();
  const created = await createAndDispatch(WS, baseInput(), deps);
  await expectOrchError(
    () => retryGroupLegs(WS, created.group.id, { youtubeAccountId: 'yt-acct-1' }, deps),
    'UNIFIED_NOTHING_RETRYABLE',
    409
  );
  console.log('O8 ok: retry on healthy group returns 409');
}

// O9: sidecar-only retry never republishes the video.
{
  const { db, deps, calls } = harness({
    youtube: () =>
      outcome({
        youtubeUploadId: 'upl-9',
        thumbnail: sidecar({ status: 'failed', errorCode: 'YT_THUMB', errorMessage: 'thumb failed', retryEligible: true }),
      }),
  });
  const created = await createAndDispatch(WS, baseInput({ thumbnailStorageId: 'thumb-1' }), deps);
  const yt = created.legs.find((l) => l.platform === 'youtube')!;
  assert.equal(yt.status, 'published');
  assert.equal(yt.thumbnailStatus, 'failed');
  const before = calls.youtube;
  const fixed = await retryLegSidecars(
    WS,
    created.group.id,
    { platform: 'youtube', wantThumbnail: true, wantComment: false, youtubeAccountId: 'yt-acct-1' },
    deps
  );
  const fixedYt = fixed.legs.find((l) => l.platform === 'youtube')!;
  assert.equal(fixedYt.thumbnailStatus, 'published');
  assert.equal(fixedYt.thumbnailExternalId, 'th-1');
  assert.equal(fixedYt.status, 'published');
  assert.equal(calls.youtube, before, 'video must not republish during sidecar retry');
  assert.equal(calls.ytSidecar, 1);
  console.log('O9 ok: sidecar retry heals thumbnail without republish');
}

// O10: cancel halts a scheduled group; Meta cancel is invoked per leg.
{
  const { db, deps, calls } = harness();
  const future = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  const created = await createAndDispatch(
    WS,
    baseInput({
      publishMode: 'scheduled',
      scheduledForIso: future,
      overrides: { youtube: { privacyStatus: 'private' } },
    }),
    deps
  );
  assert.equal(created.group.status, 'scheduled');
  // Scheduling boundary: Meta schedules natively (dispatched now, held by
  // Meta), YouTube persists scheduled with no upload (Phase 4 worker).
  assert.equal(calls.meta, 1);
  assert.equal(calls.youtube, 0);
  const cancelled = await cancelGroup(WS, created.group.id, deps);
  assert.equal(cancelled.group.status, 'cancelled');
  assert.ok(cancelled.legs.every((l) => l.status === 'cancelled'));
  assert.equal(cancelled.cancelled.length, 2);
  console.log('O10 ok: scheduled group cancels cleanly');
}

// O11: cancel of a published group is rejected.
{
  const { db, deps } = harness();
  const created = await createAndDispatch(WS, baseInput(), deps);
  await expectOrchError(
    () => cancelGroup(WS, created.group.id, deps),
    'UNIFIED_NOTHING_CANCELLABLE',
    409
  );
  console.log('O11 ok: published group cannot be cancelled');
}

// O12: scheduling boundary — scheduled legs persist without any publish call.
{
  const { db, deps, calls } = harness();
  const future = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
  const created = await createAndDispatch(
    WS,
    baseInput({
      publishMode: 'scheduled',
      scheduledForIso: future,
      platforms: ['youtube'],
      overrides: { youtube: { privacyStatus: 'private' } },
    }),
    deps
  );
  assert.equal(created.group.status, 'scheduled');
  assert.equal(created.legs[0]!.status, 'scheduled');
  assert.equal(created.legs[0]!.publishMode, 'scheduled');
  assert.equal(created.legs[0]!.scheduledFor, future);
  assert.equal(calls.youtube, 0, 'scheduled YouTube leg must not upload');
  console.log('O12 ok: scheduled legs persist with zero publish calls');
}

// O13: history is workspace-scoped (IDOR prevention).
{
  const { db, deps } = harness();
  await createAndDispatch(WS, baseInput(), deps);
  const mine = await getHistoryPage(WS, {}, deps);
  assert.equal(mine.total, 1);
  assert.equal(mine.legsByGroup[mine.groups[0]!.id]!.length, 2);
  const theirs = await getHistoryPage(OTHER_WS, {}, deps);
  assert.equal(theirs.total, 0);
  assert.equal(theirs.groups.length, 0);
  console.log('O13 ok: history reads are workspace-scoped');
}

// O14: dry run validates without writing.
{
  const { db, deps } = harness();
  const dry = await dryRunValidation(WS, baseInput(), deps);
  assert.equal(dry.valid, true);
  assert.equal(db.groups.size, 0);
  assert.equal(db.legs.size, 0);
  const bad = await dryRunValidation(
    WS,
    baseInput({ overrides: { instagram: { caption: 'x'.repeat(2201) } } }),
    deps
  );
  assert.equal(bad.valid, false);
  assert.ok(bad.issues.some((i) => i.severity === 'blocking'));
  assert.equal(db.groups.size, 0);
  console.log('O14 ok: dry run is read-only');
}

// O15: stale processing legs are recoverable via retry.
{
  const { db, deps } = harness({
    youtube: () =>
      outcome({
        video: video({ status: 'failed', externalId: null, publishedUrl: null, errorCode: 'E', errorMessage: 'x', retryEligible: true }),
      }),
  });
  const created = await createAndDispatch(WS, baseInput(), deps);
  const yt = created.legs.find((l) => l.platform === 'youtube')!;
  // Simulate a worker that died mid-flight: processing + ancient heartbeat.
  const row = db.legs.get(yt.id)!;
  row.status = 'processing';
  row.updated_at = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  deps.publishYoutube = (async () => outcome({ youtubeUploadId: 'upl-15' })) as unknown as UnifiedOrchestrationDeps['publishYoutube'];
  const retried = await retryGroupLegs(WS, created.group.id, { youtubeAccountId: 'yt-acct-1' }, deps);
  assert.equal(retried.attempted.length, 1);
  assert.equal(retried.attempted[0]!.claimed, true);
  assert.equal(retried.group.status, 'published');
  console.log('O15 ok: stale processing leg is reclaimed and rerun');
}

// O16: fresh processing legs are left alone (another worker owns them).
{
  const { db, deps } = harness({
    youtube: () =>
      outcome({
        video: video({ status: 'failed', externalId: null, publishedUrl: null, errorCode: 'E', errorMessage: 'x', retryEligible: true }),
      }),
  });
  const created = await createAndDispatch(WS, baseInput(), deps);
  const yt = created.legs.find((l) => l.platform === 'youtube')!;
  const row = db.legs.get(yt.id)!;
  row.status = 'processing';
  row.updated_at = new Date().toISOString();
  const err = await expectOrchError(
    () => retryGroupLegs(WS, created.group.id, { youtubeAccountId: 'yt-acct-1' }, deps),
    'UNIFIED_NOTHING_RETRYABLE',
    409
  );
  const attempted = (err.detail as { attempted: Array<{ platform: string; claimed: boolean }> }).attempted;
  assert.equal(attempted.length, 1);
  assert.equal(attempted[0]!.platform, 'youtube');
  assert.equal(attempted[0]!.claimed, false);
  console.log('O16 ok: fresh processing leg is not stolen');
}

// O17: cross-workspace group access is rejected.
{
  const { db, deps } = harness();
  const created = await createAndDispatch(WS, baseInput(), deps);
  await expectOrchError(
    () => retryGroupLegs(OTHER_WS, created.group.id, { youtubeAccountId: 'yt-acct-1' }, deps),
    'UNIFIED_NOT_FOUND',
    404
  );
  console.log('O17 ok: cross-workspace retry is rejected');
}

console.log('unifiedOrchestration: all tests passed');
