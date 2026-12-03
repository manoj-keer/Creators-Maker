/**
 * YouTube OAuth suite (Phase 10).
 *
 * Covers authorization URL + state, code exchange, refresh, revocation,
 * channel lookup, error classification, and credential helpers. Google
 * HTTP is fully mocked — no live calls. Deterministic throughout.
 */
import assert from 'node:assert/strict';
import { encryptTokenAtRest } from '../services/cryptoService.ts';
import {
  buildYoutubeAuthorizationUrl,
  decryptYoutubeCredentials,
  exchangeYoutubeCode,
  fetchOwnYoutubeChannel,
  isYoutubeTokenExpiring,
  parseYoutubeOAuthState,
  refreshYoutubeAccessToken,
  revokeYoutubeToken,
  toYoutubeError,
  YoutubeError,
} from '../services/youtubeOAuthService.ts';
import {
  createMockFetch,
  googleErrorResponse,
  jsonResponse,
} from './youtubeTestUtils.ts';

const TEST_KEY = 'yt-oauth-test-key-' + 'k'.repeat(48);

function setYoutubeEnv(): void {
  process.env.TOKEN_ENCRYPTION_KEY = TEST_KEY;
  delete process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
  process.env.YOUTUBE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
  process.env.YOUTUBE_CLIENT_SECRET = 'test-client-secret';
  process.env.YOUTUBE_REDIRECT_URI = 'http://localhost:3001/api/youtube/auth/callback';
}

function clearYoutubeEnv(): void {
  delete process.env.YOUTUBE_CLIENT_ID;
  delete process.env.YOUTUBE_CLIENT_SECRET;
  delete process.env.YOUTUBE_REDIRECT_URI;
}

async function runYoutubeOAuthTests(): Promise<void> {
  // O1: unconfigured env throws YOUTUBE_NOT_CONFIGURED (names only).
  {
    process.env.TOKEN_ENCRYPTION_KEY = TEST_KEY;
    clearYoutubeEnv();
    assert.throws(() => buildYoutubeAuthorizationUrl('ws-1'), (err: unknown) => {
      assert.ok(err instanceof YoutubeError);
      assert.equal(err.code, 'YOUTUBE_NOT_CONFIGURED');
      assert.equal(err.status, 503);
      assert.ok(err.detail?.includes('YOUTUBE_CLIENT_ID'));
      return true;
    });
    console.log('✓ O1 passed: unconfigured env fails closed');
  }

  // O2: authorization URL carries every required OAuth parameter.
  {
    setYoutubeEnv();
    const { url, state } = buildYoutubeAuthorizationUrl('ws-abc');
    const parsed = new URL(url);
    assert.equal(parsed.origin + parsed.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(parsed.searchParams.get('client_id'), 'test-client-id.apps.googleusercontent.com');
    assert.equal(parsed.searchParams.get('redirect_uri'), 'http://localhost:3001/api/youtube/auth/callback');
    assert.equal(parsed.searchParams.get('response_type'), 'code');
    assert.equal(parsed.searchParams.get('access_type'), 'offline');
    assert.equal(parsed.searchParams.get('prompt'), 'consent');
    const scope = parsed.searchParams.get('scope') || '';
    assert.ok(scope.includes('youtube.upload'));
    assert.ok(scope.includes('youtube.readonly'));
    assert.ok(scope.includes('yt-analytics.readonly'));
    assert.ok(state.length > 32);
    const decoded = parseYoutubeOAuthState(state);
    assert.equal(decoded.w, 'ws-abc');
    assert.ok(decoded.e > Date.now());
    console.log('✓ O2 passed: authorization URL + state round-trip');
  }

  // O3: state validation rejects missing/tampered/expired/malformed states.
  {
    assert.throws(() => parseYoutubeOAuthState(undefined), /Missing OAuth state/);
    assert.throws(() => parseYoutubeOAuthState('garbage-not-ciphertext'), (err: unknown) => {
      assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_INVALID_STATE');
      return true;
    });
    const { state } = buildYoutubeAuthorizationUrl('ws-x');
    const tampered = state.slice(0, -4) + 'AAAA';
    assert.throws(() => parseYoutubeOAuthState(tampered), YoutubeError);
    assert.throws(() => parseYoutubeOAuthState(state, Date.now() + 11 * 60 * 1000), (err: unknown) => {
      assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_STATE_EXPIRED');
      return true;
    });
    console.log('✓ O3 passed: state validation rejects forgeries');
  }

  // O4: code exchange posts the exact token form and parses the token set.
  {
    const fetchImpl = createMockFetch((url, init) => {
      assert.equal(url, 'https://oauth2.googleapis.com/token');
      assert.equal(init?.method, 'POST');
      const form = new URLSearchParams(init?.body as string);
      assert.equal(form.get('grant_type'), 'authorization_code');
      assert.equal(form.get('code'), 'auth-code-123');
      assert.equal(form.get('client_id'), 'test-client-id.apps.googleusercontent.com');
      assert.equal(form.get('client_secret'), 'test-client-secret');
      return jsonResponse({
        access_token: 'ya29.access', refresh_token: 'refresh-1',
        expires_in: 3600, scope: 'https://www.googleapis.com/auth/youtube.upload',
      });
    });
    const tokens = await exchangeYoutubeCode('auth-code-123', fetchImpl);
    assert.equal(tokens.accessToken, 'ya29.access');
    assert.equal(tokens.refreshToken, 'refresh-1');
    assert.ok(tokens.expiresAt instanceof Date);
    assert.equal(fetchImpl.calls.length, 1);
    console.log('✓ O4 passed: code exchange form + parsing');
  }

  // O5: exchange failures normalize to non-retriable auth errors.
  {
    const badGrant = createMockFetch(() =>
      jsonResponse({ error: 'invalid_grant', error_description: 'Bad code' }, 400)
    );
    await assert.rejects(exchangeYoutubeCode('bad', badGrant), (err: unknown) => {
      assert.ok(err instanceof YoutubeError);
      assert.equal(err.retriable, false);
      return true;
    });
    const noToken = createMockFetch(() => jsonResponse({ expires_in: 3600 }));
    await assert.rejects(exchangeYoutubeCode('x', noToken), /did not return an access token/);
    console.log('✓ O5 passed: exchange failures fail closed');
  }

  // O6: refresh preserves the previous refresh token when Google omits it.
  {
    const fetchImpl = createMockFetch((url, init) => {
      const form = new URLSearchParams(init?.body as string);
      assert.equal(form.get('grant_type'), 'refresh_token');
      assert.equal(form.get('refresh_token'), 'refresh-old');
      return jsonResponse({ access_token: 'ya29.new', expires_in: 3600 });
    });
    const out = await refreshYoutubeAccessToken('refresh-old', fetchImpl);
    assert.equal(out.accessToken, 'ya29.new');
    assert.equal(out.refreshToken, 'refresh-old');
    console.log('✓ O6 passed: refresh token preservation');
  }

  // O7: channel lookup resolves identity; missing channel is actionable.
  {
    const ok = createMockFetch((url, init) => {
      assert.ok(url.includes('/youtube/v3/channels?'));
      assert.ok(url.includes('mine=true'));
      assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer tok');
      return jsonResponse({
        items: [{ id: 'UC123', snippet: { title: 'My Channel', thumbnails: { default: { url: 'https://t/x.jpg' } } } }],
      });
    });
    const ch = await fetchOwnYoutubeChannel('tok', ok);
    assert.equal(ch.channelId, 'UC123');
    assert.equal(ch.channelTitle, 'My Channel');
    const none = createMockFetch(() => jsonResponse({ items: [] }));
    await assert.rejects(fetchOwnYoutubeChannel('tok', none), (err: unknown) => {
      assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_NO_CHANNEL');
      return true;
    });
    console.log('✓ O7 passed: channel lookup + no-channel guidance');
  }

  // O8: Google error classification (auth/quota/permanent/transient).
  {
    const e401 = await toYoutubeError(googleErrorResponse(401, 'authError', 'Invalid Credentials'), 'X');
    assert.equal(e401.code, 'YOUTUBE_AUTH_INVALID');
    assert.equal(e401.retriable, false);
    const quota = await toYoutubeError(googleErrorResponse(403, 'quotaExceeded', 'Quota exceeded'), 'X');
    assert.equal(quota.code, 'YOUTUBE_QUOTA_EXCEEDED');
    assert.equal(quota.status, 429);
    assert.equal(quota.retriable, false);
    const rate = await toYoutubeError(googleErrorResponse(403, 'rateLimitExceeded', 'Rate limited'), 'X');
    assert.equal(rate.code, 'YOUTUBE_QUOTA_EXCEEDED');
    const e500 = await toYoutubeError(googleErrorResponse(500, 'backendError', 'Backend hiccup'), 'FALLBACK');
    assert.equal(e500.code, 'FALLBACK');
    assert.equal(e500.retriable, true);
    const e404 = await toYoutubeError(googleErrorResponse(404, 'notFound', 'Gone'), 'X');
    assert.equal(e404.code, 'YOUTUBE_NOT_FOUND');
    const e400 = await toYoutubeError(googleErrorResponse(400, 'badRequest', 'Bad'), 'FALLBACK2');
    assert.equal(e400.status, 400);
    assert.equal(e400.retriable, false);
    console.log('✓ O8 passed: error classification');
  }

  // O9: expiry skew, credential decrypt, revocation best-effort.
  {
    assert.equal(isYoutubeTokenExpiring(null), true);
    assert.equal(isYoutubeTokenExpiring(new Date(Date.now() + 3600_000).toISOString()), false);
    assert.equal(isYoutubeTokenExpiring(new Date(Date.now() + 60_000).toISOString()), true);
    assert.equal(isYoutubeTokenExpiring('not-a-date'), true);
    const creds = decryptYoutubeCredentials({
      encrypted_access_token: encryptTokenAtRest('a1'),
      encrypted_refresh_token: encryptTokenAtRest('r1'),
    });
    assert.deepEqual(creds, { accessToken: 'a1', refreshToken: 'r1' });
    assert.throws(
      () => decryptYoutubeCredentials({ encrypted_access_token: 'junk', encrypted_refresh_token: '' }),
      (err: unknown) => {
        assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_TOKEN_UNREADABLE');
        return true;
      }
    );
    const okRevoke = createMockFetch(() => new Response(null, { status: 200 }));
    assert.equal(await revokeYoutubeToken('t', okRevoke), true);
    const failRevoke = createMockFetch(() => {
      throw new Error('network down');
    });
    assert.equal(await revokeYoutubeToken('t', failRevoke), false);
    console.log('✓ O9 passed: expiry, credentials, revocation');
  }

  // O10: token-endpoint 401 invalid_client (bad server credentials) is a
  // server-config error — never user-actionable "reconnect your channel".
  {
    setYoutubeEnv();
    const invalidClient = await toYoutubeError(
      jsonResponse({ error: 'invalid_client', error_description: 'Unauthorized' }, 401),
      'YOUTUBE_TOKEN_EXCHANGE_FAILED'
    );
    assert.equal(invalidClient.code, 'YOUTUBE_OAUTH_CLIENT_INVALID');
    assert.notEqual(invalidClient.code, 'YOUTUBE_AUTH_INVALID');
    assert.ok(!/reconnect your channel/i.test(invalidClient.message));
    assert.ok(/misconfigured|server configuration/i.test(invalidClient.message));
    assert.equal(invalidClient.status, 503);
    assert.equal(invalidClient.retriable, false);
    // End to end through the refresh call: same code, no credential material.
    const fetchImpl = createMockFetch(() =>
      jsonResponse({ error: 'invalid_client', error_description: 'Unauthorized' }, 401)
    );
    await assert.rejects(refreshYoutubeAccessToken('refresh-probe', fetchImpl), (err: unknown) => {
      assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_OAUTH_CLIENT_INVALID');
      assert.ok(!/refresh-probe|test-client-secret/i.test(JSON.stringify(err)));
      return true;
    });
    console.log('✓ O10 passed: invalid_client is a server-config error');
  }

  // O11: transient Google 5xx on the token endpoint stays retriable (so
  // callers never mark a still-valid authorization as expired).
  {
    setYoutubeEnv();
    const fetchImpl = createMockFetch(() =>
      jsonResponse(
        { error: { code: 503, message: 'Backend hiccup', errors: [{ reason: 'backendError' }] } },
        503
      )
    );
    await assert.rejects(refreshYoutubeAccessToken('refresh-probe', fetchImpl), (err: unknown) => {
      assert.ok(err instanceof YoutubeError);
      assert.equal(err.retriable, true);
      assert.notEqual(err.code, 'YOUTUBE_AUTH_INVALID');
      return true;
    });
    // Permanent grant death still fails closed (reconnect IS the remedy).
    const deadGrant = createMockFetch(() =>
      jsonResponse({ error: 'invalid_grant', error_description: 'revoked' }, 400)
    );
    await assert.rejects(refreshYoutubeAccessToken('refresh-dead', deadGrant), (err: unknown) => {
      assert.ok(err instanceof YoutubeError && err.retriable === false);
      return true;
    });
    console.log('✓ O11 passed: transient 5xx stays retriable, dead grants fail closed');
  }

  console.log('\n✅ ALL YOUTUBE OAUTH TESTS PASSED!\n');
}

runYoutubeOAuthTests()
  .finally(() => clearYoutubeEnv())
  .catch((err) => {
    console.error('\n❌ YOUTUBE OAUTH TESTS FAILED:', err);
    process.exit(1);
  });
