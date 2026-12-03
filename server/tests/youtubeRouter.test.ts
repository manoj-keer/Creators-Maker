/**
 * YouTube router HTTP suite (Phase 10).
 *
 * Spins up the real Express router on an ephemeral port with mocked Google
 * fetch + fake DB and asserts: auth wiring (401s without a session — no DB
 * hit), namespace 404s, and the full OAuth callback matrix (denied /
 * invalid-state / success-JSON / fallback-HTML). No live calls.
 */
import assert from 'node:assert/strict';
import express from 'express';
import { createYoutubeRouter } from '../routes/youtubeRouter.ts';
import { buildYoutubeAuthorizationUrl } from '../services/youtubeOAuthService.ts';
import { decryptTokenAtRest } from '../services/cryptoService.ts';
import {
  createFakeYoutubeDb,
  createMockFetch,
  jsonResponse,
} from './youtubeTestUtils.ts';

async function runYoutubeRouterTests(): Promise<void> {
  process.env.TOKEN_ENCRYPTION_KEY = 'yt-router-test-key-' + 'k'.repeat(48);
  delete process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
  process.env.YOUTUBE_CLIENT_ID = 'router-client-id';
  process.env.YOUTUBE_CLIENT_SECRET = 'router-client-secret';
  process.env.YOUTUBE_REDIRECT_URI = 'http://localhost:3001/api/youtube/auth/callback';

  const db = createFakeYoutubeDb();
  const fetchImpl = createMockFetch((url) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      return jsonResponse({
        access_token: 'ya29.router', refresh_token: 'refresh-router', expires_in: 3600,
      });
    }
    if (url.startsWith('https://www.googleapis.com/youtube/v3/channels?')) {
      return jsonResponse({
        items: [{ id: 'UC_router', snippet: { title: 'Router Channel' } }],
      });
    }
    throw new Error(`unexpected Google call: ${url}`);
  });

  const app = express();
  app.use(express.json());
  app.use('/api/youtube', createYoutubeRouter({ fetchImpl, db }));
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;

  try {
    // R1: every authed endpoint rejects session-less requests with 401.
    {
      const unauthed: Array<[string, RequestInit?]> = [
        ['/api/youtube/status'],
        ['/api/youtube/auth/url'],
        ['/api/youtube/accounts'],
        ['/api/youtube/accounts/yta_x', { method: 'DELETE' }],
        ['/api/youtube/uploads'],
        ['/api/youtube/uploads/ytu_x'],
        ['/api/youtube/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
        ['/api/youtube/uploads/ytu_x/chunks?offset=0', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: 'x' }],
        ['/api/youtube/uploads/ytu_x/cancel', { method: 'POST' }],
        ['/api/youtube/uploads/ytu_x/retry', { method: 'POST' }],
        ['/api/youtube/uploads/ytu_x/refresh', { method: 'POST' }],
        ['/api/youtube/uploads/ytu_x/metadata', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
        ['/api/youtube/uploads/ytu_x/thumbnail', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: 'x' }],
        ['/api/youtube/analytics/channel?accountId=a&startDate=2026-11-01&endDate=2026-11-30'],
        ['/api/youtube/analytics/videos?accountId=a&startDate=2026-11-01&endDate=2026-11-30'],
      ];
      for (const [path, init] of unauthed) {
        const res = await fetch(base + path, init);
        assert.equal(res.status, 401, `${init?.method || 'GET'} ${path} must be 401`);
      }
      console.log('✓ R1 passed: auth wiring (15 endpoints → 401)');
    }

    // R2: unknown namespace routes return the YouTube JSON 404.
    {
      const res = await fetch(base + '/api/youtube/nope');
      assert.equal(res.status, 404);
      const data = (await res.json()) as { errorCode?: string };
      assert.equal(data.errorCode, 'YOUTUBE_ROUTE_NOT_FOUND');
      console.log('✓ R2 passed: namespace 404');
    }

    // R3: provider-denied callback → 400 JSON with actionable code.
    {
      const res = await fetch(
        base + '/api/youtube/auth/callback?error=access_denied&error_description=Denied+by+user',
        { headers: { Accept: 'application/json' } }
      );
      assert.equal(res.status, 400);
      const data = (await res.json()) as { errorCode?: string };
      assert.equal(data.errorCode, 'YOUTUBE_OAUTH_DENIED');
      console.log('✓ R3 passed: denied callback');
    }

    // R4: forged-state callback → 400 invalid state, zero Google calls.
    {
      const before = fetchImpl.calls.length;
      const res = await fetch(
        base + '/api/youtube/auth/callback?code=x&state=forged-state',
        { headers: { Accept: 'application/json' } }
      );
      assert.equal(res.status, 400);
      const data = (await res.json()) as { errorCode?: string };
      assert.equal(data.errorCode, 'YOUTUBE_INVALID_STATE');
      assert.equal(fetchImpl.calls.length, before);
      console.log('✓ R4 passed: forged state rejected before any Google call');
    }

    // R5: successful callback persists encrypted credentials for the workspace.
    {
      const { state } = buildYoutubeAuthorizationUrl('ws-router');
      const res = await fetch(
        base + `/api/youtube/auth/callback?code=auth-code&state=${encodeURIComponent(state)}`,
        { headers: { Accept: 'application/json' } }
      );
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        success?: boolean; channelId?: string; channelTitle?: string;
      };
      assert.equal(data.success, true);
      assert.equal(data.channelId, 'UC_router');
      assert.equal(data.channelTitle, 'Router Channel');
      const stored = [...db.accounts.values()][0];
      assert.ok(stored);
      assert.equal(stored.workspace_id, 'ws-router');
      assert.notEqual(stored.encrypted_access_token, 'ya29.router');
      assert.equal(decryptTokenAtRest(stored.encrypted_access_token as string), 'ya29.router');
      assert.equal(decryptTokenAtRest(stored.encrypted_refresh_token as string), 'refresh-router');
      console.log('✓ R5 passed: callback persists encrypted tokens');
    }

    // R6: browser callback renders the popup page with safe fallback.
    {
      const res = await fetch(base + '/api/youtube/auth/callback?error=access_denied');
      assert.equal(res.status, 400);
      assert.ok((res.headers.get('content-type') || '').includes('text/html'));
      const html = await res.text();
      assert.ok(html.includes('YOUTUBE_OAUTH_RESULT'));
      assert.ok(html.includes('window.opener.postMessage'));
      assert.ok(html.includes('#/youtube-shorts?youtube=error'));
      assert.ok(!html.includes('router-client-secret'));
      console.log('✓ R6 passed: popup fallback page');
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log('\n✅ ALL YOUTUBE ROUTER TESTS PASSED!\n');
}

runYoutubeRouterTests().catch((err) => {
  console.error('\n❌ YOUTUBE ROUTER TESTS FAILED:', err);
  process.exit(1);
});
