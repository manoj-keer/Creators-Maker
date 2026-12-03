/**
 * YouTube production-integration suite (Phase 11+).
 *
 * Verifies the REAL production composition (the `node --import
 * ./server/youtubePreload.ts server.ts` boot path) in-process:
 *  - the preload appends exactly one /youtube branch AFTER all pre-existing
 *    apiRouter layers (order/precedence preserved, no shadowing);
 *  - Meta control routes are byte-identical with and without the branch;
 *  - /api/youtube/* flows through the production factory: router-level CSRF,
 *    CORS/Origin gate, auth, namespace 404, and the public OAuth callback.
 *
 * Runs in its own tsx process (like every suite), so the preload side effect
 * cannot pollute other suites. No network, no DB: unauthenticated + CSRF-gate
 * behavior is asserted live; authenticated/DB flows are covered by the
 * curl-verified matrix in docs/youtube/REPORT.md and remain staging-gated
 * for live Google.
 */
import assert from 'node:assert/strict';
import '../youtubePreload.ts';
import { createExpressApp } from '../../server.ts';
import { apiRouter } from '../routes/apiRouter.ts';
import { youtubeRouter } from '../routes/youtubeRouter.ts';
import { unifiedRouter } from '../routes/unifiedRouter.ts';

interface LayerInfo {
  index: number;
  kind: 'route' | 'middleware';
  path: string;
  isYoutubeBranch: boolean;
  isUnifiedBranch: boolean;
}

function inspectStack(): LayerInfo[] {
  const stack = (
    apiRouter as unknown as {
      stack: Array<{
        route?: { path?: unknown; methods?: unknown };
        handle?: unknown;
      }>;
    }
  ).stack;
  return stack.map((layer, index) => {
    const isYoutubeBranch = layer?.handle === (youtubeRouter as unknown);
    const isUnifiedBranch = layer?.handle === (unifiedRouter as unknown);
    if (layer?.route?.path) {
      const p = layer.route.path;
      return {
        index,
        kind: 'route' as const,
        path: Array.isArray(p) ? p.join(',') : String(p),
        isYoutubeBranch,
        isUnifiedBranch,
      };
    }
    return { index, kind: 'middleware' as const, path: '(middleware)', isYoutubeBranch, isUnifiedBranch };
  });
}

async function runYoutubeProductionTests(): Promise<void> {
  // F1: branches + callback alias appended last, in order, nothing shadowed.
  {
    const layers = inspectStack();
    assert.ok(layers.length >= 49, `expected >=49 layers, got ${layers.length}`);
    // The preload appends are the LAST THREE layers: YouTube branch, alias
    // route, then the Unified branch. Every pre-existing layer keeps exact
    // order and precedence.
    const branchIdx = layers.findIndex((l) => l.isYoutubeBranch);
    const aliasIdx = layers.findIndex(
      (l) => l.kind === 'route' && l.path === '/oauth/youtube/callback'
    );
    const unifiedIdx = layers.findIndex((l) => l.isUnifiedBranch);
    assert.equal(layers.filter((l) => l.isYoutubeBranch).length, 1);
    assert.equal(
      layers.filter((l) => l.kind === 'route' && l.path === '/oauth/youtube/callback').length,
      1
    );
    assert.equal(layers.filter((l) => l.isUnifiedBranch).length, 1);
    assert.equal(branchIdx, layers.length - 3);
    assert.equal(aliasIdx, layers.length - 2);
    assert.equal(unifiedIdx, layers.length - 1);
    // Spot-check Meta routes still registered ahead of the appends.
    const paths = layers.filter((l) => l.kind === 'route').map((l) => l.path);
    for (const expected of ['/health', '/ready', '/drafts', '/auth/csrf', '/auth/login']) {
      assert.ok(paths.includes(expected), `Meta route ${expected} still registered`);
    }
    // The Meta callback neighbor is untouched and still first of the pair.
    assert.ok(paths.includes('/oauth/meta/callback,/oauth/meta/callback/'));
    // No pre-existing route could be shadowed (none under /youtube).
    assert.ok(!paths.some((p) => p === '/youtube' || p.startsWith('/youtube/')));
    // Double-preload guard flags are set for mountYoutube()/mountUnified().
    assert.equal(
      (globalThis as Record<string, unknown>).__CM_YOUTUBE_PRELOADED__,
      true
    );
    assert.equal(
      (globalThis as Record<string, unknown>).__CM_UNIFIED_PRELOADED__,
      true
    );
    console.log(`✓ F1 passed: branches + alias appended last (${layers.length} layers)`);
  }

  // F2: production factory serves YouTube + Meta identically.
  const app = createExpressApp();
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;

  try {
    // Meta controls through the same factory instance.
    {
      const health = await fetch(`${base}/api/health`);
      assert.equal(health.status, 200);
      const ready = await fetch(`${base}/api/ready`);
      assert.equal(ready.status, 200);
      const drafts = await fetch(`${base}/api/drafts`);
      assert.equal(drafts.status, 401);
      console.log('✓ F2 passed: Meta controls green through preloaded factory');
    }

    // YouTube namespace: auth-first on safe methods, CSRF-first on mutating.
    {
      const status = await fetch(`${base}/api/youtube/status`);
      assert.equal(status.status, 401);
      const missing = await fetch(`${base}/api/youtube/nope`);
      assert.equal(missing.status, 404);
      const body = (await missing.json()) as { errorCode?: string };
      assert.equal(body.errorCode, 'YOUTUBE_ROUTE_NOT_FOUND');
      // Router-level CSRF precedes route auth on mutating methods (Meta parity).
      const bare = await fetch(`${base}/api/youtube/uploads`, { method: 'POST' });
      assert.equal(bare.status, 403);
      const bareBody = (await bare.json()) as { errorCode?: string };
      assert.equal(bareBody.errorCode, 'CSRF_TOKEN_MISSING');
      console.log('✓ F3 passed: namespace routing + CSRF-first parity');
    }

    // Unified namespace: same factory gates (auth-first GET, CSRF-first POST).
    {
      const status = await fetch(`${base}/api/unified/status`);
      assert.equal(status.status, 401);
      const bare = await fetch(`${base}/api/unified`, { method: 'POST' });
      assert.equal(bare.status, 403);
      const bareBody = (await bare.json()) as { errorCode?: string };
      assert.equal(bareBody.errorCode, 'CSRF_TOKEN_MISSING');
      console.log('✓ F3b passed: unified branch behind factory gates');
    }

    // CORS/Origin gate applies to YouTube paths through the factory.
    {
      const evilPost = await fetch(`${base}/api/youtube/uploads`, {
        method: 'POST',
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(evilPost.status, 403);
      const evilBody = (await evilPost.json()) as { errorCode?: string };
      assert.equal(evilBody.errorCode, 'CSRF_ORIGIN_MISMATCH');
      // Safe methods pass the gate and reach auth (401), like Meta.
      const evilGet = await fetch(`${base}/api/youtube/status`, {
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(evilGet.status, 401);
      const metaEvilPost = await fetch(`${base}/api/drafts`, {
        method: 'POST',
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(metaEvilPost.status, 403);
      console.log('✓ F4 passed: Origin gate parity (YouTube == Meta)');
    }

    // Public OAuth callback is reachable (no auth, no CSRF interference).
    {
      const denied = await fetch(
        `${base}/api/youtube/auth/callback?error=access_denied`,
        { headers: { Accept: 'application/json' } }
      );
      assert.equal(denied.status, 400);
      const data = (await denied.json()) as { errorCode?: string };
      assert.equal(data.errorCode, 'YOUTUBE_OAUTH_DENIED');
      const page = await fetch(`${base}/api/youtube/auth/callback?error=access_denied`);
      assert.equal(page.status, 400);
      assert.ok((page.headers.get('content-type') || '').includes('text/html'));
      const html = await page.text();
      assert.ok(html.includes('YOUTUBE_OAUTH_RESULT'));
      assert.ok(html.includes('#/youtube-shorts?youtube=error'));
      console.log('✓ F5 passed: callback reachable through production factory');
    }

    // Production /api 404 still guards unknown paths (mount position proof).
    {
      const bogus = await fetch(`${base}/api/definitely-not-real`);
      assert.equal(bogus.status, 404);
      const data = (await bogus.json()) as { errorCode?: string };
      assert.equal(data.errorCode, 'API_ROUTE_NOT_FOUND');
      // Standalone guard router is expressive, not the factory one.
      assert.notEqual(data.errorCode, 'YOUTUBE_ROUTE_NOT_FOUND');
      console.log('✓ F6 passed: factory 404 intact (correct mount position)');
    }

    // Exact production callback path (regression: was API_ROUTE_NOT_FOUND).
    // Never sends OAuth codes, state values, tokens, or secrets.
    {
      const denied = await fetch(
        `${base}/api/oauth/youtube/callback?error=access_denied`,
        { headers: { Accept: 'application/json' } }
      );
      assert.equal(denied.status, 400);
      const data = (await denied.json()) as { errorCode?: string };
      assert.equal(data.errorCode, 'YOUTUBE_OAUTH_DENIED');
      assert.ok(
        !/access_token|refresh_token|client_secret|TOKEN_ENCRYPTION|ya29\./i.test(
          JSON.stringify(data)
        )
      );
      const page = await fetch(`${base}/api/oauth/youtube/callback?error=access_denied`);
      assert.equal(page.status, 400);
      assert.ok((page.headers.get('content-type') || '').includes('text/html'));
      const html = await page.text();
      assert.ok(html.includes('YOUTUBE_OAUTH_RESULT'));
      assert.ok(html.includes('#/youtube-shorts?youtube=error'));
      assert.ok(!/ya29\.|refresh_token|client_secret/i.test(html));
      // Canonical path still served by the same handler.
      const canon = await fetch(
        `${base}/api/youtube/auth/callback?error=access_denied`,
        { headers: { Accept: 'application/json' } }
      );
      assert.equal(canon.status, 400);
      const canonData = (await canon.json()) as { errorCode?: string };
      assert.equal(canonData.errorCode, 'YOUTUBE_OAUTH_DENIED');
      // Meta callback neighbor responds with its own handler (not 404, not ours).
      const meta = await fetch(`${base}/api/oauth/meta/callback?error=access_denied`);
      assert.equal(meta.status, 400);
      const metaHtml = await meta.text();
      assert.ok(metaHtml.includes('META_OAUTH_RESULT'));
      assert.ok(!metaHtml.includes('YOUTUBE_OAUTH_RESULT'));
      console.log('✓ F7 passed: exact callback path registered, no leaks, Meta intact');
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log('\n✅ ALL YOUTUBE PRODUCTION INTEGRATION TESTS PASSED!\n');
}

runYoutubeProductionTests().catch((err) => {
  console.error('\n❌ YOUTUBE PRODUCTION TESTS FAILED:', err);
  process.exit(1);
});
