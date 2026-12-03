/**
 * Unified Publisher router HTTP suite (Phase 3).
 *
 * Spins up the real Express router on an ephemeral port with stubbed
 * orchestration deps + fake unified DB and asserts: auth wiring (401s
 * without a session), namespace 404s, and the end-to-end HTTP flow
 * (validate / create / history / detail / retry / sidecars / cancel /
 * idempotent replay). No live calls.
 */
import assert from 'node:assert/strict';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedRequest } from '../middleware/auth.ts';
import type { MediaStorageRecord } from '../db/repository.ts';
import type { WorkspaceRecord } from '../db/repository.ts';
import { createUnifiedRouter } from '../routes/unifiedRouter.ts';
import type {
  UnifiedLegOutcome,
  UnifiedSidecarResult,
  UnifiedVideoResult,
} from '../services/unifiedAdapters.ts';
import type { UnifiedOrchestrationDeps } from '../services/unifiedOrchestrationService.ts';
import { createFakeUnifiedDb } from './unifiedTestUtils.ts';

const WS = 'ws-routes';

function mediaRecord(): MediaStorageRecord {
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
  };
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

function stubWorkspace(): WorkspaceRecord {
  return {
    id: WS,
    ownerUserId: 'user-1',
    name: 'Test',
    subtitle: '',
    creatorHandle: '@test',
    timezone: 'UTC',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function stubAuth(req: Request, _res: Response, next: NextFunction): void {
  (req as AuthenticatedRequest).workspace = stubWorkspace();
  next();
}

function baseBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mediaStorageId: 'ms-1',
    master: { title: 'Launch day', description: 'Hello world', hashtags: '#launch', firstComment: 'First!' },
    platforms: ['instagram', 'youtube'],
    youtubeAccountId: 'yt-acct-1',
    publishMode: 'immediate',
    ...overrides,
  };
}

async function startApp(
  configure: (app: express.Express) => void
): Promise<{ base: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  configure(app);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

async function runUnifiedRouterTests(): Promise<void> {
  // UR1: every endpoint rejects session-less requests with 401 (real requireAuth).
  {
    const { base, close } = await startApp((app) => {
      app.use('/api/unified', createUnifiedRouter());
    });
    try {
      const unauthed: Array<[string, RequestInit?]> = [
        ['/api/unified/status'],
        ['/api/unified/validate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
        ['/api/unified', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
        ['/api/unified'],
        ['/api/unified/upg_x'],
        ['/api/unified/upg_x/retry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
        ['/api/unified/upg_x/sidecars', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
        ['/api/unified/upg_x/cancel', { method: 'POST' }],
      ];
      for (const [path, init] of unauthed) {
        const res = await fetch(base + path, init);
        assert.equal(res.status, 401, `${init?.method || 'GET'} ${path} must be 401`);
      }
      console.log('UR1 ok: auth wiring (8 endpoints -> 401)');
    } finally {
      await close();
    }
  }

  // UR2: namespace 404 is JSON (deep path matches no route; auth passes).
  {
    const { base, close } = await startApp((app) => {
      app.use('/api/unified', createUnifiedRouter({ authMiddleware: stubAuth }));
    });
    try {
      const res = await fetch(base + '/api/unified/a/b/c');
      assert.equal(res.status, 404);
      const data = (await res.json()) as { errorCode?: string };
      assert.equal(data.errorCode, 'UNIFIED_ROUTE_NOT_FOUND');
      console.log('UR2 ok: namespace 404');
    } finally {
      await close();
    }
  }

  // UR3–UR8: authed end-to-end flow with stubbed orchestration.
  {
    const db = createFakeUnifiedDb();
    const calls = { meta: 0, youtube: 0 };
    const orchestration: UnifiedOrchestrationDeps = {
      udb: db as unknown as UnifiedOrchestrationDeps['udb'],
      mediaReader: async (workspaceId, id) =>
        workspaceId === WS && id === 'ms-1' ? mediaRecord() : null,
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
        // Mirror the real adapter: scheduled Meta legs come back scheduled.
        if (input.publishMode === 'scheduled') {
          return outcome({
            video: video({ status: 'scheduled', publishedUrl: null }),
            metaDraftId: `draft-${input.platform}`,
            metaJobId: 'job-1',
          });
        }
        return outcome({ metaDraftId: `draft-${input.platform}`, metaJobId: 'job-1' });
      }) as unknown as UnifiedOrchestrationDeps['publishMeta'],
      publishYoutube: (async () => {
        calls.youtube += 1;
        return outcome({ youtubeUploadId: 'upl-1' });
      }) as unknown as UnifiedOrchestrationDeps['publishYoutube'],
      cancelMetaScheduled: (async () => ({ draft: null, cancelledCount: 1 })) as unknown as UnifiedOrchestrationDeps['cancelMetaScheduled'],
    };
    const { base, close } = await startApp((app) => {
      app.use('/api/unified', createUnifiedRouter({ authMiddleware: stubAuth, orchestration }));
    });
    const json = { 'Content-Type': 'application/json' };
    try {
      // UR3: validate -> create -> detail -> history.
      {
        const vres = await fetch(base + '/api/unified/validate', {
          method: 'POST',
          headers: json,
          body: JSON.stringify(baseBody()),
        });
        assert.equal(vres.status, 200);
        const validated = (await vres.json()) as { success: boolean; valid: boolean };
        assert.equal(validated.success, true);
        assert.equal(validated.valid, true);

        const cres = await fetch(base + '/api/unified', {
          method: 'POST',
          headers: json,
          body: JSON.stringify(baseBody()),
        });
        assert.equal(cres.status, 201);
        const created = (await cres.json()) as {
          success: boolean;
          deduped: boolean;
          group: { id: string; status: string };
          legs: Array<{ platform: string; status: string }>;
        };
        assert.equal(created.success, true);
        assert.equal(created.deduped, false);
        assert.equal(created.group.status, 'published');
        const groupId = created.group.id;

        const dres = await fetch(base + `/api/unified/${groupId}`);
        assert.equal(dres.status, 200);
        const detail = (await dres.json()) as {
          group: { id: string };
          legs: unknown[];
          content: unknown[];
        };
        assert.equal(detail.group.id, groupId);
        assert.equal(detail.legs.length, 2);
        assert.equal(detail.content.length, 3);

        const hres = await fetch(base + '/api/unified?limit=10');
        assert.equal(hres.status, 200);
        const history = (await hres.json()) as { total: number; groups: unknown[] };
        assert.equal(history.total, 1);
        console.log('UR3 ok: validate/create/detail/history flow');
      }

      // UR4: Idempotency-Key header replay dedupes without redispatch.
      {
        const before = { ...calls };
        const first = await fetch(base + '/api/unified', {
          method: 'POST',
          headers: { ...json, 'Idempotency-Key': 'route-key-1' },
          body: JSON.stringify(baseBody()),
        });
        assert.equal(first.status, 201);
        const fdata = (await first.json()) as { group: { id: string } };
        const second = await fetch(base + '/api/unified', {
          method: 'POST',
          headers: { ...json, 'Idempotency-Key': 'route-key-1' },
          body: JSON.stringify(baseBody()),
        });
        assert.equal(second.status, 200);
        const sdata = (await second.json()) as { deduped: boolean; group: { id: string } };
        assert.equal(sdata.deduped, true);
        assert.equal(sdata.group.id, fdata.group.id);
        assert.equal(calls.meta, before.meta + 1);
        assert.equal(calls.youtube, before.youtube + 1);
        console.log('UR4 ok: header-key replay dedupes');
      }

      // UR5: conflicting key -> 409 with sanitized envelope.
      {
        const res = await fetch(base + '/api/unified', {
          method: 'POST',
          headers: { ...json, 'Idempotency-Key': 'route-key-1' },
          body: JSON.stringify(
            baseBody({
              master: { title: 'DIFFERENT', description: 'x', hashtags: '', firstComment: '' },
            })
          ),
        });
        assert.equal(res.status, 409);
        const data = (await res.json()) as { success: boolean; errorCode: string; error: string };
        assert.equal(data.success, false);
        assert.equal(data.errorCode, 'UNIFIED_CONFLICTING_KEY');
        assert.ok(data.error.length > 0);
        console.log('UR5 ok: conflicting key returns 409 envelope');
      }

      // UR6: validation failure -> 422 with issues passthrough.
      {
        const res = await fetch(base + '/api/unified', {
          method: 'POST',
          headers: json,
          body: JSON.stringify(baseBody({ overrides: { instagram: { caption: 'x'.repeat(2201) } } })),
        });
        assert.equal(res.status, 422);
        const data = (await res.json()) as {
          success: boolean;
          errorCode: string;
          issues: Array<{ code: string }>;
        };
        assert.equal(data.success, false);
        assert.equal(data.errorCode, 'UNIFIED_VALIDATION_FAILED');
        assert.ok(data.issues.some((i) => i.code === 'UNIFIED_IG_CAPTION_TOO_LONG'));
        console.log('UR6 ok: validation failure returns 422 + issues');
      }

      // UR7: retry + cancel endpoints.
      {
        const future = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
        const cres = await fetch(base + '/api/unified', {
          method: 'POST',
          headers: json,
          body: JSON.stringify(
            baseBody({
              platforms: ['instagram'],
              publishMode: 'scheduled',
              scheduledForIso: future,
            })
          ),
        });
        assert.equal(cres.status, 201);
        const created = (await cres.json()) as { group: { id: string; status: string } };
        assert.equal(created.group.status, 'scheduled');

        const rres = await fetch(base + `/api/unified/${created.group.id}/retry`, {
          method: 'POST',
          headers: json,
          body: JSON.stringify({}),
        });
        assert.equal(rres.status, 409);
        const rdata = (await rres.json()) as { errorCode: string };
        assert.equal(rdata.errorCode, 'UNIFIED_NOTHING_RETRYABLE');

        const cancres = await fetch(base + `/api/unified/${created.group.id}/cancel`, { method: 'POST' });
        assert.equal(cancres.status, 200);
        const cancelled = (await cancres.json()) as {
          group: { status: string };
          cancelled: string[];
        };
        assert.equal(cancelled.group.status, 'cancelled');
        assert.deepEqual(cancelled.cancelled, ['instagram']);
        console.log('UR7 ok: retry-409 + cancel flow');
      }

      // UR8: unknown group -> 404 envelope.
      {
        const res = await fetch(base + '/api/unified/upg_missing');
        assert.equal(res.status, 404);
        const data = (await res.json()) as { errorCode: string };
        assert.equal(data.errorCode, 'UNIFIED_NOT_FOUND');
        console.log('UR8 ok: unknown group returns 404');
      }
    } finally {
      await close();
    }
  }

  console.log('unifiedRoutes: all tests passed');
}

runUnifiedRouterTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
