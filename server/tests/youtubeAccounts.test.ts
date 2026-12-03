/**
 * YouTube account credential suite (Phase 10).
 *
 * Covers access-token resolution: fresh passthrough (zero Google calls),
 * expiry refresh + rotation persistence, missing refresh tokens, unknown
 * accounts, refresh failures, and unreadable ciphertext. Fake DB + mocked
 * Google token endpoint — no live calls. Deterministic.
 */
import assert from 'node:assert/strict';
import { decryptTokenAtRest, encryptTokenAtRest } from '../services/cryptoService.ts';
import { resolveYoutubeAccountAccess } from '../services/youtubeAccountAccess.ts';
import { YoutubeError } from '../services/youtubeOAuthService.ts';
import {
  getYoutubeAccountById,
  upsertYoutubeAccount,
} from '../db/youtubeRepository.ts';
import {
  createFakeYoutubeDb,
  createMockFetch,
  jsonResponse,
} from './youtubeTestUtils.ts';

const TEST_KEY = 'yt-acct-test-key-' + 'k'.repeat(48);

async function seedAccount(
  db: ReturnType<typeof createFakeYoutubeDb>,
  overrides: Partial<{
    accessToken: string;
    refreshToken: string;
    expiresAt: Date | null;
  }> = {}
) {
  return upsertYoutubeAccount(
    {
      workspaceId: 'ws-test',
      channelId: 'UC_test_channel',
      channelTitle: 'Test Channel',
      channelThumbnail: '',
      encryptedAccessToken: encryptTokenAtRest(overrides.accessToken ?? 'access-fresh'),
      encryptedRefreshToken: overrides.refreshToken === undefined
        ? encryptTokenAtRest('refresh-1')
        : overrides.refreshToken
          ? encryptTokenAtRest(overrides.refreshToken)
          : '',
      tokenExpiresAt: overrides.expiresAt === undefined ? new Date(Date.now() + 3600_000) : overrides.expiresAt,
      scopes: 'https://www.googleapis.com/auth/youtube.upload',
    },
    db
  );
}

async function runYoutubeAccountTests(): Promise<void> {
  process.env.TOKEN_ENCRYPTION_KEY = TEST_KEY;
  delete process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
  process.env.YOUTUBE_CLIENT_ID = 'id';
  process.env.YOUTUBE_CLIENT_SECRET = 'secret';
  process.env.YOUTUBE_REDIRECT_URI = 'http://localhost/cb';

  // A1: fresh token passes through with zero Google calls.
  {
    const db = createFakeYoutubeDb();
    const account = await seedAccount(db);
    const fetchImpl = createMockFetch(() => {
      throw new Error('must not call Google for a fresh token');
    });
    const access = await resolveYoutubeAccountAccess('ws-test', account.id, { db, fetchImpl });
    assert.equal(access.accessToken, 'access-fresh');
    assert.equal(access.channelId, 'UC_test_channel');
    assert.equal(fetchImpl.calls.length, 0);
    console.log('✓ A1 passed: fresh token passthrough');
  }

  // A2: expiring token refreshes and rotated credentials persist encrypted.
  {
    const db = createFakeYoutubeDb();
    const account = await seedAccount(db, {
      accessToken: 'access-stale',
      refreshToken: 'refresh-1',
      expiresAt: new Date(Date.now() - 1000),
    });
    const fetchImpl = createMockFetch(() =>
      jsonResponse({ access_token: 'access-new', refresh_token: 'refresh-2', expires_in: 3600 })
    );
    const access = await resolveYoutubeAccountAccess('ws-test', account.id, { db, fetchImpl });
    assert.equal(access.accessToken, 'access-new');
    assert.equal(fetchImpl.calls.length, 1);
    const stored = await getYoutubeAccountById('ws-test', account.id, db);
    assert.ok(stored);
    assert.equal(decryptTokenAtRest(stored!.encrypted_access_token), 'access-new');
    assert.equal(decryptTokenAtRest(stored!.encrypted_refresh_token), 'refresh-2');
    assert.ok(Date.parse(stored!.token_expires_at as string) > Date.now());
    assert.equal(stored!.connection_status, 'connected');
    console.log('✓ A2 passed: refresh + encrypted rotation persistence');
  }

  // A3: expired without refresh token → actionable auth error + marked row.
  {
    const db = createFakeYoutubeDb();
    const account = await seedAccount(db, {
      accessToken: 'stale', refreshToken: '', expiresAt: new Date(Date.now() - 1000),
    });
    const fetchImpl = createMockFetch(() => {
      throw new Error('must not call Google without a refresh token');
    });
    await assert.rejects(
      resolveYoutubeAccountAccess('ws-test', account.id, { db, fetchImpl }),
      (err: unknown) => {
        assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_AUTH_INVALID');
        assert.equal(err.status, 401);
        return true;
      }
    );
    const stored = await getYoutubeAccountById('ws-test', account.id, db);
    assert.equal(stored!.connection_status, 'expired');
    console.log('✓ A3 passed: missing refresh token fails closed');
  }

  // A4: unknown account / wrong workspace → not found (IDOR-safe).
  {
    const db = createFakeYoutubeDb();
    const account = await seedAccount(db);
    const fetchImpl = createMockFetch(() => {
      throw new Error('must not call Google for unknown accounts');
    });
    await assert.rejects(
      resolveYoutubeAccountAccess('ws-test', 'yta_missing', { db, fetchImpl }),
      /no longer connected/
    );
    await assert.rejects(
      resolveYoutubeAccountAccess('ws-other', account.id, { db, fetchImpl }),
      /no longer connected/
    );
    console.log('✓ A4 passed: account scoping');
  }

  // A5: refresh rejection marks the account expired (reconnect prompt).
  {
    const db = createFakeYoutubeDb();
    const account = await seedAccount(db, {
      accessToken: 'stale', refreshToken: 'refresh-revoked',
      expiresAt: new Date(Date.now() - 1000),
    });
    const fetchImpl = createMockFetch(() =>
      jsonResponse({ error: 'invalid_grant', error_description: 'revoked' }, 400)
    );
    await assert.rejects(
      resolveYoutubeAccountAccess('ws-test', account.id, { db, fetchImpl }),
      YoutubeError
    );
    const stored = await getYoutubeAccountById('ws-test', account.id, db);
    assert.equal(stored!.connection_status, 'expired');
    console.log('✓ A5 passed: refresh failure marks account');
  }

  // A6: unreadable ciphertext → reconnect guidance (never a crash).
  {
    const db = createFakeYoutubeDb();
    await seedAccount(db);
    const only = [...db.accounts.values()][0];
    only.encrypted_access_token = 'definitely-not-ciphertext';
    const fetchImpl = createMockFetch(() => {
      throw new Error('must not call Google with unreadable tokens');
    });
    await assert.rejects(
      resolveYoutubeAccountAccess('ws-test', only.id as string, { db, fetchImpl }),
      (err: unknown) => {
        assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_TOKEN_UNREADABLE');
        return true;
      }
    );
    console.log('✓ A6 passed: unreadable ciphertext handling');
  }

  // A7: server-credential rejection (401 invalid_client) never marks the
  // stored authorization expired — the user's grant is valid; the server
  // cannot authenticate. Surfaced error must not say "reconnect".
  {
    const db = createFakeYoutubeDb();
    const account = await seedAccount(db, {
      accessToken: 'stale', refreshToken: 'refresh-still-valid',
      expiresAt: new Date(Date.now() - 1000),
    });
    const fetchImpl = createMockFetch(() =>
      jsonResponse({ error: 'invalid_client', error_description: 'Unauthorized' }, 401)
    );
    await assert.rejects(
      resolveYoutubeAccountAccess('ws-test', account.id, { db, fetchImpl }),
      (err: unknown) => {
        assert.ok(err instanceof YoutubeError && err.code === 'YOUTUBE_OAUTH_CLIENT_INVALID');
        assert.ok(!/reconnect your channel/i.test(err.message));
        assert.ok(!/refresh-still-valid/i.test(JSON.stringify(err)));
        return true;
      }
    );
    const stored = await getYoutubeAccountById('ws-test', account.id, db);
    assert.equal(stored!.connection_status, 'connected');
    assert.equal(stored!.last_error, null);
    assert.equal(decryptTokenAtRest(stored!.encrypted_refresh_token), 'refresh-still-valid');
    console.log('✓ A7 passed: invalid_client never marks authorization expired');
  }

  // A8: transient Google 5xx during refresh never marks expired and leaves
  // stored tokens untouched (next attempt self-heals).
  {
    const db = createFakeYoutubeDb();
    const account = await seedAccount(db, {
      accessToken: 'stale', refreshToken: 'refresh-still-valid',
      expiresAt: new Date(Date.now() - 1000),
    });
    const fetchImpl = createMockFetch(() =>
      jsonResponse(
        { error: { code: 503, message: 'Backend hiccup', errors: [{ reason: 'backendError' }] } },
        503
      )
    );
    await assert.rejects(
      resolveYoutubeAccountAccess('ws-test', account.id, { db, fetchImpl }),
      (err: unknown) => {
        assert.ok(err instanceof YoutubeError && err.retriable === true);
        return true;
      }
    );
    const stored = await getYoutubeAccountById('ws-test', account.id, db);
    assert.equal(stored!.connection_status, 'connected');
    assert.equal(stored!.last_error, null);
    assert.equal(decryptTokenAtRest(stored!.encrypted_access_token), 'stale');
    assert.equal(decryptTokenAtRest(stored!.encrypted_refresh_token), 'refresh-still-valid');
    console.log('✓ A8 passed: transient refresh failure never marks expired');
  }

  console.log('\n✅ ALL YOUTUBE ACCOUNT TESTS PASSED!\n');
}

runYoutubeAccountTests().catch((err) => {
  console.error('\n❌ YOUTUBE ACCOUNT TESTS FAILED:', err);
  process.exit(1);
});
