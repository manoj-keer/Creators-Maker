import assert from 'node:assert/strict';
import { dbRepository } from '../db/repository.ts';
import { metaOAuthService } from '../services/metaOAuthService.ts';
import { decryptTokenAtRest, encryptTokenAtRest } from '../services/cryptoService.ts';
import {
  classifyPublishingAuthFailure,
  classifyTokenHealth,
  getLastSweepSummaryForHealth,
  metaTokenLifecycleService,
  recordLifecycleSweepErrorForHealth,
} from '../services/metaTokenLifecycleService.ts';
import { parseMetaGraphApiError } from '../services/publishingService.ts';

const APP_ID = '123456789012345';
const APP_SECRET = 'lifecycle_test_secret';
const TEST_ENCRYPTION_KEY = 'token-lifecycle-test-encryption-key-32b!';

function setupEnv() {
  delete process.env.DATABASE_URL;
  process.env.META_APP_ID = APP_ID;
  process.env.META_APP_SECRET = APP_SECRET;
  process.env.TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
  delete process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function futureTs(days: number): number {
  return Math.floor(Date.now() / 1000) + days * 24 * 60 * 60;
}

function pastTs(days: number): number {
  return Math.floor(Date.now() / 1000) - days * 24 * 60 * 60;
}

async function runTokenLifecycleTests() {
  console.log('\n=== Running Token Lifecycle Regression Suite ===\n');
  const originalFetch = globalThis.fetch;
  setupEnv();
  metaTokenLifecycleService.__resetGuardsForTests();

  try {
    const bundle = await dbRepository.ensureDefaultStudioAccount();
    const wks = bundle.workspace.id;

    // ------------------------------------------------------------------
    // L1: valid token -> healthy; metadata persisted; no secrets leaked
    // ------------------------------------------------------------------
    {
      await dbRepository.upsertSocialAccount(wks, 'facebook', {
        status: 'connected',
        platformAccountId: '111',
        selectedFacebookPageId: '111',
        selectedFacebookPageName: 'Test Page',
        availablePages: [],
        grantedScopes: ['pages_show_list', 'pages_manage_posts'],
        encryptedUserAccessToken: encryptTokenAtRest('user_token_L1'),
        encryptedPageAccessToken: encryptTokenAtRest('page_token_L1'),
        tokenType: 'PAGE',
        tokenExpiresAt: null,
        metaAppId: APP_ID,
        lastValidatedAt: null,
        lastRefreshAttemptAt: null,
        lastRefreshResult: null,
        lastErrorMessage: null,
      });
      globalThis.fetch = (async (url: unknown) => {
        const u = String(url);
        // Note: input_token is sent to Meta by design (query param); the
        // no-leak guarantee covers logs, results, and diagnostics instead.
        if (u.includes('/debug_token')) {
          return jsonResponse({
            data: {
              app_id: APP_ID,
              type: 'PAGE',
              is_valid: true,
              expires_at: 0,
              data_access_expires_at: futureTs(60),
              scopes: ['pages_show_list', 'pages_manage_posts'],
            },
          });
        }
        throw new Error(`unexpected fetch: ${u}`);
      }) as typeof fetch;

      const result = await metaTokenLifecycleService.validateConnection(wks, 'facebook');
      assert.equal(result.status, 'healthy');
      assert.equal(result.requiresReconnect, false);
      assert.equal(result.expiresAtIso, null); // never invent expiry
      assert.ok(result.dataAccessExpiresAtIso);
      // No secrets in the returned object
      assert.ok(!JSON.stringify(result).includes('page_token_L1'));
      assert.ok(!JSON.stringify(result).includes(APP_SECRET));
      const rows = await dbRepository.listSocialAccounts(wks);
      const fb = rows.find((a) => a.platform === 'facebook')!;
      assert.equal(fb.status, 'connected');
      assert.ok(fb.lastValidatedAt);
      assert.equal(fb.tokenExpiresAt, null);
      globalThis.fetch = originalFetch;
      console.log('✓ L1 passed: valid token validates healthy, no invented expiry, no secrets leaked');
    }

    // ------------------------------------------------------------------
    // L2: expired token -> expired + refreshable, reconnect guidance stored
    // ------------------------------------------------------------------
    {
      await dbRepository.upsertSocialAccount(wks, 'facebook', {
        status: 'connected',
        encryptedUserAccessToken: encryptTokenAtRest('user_token_L2'),
        encryptedPageAccessToken: null,
        tokenType: 'USER',
        lastErrorMessage: null,
        lastValidatedAt: null,
        lastRefreshAttemptAt: null,
        lastRefreshResult: null,
      });
      globalThis.fetch = (async (url: unknown) => {
        if (String(url).includes('/debug_token')) {
          return jsonResponse({
            data: {
              app_id: APP_ID,
              type: 'USER',
              is_valid: true,
              expires_at: pastTs(1),
              data_access_expires_at: futureTs(30),
              scopes: ['pages_show_list', 'pages_manage_posts'],
            },
          });
        }
        throw new Error('unexpected fetch');
      }) as typeof fetch;

      const result = await metaTokenLifecycleService.validateConnection(wks, 'facebook');
      assert.equal(result.status, 'expired');
      assert.equal(result.refreshable, true);
      const rows = await dbRepository.listSocialAccounts(wks);
      const fb = rows.find((a) => a.platform === 'facebook')!;
      assert.equal(fb.status, 'expired');
      assert.ok(fb.lastErrorMessage?.includes('automatic refresh'));
      globalThis.fetch = originalFetch;
      console.log('✓ L2 passed: expired token marked expired with refresh guidance');
    }

    // ------------------------------------------------------------------
    // L3+L9: refresh success rotates encrypted tokens (decryptable, new expiry)
    // ------------------------------------------------------------------
    {
      await dbRepository.upsertSocialAccount(wks, 'facebook', {
        status: 'expired',
        platformAccountId: '111',
        selectedFacebookPageId: '111',
        selectedFacebookPageName: 'Test Page',
        encryptedUserAccessToken: encryptTokenAtRest('old_user_token_L3'),
        encryptedPageAccessToken: encryptTokenAtRest('old_page_token_L3'),
        tokenType: 'PAGE',
        tokenExpiresAt: new Date(pastTs(1) * 1000).toISOString(),
        tokenIssuedAt: new Date(pastTs(60) * 1000).toISOString(),
        metaAppId: APP_ID,
        lastValidatedAt: null,
        lastRefreshAttemptAt: null,
        lastRefreshResult: null,
        lastErrorMessage: 'expired',
      });
      globalThis.fetch = (async (url: unknown) => {
        const u = String(url);
        if (u.includes('/oauth/access_token') && u.includes('fb_exchange_token')) {
          return jsonResponse({ access_token: 'fresh_user_token_L3', expires_in: 5184000 });
        }
        if (u.includes('/debug_token')) {
          return jsonResponse({
            data: {
              app_id: APP_ID,
              type: 'USER',
              is_valid: true,
              expires_at: futureTs(60),
              data_access_expires_at: futureTs(80),
              scopes: ['pages_show_list', 'pages_manage_posts'],
            },
          });
        }
        if (u.includes('/me/accounts')) {
          return jsonResponse({
            data: [
              { id: '111', name: 'Test Page', category: 'Test', access_token: 'fresh_page_token_L3' },
            ],
          });
        }
        throw new Error(`unexpected fetch: ${u}`);
      }) as typeof fetch;

      const refresh = await metaTokenLifecycleService.refreshConnection(wks, 'facebook', { force: true });
      assert.equal(refresh.refreshed, true);
      assert.equal(refresh.reason, 'refreshed');
      const rows = await dbRepository.listSocialAccounts(wks);
      const fb = rows.find((a) => a.platform === 'facebook')!;
      assert.equal(fb.status, 'connected');
      assert.equal(fb.lastErrorMessage, null);
      // L9: rotated values decrypt to the fresh tokens with the current key
      assert.equal(decryptTokenAtRest(fb.encryptedUserAccessToken!), 'fresh_user_token_L3');
      assert.equal(decryptTokenAtRest(fb.encryptedPageAccessToken!), 'fresh_page_token_L3');
      assert.ok(fb.tokenExpiresAt && new Date(fb.tokenExpiresAt).getTime() > Date.now());
      assert.equal(fb.lastRefreshResult, 'success:rotated via fb_exchange_token');
      globalThis.fetch = originalFetch;
      console.log('✓ L3+L9 passed: refresh rotates tokens; new ciphertext decrypts to fresh tokens');
    }

    // ------------------------------------------------------------------
    // L4: refresh failure preserves the working token untouched
    // ------------------------------------------------------------------
    {
      await dbRepository.upsertSocialAccount(wks, 'facebook', {
        status: 'connected',
        encryptedUserAccessToken: encryptTokenAtRest('working_user_token_L4'),
        encryptedPageAccessToken: null,
        tokenType: 'USER',
        lastRefreshAttemptAt: null,
        lastRefreshResult: null,
        lastErrorMessage: null,
      });
      globalThis.fetch = (async (url: unknown) => {
        const u = String(url);
        if (u.includes('/oauth/access_token')) {
          return jsonResponse(
            { error: { message: 'Invalid grant.', code: 190 } },
            400
          );
        }
        if (u.includes('/debug_token')) {
          return jsonResponse({
            data: {
              app_id: APP_ID,
              type: 'USER',
              is_valid: true,
              expires_at: pastTs(1),
              scopes: ['pages_show_list', 'pages_manage_posts'],
            },
          });
        }
        throw new Error(`unexpected fetch: ${u}`);
      }) as typeof fetch;

      const refresh = await metaTokenLifecycleService.refreshConnection(wks, 'facebook', { force: true });
      assert.equal(refresh.refreshed, false);
      assert.equal(refresh.reason, 'failed');
      const rows = await dbRepository.listSocialAccounts(wks);
      const fb = rows.find((a) => a.platform === 'facebook')!;
      // Old token preserved byte-for-byte
      assert.equal(decryptTokenAtRest(fb.encryptedUserAccessToken!), 'working_user_token_L4');
      assert.ok(fb.lastRefreshResult?.startsWith('failed'));
      assert.ok(fb.lastRefreshAttemptAt);
      globalThis.fetch = originalFetch;
      console.log('✓ L4 passed: failed refresh keeps the stored token untouched + records attempt');
    }

    // ------------------------------------------------------------------
    // L5: candidate failing debug verification is never written
    // ------------------------------------------------------------------
    {
      await dbRepository.upsertSocialAccount(wks, 'facebook', {
        status: 'connected',
        encryptedUserAccessToken: encryptTokenAtRest('working_user_token_L5'),
        encryptedPageAccessToken: null,
        tokenType: 'USER',
        lastRefreshAttemptAt: null,
        lastRefreshResult: null,
      });
      globalThis.fetch = (async (url: unknown) => {
        const u = String(url);
        if (u.includes('/oauth/access_token')) {
          return jsonResponse({ access_token: 'bogus_candidate_L5', expires_in: 100 });
        }
        if (u.includes('/debug_token')) {
          return jsonResponse({
            data: { app_id: APP_ID, type: 'USER', is_valid: false, expires_at: 0, scopes: [] },
          });
        }
        throw new Error(`unexpected fetch: ${u}`);
      }) as typeof fetch;

      const refresh = await metaTokenLifecycleService.refreshConnection(wks, 'facebook', { force: true });
      assert.equal(refresh.refreshed, false);
      const rows = await dbRepository.listSocialAccounts(wks);
      const fb = rows.find((a) => a.platform === 'facebook')!;
      assert.equal(decryptTokenAtRest(fb.encryptedUserAccessToken!), 'working_user_token_L5');
      globalThis.fetch = originalFetch;
      console.log('✓ L5 passed: unverified candidate token is rejected, stored token kept');
    }

    // ------------------------------------------------------------------
    // L6: revoked permissions detected separately (permission_lost)
    // ------------------------------------------------------------------
    {
      await dbRepository.upsertSocialAccount(wks, 'facebook', {
        status: 'connected',
        encryptedUserAccessToken: encryptTokenAtRest('user_token_L6'),
        encryptedPageAccessToken: null,
        tokenType: 'USER',
        lastErrorMessage: null,
        lastValidatedAt: null,
      });
      globalThis.fetch = (async (url: unknown) => {
        if (String(url).includes('/debug_token')) {
          return jsonResponse({
            data: {
              app_id: APP_ID,
              type: 'USER',
              is_valid: true,
              expires_at: futureTs(50),
              scopes: ['pages_show_list'], // pages_manage_posts revoked
            },
          });
        }
        throw new Error('unexpected fetch');
      }) as typeof fetch;

      const result = await metaTokenLifecycleService.validateConnection(wks, 'facebook');
      assert.equal(result.status, 'permission_lost');
      assert.equal(result.requiresReconnect, true);
      assert.deepEqual(result.missingScopes, ['pages_manage_posts']);
      const rows = await dbRepository.listSocialAccounts(wks);
      assert.equal(rows.find((a) => a.platform === 'facebook')!.status, 'error');
      globalThis.fetch = originalFetch;
      console.log('✓ L6 passed: revoked permission -> permission_lost with missing scope named');
    }

    // ------------------------------------------------------------------
    // L7: wrong App ID detected (token for another app)
    // ------------------------------------------------------------------
    {
      await dbRepository.upsertSocialAccount(wks, 'instagram', {
        status: 'connected',
        encryptedUserAccessToken: encryptTokenAtRest('suat_wrong_app_L7'),
        encryptedPageAccessToken: null,
        tokenType: 'SYSTEM_USER',
        lastErrorMessage: null,
        lastValidatedAt: null,
      });
      globalThis.fetch = (async (url: unknown) => {
        if (String(url).includes('/debug_token')) {
          return jsonResponse({
            data: {
              app_id: '999999999999999',
              type: 'SYSTEM_USER',
              is_valid: true,
              expires_at: 0,
              scopes: ['instagram_basic', 'instagram_content_publish'],
            },
          });
        }
        throw new Error('unexpected fetch');
      }) as typeof fetch;

      const result = await metaTokenLifecycleService.validateConnection(wks, 'instagram');
      assert.equal(result.status, 'wrong_app');
      assert.equal(result.requiresReconnect, true);
      const rows = await dbRepository.listSocialAccounts(wks);
      const ig = rows.find((a) => a.platform === 'instagram')!;
      assert.equal(ig.status, 'error');
      assert.ok(ig.lastErrorMessage?.includes('different Meta app'));
      // SUAT refresh is not supported: validate-only, no exchange attempted
      let exchangeAttempted = false;
      globalThis.fetch = (async (url: unknown) => {
        const u = String(url);
        if (u.includes('fb_exchange_token')) exchangeAttempted = true;
        if (u.includes('/debug_token')) {
          return jsonResponse({
            data: {
              app_id: APP_ID,
              type: 'SYSTEM_USER',
              is_valid: true,
              expires_at: 0,
              scopes: ['instagram_basic', 'instagram_content_publish'],
            },
          });
        }
        throw new Error(`unexpected fetch: ${u}`);
      }) as typeof fetch;
      await dbRepository.upsertSocialAccount(wks, 'instagram', {
        status: 'connected',
        lastErrorMessage: null,
      });
      const suatRefresh = await metaTokenLifecycleService.refreshConnection(wks, 'instagram', { force: true });
      assert.equal(suatRefresh.reason, 'not_supported');
      assert.equal(exchangeAttempted, false);
      globalThis.fetch = originalFetch;
      console.log('✓ L7 passed: wrong-app detected; SUAT refresh correctly not attempted');
    }

    // ------------------------------------------------------------------
    // L8: missing Page asset access fails refresh without clobbering
    // ------------------------------------------------------------------
    {
      await dbRepository.upsertSocialAccount(wks, 'facebook', {
        status: 'connected',
        platformAccountId: '111',
        selectedFacebookPageId: '111',
        selectedFacebookPageName: 'Test Page',
        encryptedUserAccessToken: encryptTokenAtRest('user_token_L8'),
        encryptedPageAccessToken: encryptTokenAtRest('page_token_L8'),
        tokenType: 'PAGE',
        lastRefreshAttemptAt: null,
        lastRefreshResult: null,
      });
      globalThis.fetch = (async (url: unknown) => {
        const u = String(url);
        if (u.includes('/oauth/access_token')) {
          return jsonResponse({ access_token: 'fresh_user_L8', expires_in: 5184000 });
        }
        if (u.includes('/debug_token')) {
          return jsonResponse({
            data: {
              app_id: APP_ID,
              type: 'USER',
              is_valid: true,
              expires_at: futureTs(60),
              scopes: ['pages_show_list', 'pages_manage_posts'],
            },
          });
        }
        if (u.includes('/me/accounts')) {
          return jsonResponse({ data: [] }); // selected Page no longer accessible
        }
        throw new Error(`unexpected fetch: ${u}`);
      }) as typeof fetch;

      const refresh = await metaTokenLifecycleService.refreshConnection(wks, 'facebook', { force: true });
      assert.equal(refresh.refreshed, false);
      const rows = await dbRepository.listSocialAccounts(wks);
      const fb = rows.find((a) => a.platform === 'facebook')!;
      assert.equal(decryptTokenAtRest(fb.encryptedUserAccessToken!), 'user_token_L8');
      assert.equal(decryptTokenAtRest(fb.encryptedPageAccessToken!), 'page_token_L8');
      assert.ok(fb.lastRefreshResult?.includes('no longer returned'));
      globalThis.fetch = originalFetch;
      console.log('✓ L8 passed: lost Page asset access fails refresh, preserves both tokens');
    }

    // ------------------------------------------------------------------
    // L10: duplicate sweep + duplicate refresh prevention
    // ------------------------------------------------------------------
    {
      metaTokenLifecycleService.__resetGuardsForTests();
      await dbRepository.upsertSocialAccount(wks, 'facebook', {
        status: 'connected',
        encryptedUserAccessToken: encryptTokenAtRest('user_token_L10'),
        encryptedPageAccessToken: null,
        tokenType: 'USER',
        lastValidatedAt: new Date().toISOString(), // fresh: no live calls needed
        tokenExpiresAt: new Date(futureTs(50) * 1000).toISOString(),
        // Recent attempt => the winning refresh backs off without live calls
        lastRefreshAttemptAt: new Date().toISOString(),
        lastRefreshResult: 'failed:seeded backoff for L10',
      });
      await dbRepository.upsertSocialAccount(wks, 'instagram', {
        status: 'disconnected',
        encryptedUserAccessToken: null,
        encryptedPageAccessToken: null,
      });
      globalThis.fetch = (async () => {
        throw new Error('no live Meta calls expected in L10');
      }) as typeof fetch;

      const [first, second] = await Promise.all([
        metaTokenLifecycleService.runLifecycleSweep(),
        metaTokenLifecycleService.runLifecycleSweep(),
      ]);
      const skipped = [first, second].filter((r) => r.skipped === 'already_running');
      const ran = [first, second].filter((r) => !r.skipped);
      assert.equal(skipped.length, 1);
      assert.equal(ran.length, 1);
      assert.ok(ran[0].checked >= 1);

      // Concurrent refresh of the same account: one wins, one skips
      const [r1, r2] = await Promise.all([
        metaTokenLifecycleService.refreshConnection(wks, 'facebook'),
        metaTokenLifecycleService.refreshConnection(wks, 'facebook'),
      ]);
      const reasons = [r1.reason, r2.reason];
      assert.ok(reasons.includes('skipped_running'));
      globalThis.fetch = originalFetch;
      metaTokenLifecycleService.__resetGuardsForTests();
      console.log('✓ L10 passed: overlapping sweep and refresh are deduplicated');
    }

    // ------------------------------------------------------------------
    // L11: classifier unit checks (data-access, 190, publishing mapping)
    // ------------------------------------------------------------------
    {
      const nowMs = Date.now();
      const dataAccess = classifyTokenHealth({
        debug: {
          app_id: APP_ID,
          is_valid: true,
          expires_at: futureTs(50),
          data_access_expires_at: pastTs(1),
          scopes: ['pages_show_list', 'pages_manage_posts'],
        },
        debugHttpOk: true,
        configuredAppId: APP_ID,
        requiredScopes: ['pages_show_list', 'pages_manage_posts'],
        expiryThresholdDays: 7,
        nowMs,
      });
      assert.equal(dataAccess.status, 'data_access_expired');
      assert.equal(dataAccess.requiresReconnect, true);
      assert.equal(dataAccess.refreshable, false);

      const invalid = classifyTokenHealth({
        debug: null,
        debugHttpOk: false,
        debugErrorCode: 190,
        configuredAppId: APP_ID,
        requiredScopes: ['pages_show_list'],
        expiryThresholdDays: 7,
        nowMs,
      });
      assert.equal(invalid.status, 'invalid_revoked');

      // Publishing-time mapping: 190 -> expired, 200 -> error
      assert.equal(
        classifyPublishingAuthFailure({ code: 190, subcode: 463, httpStatus: 400 }).accountStatus,
        'expired'
      );
      assert.equal(
        classifyPublishingAuthFailure({ code: 200, subcode: 0, httpStatus: 403 }).accountStatus,
        'error'
      );
      assert.equal(
        classifyPublishingAuthFailure({ code: 10, subcode: 0, httpStatus: 403 }).accountStatus,
        'error'
      );
      console.log('✓ L11 passed: data-access/invalid classification + publishing auth mapping');
    }

    // ------------------------------------------------------------------
    // L12: diagnostics report is safe (no secrets) and actionable
    // ------------------------------------------------------------------
    {
      await dbRepository.upsertSocialAccount(wks, 'facebook', {
        status: 'connected',
        platformAccountId: '111',
        selectedFacebookPageId: '111',
        selectedFacebookPageName: 'Test Page',
        grantedScopes: ['pages_show_list', 'pages_manage_posts'],
        encryptedUserAccessToken: encryptTokenAtRest('user_token_L12'),
        encryptedPageAccessToken: encryptTokenAtRest('page_token_L12'),
        tokenType: 'PAGE',
        tokenExpiresAt: new Date(futureTs(50) * 1000).toISOString(),
        metaAppId: APP_ID,
        lastValidatedAt: new Date().toISOString(),
      });
      const report = await metaTokenLifecycleService.getConnectionDiagnostics(wks);
      const fbDiag = report.platforms.find((p) => p.platform === 'facebook')!;
      assert.equal(fbDiag.metaAppIdMatch, 'match');
      assert.equal(fbDiag.pageTokenPresent, true);
      assert.equal(fbDiag.action, 'none');
      assert.ok(!JSON.stringify(report).includes('user_token_L12'));
      assert.ok(!JSON.stringify(report).includes('page_token_L12'));
      assert.ok(!JSON.stringify(report).includes(APP_SECRET));
      console.log('✓ L12 passed: diagnostics report is credential-free and actionable');
    }

    // ------------------------------------------------------------------
    // L13: expired -> connected recovery on healthy revalidation
    // ------------------------------------------------------------------
    {
      await dbRepository.upsertSocialAccount(wks, 'facebook', {
        status: 'expired',
        encryptedUserAccessToken: encryptTokenAtRest('user_token_L13'),
        encryptedPageAccessToken: null,
        tokenType: 'USER',
        lastErrorMessage: 'previously expired',
        lastValidatedAt: null,
      });
      globalThis.fetch = (async (url: unknown) => {
        if (String(url).includes('/debug_token')) {
          return jsonResponse({
            data: {
              app_id: APP_ID,
              type: 'USER',
              is_valid: true,
              expires_at: futureTs(55),
              scopes: ['pages_show_list', 'pages_manage_posts'],
            },
          });
        }
        throw new Error('unexpected fetch');
      }) as typeof fetch;
      const result = await metaTokenLifecycleService.validateConnection(wks, 'facebook');
      assert.equal(result.status, 'healthy');
      assert.equal(result.newStatus, 'connected');
      const rows = await dbRepository.listSocialAccounts(wks);
      const fb = rows.find((a) => a.platform === 'facebook')!;
      assert.equal(fb.status, 'connected');
      assert.equal(fb.lastErrorMessage, null);
      globalThis.fetch = originalFetch;
      console.log('✓ L13 passed: healthy revalidation recovers expired connections');
    }
    // ------------------------------------------------------------------
    // L14: SUAT connect never silently overwrites an OAuth connection
    // ------------------------------------------------------------------
    {
      process.env.META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN = 'mock_suat_L14';
      process.env.META_INSTAGRAM_ACCOUNT_ID = '9999000011112222';
      process.env.META_INSTAGRAM_OWNER_EMAIL = 'owner@example.com';
      // OAuth-shaped connected row for a DIFFERENT account
      await dbRepository.upsertSocialAccount(wks, 'instagram', {
        status: 'connected',
        platformAccountId: '5555666677778888',
        accountName: 'Customer IG',
        accountHandle: '@customer',
        selectedFacebookPageId: 'page1',
        selectedFacebookPageName: 'Customer Page',
        availablePages: [
          { id: 'page1', name: 'Customer Page', encryptedPageToken: encryptTokenAtRest('page_oauth_L14'), instagramBusinessAccountId: '5555666677778888' },
        ],
        grantedScopes: ['instagram_basic', 'instagram_content_publish'],
        encryptedUserAccessToken: encryptTokenAtRest('user_oauth_L14'),
        encryptedPageAccessToken: encryptTokenAtRest('page_oauth_L14'),
        tokenType: 'PAGE',
        metaAppId: APP_ID,
        lastErrorMessage: null,
      });
      globalThis.fetch = (async () => {
        throw new Error('Meta must not be called when the guard blocks');
      }) as typeof fetch;
      await assert.rejects(
        metaOAuthService.connectInstagramSystemUserAccount({
          workspaceId: wks,
          userEmail: 'owner@example.com',
        }),
        /already has an Instagram account connected via OAuth/
      );
      // Explicit disconnect then allows the SUAT connection
      await dbRepository.disconnectSocialAccount(wks, 'instagram');
      globalThis.fetch = (async (url: unknown) => {
        const u = String(url);
        if (u.includes('/debug_token')) {
          return jsonResponse({
            data: {
              app_id: APP_ID,
              type: 'SYSTEM_USER',
              is_valid: true,
              expires_at: 0,
              scopes: ['instagram_basic', 'instagram_content_publish'],
            },
          });
        }
        return jsonResponse({ id: '9999000011112222', username: 'ownerig', name: 'Owner IG' });
      }) as typeof fetch;
      const connected = await metaOAuthService.connectInstagramSystemUserAccount({
        workspaceId: wks,
        userEmail: 'owner@example.com',
      });
      assert.equal(connected.status, 'connected');
      assert.equal(connected.platformAccountId, '9999000011112222');
      assert.equal(connected.tokenType, 'SYSTEM_USER');
      delete process.env.META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN;
      delete process.env.META_INSTAGRAM_ACCOUNT_ID;
      delete process.env.META_INSTAGRAM_OWNER_EMAIL;
      globalThis.fetch = originalFetch;
      console.log('✓ L14 passed: SUAT connect blocked over OAuth; allowed after explicit disconnect');
    }

    // ------------------------------------------------------------------
    // L15 (D2): sweep runs record a health-safe summary (incl. skips)
    // ------------------------------------------------------------------
    {
      metaTokenLifecycleService.__resetGuardsForTests();
      assert.equal(getLastSweepSummaryForHealth(), null);
      await dbRepository.upsertSocialAccount(wks, 'facebook', {
        status: 'connected',
        encryptedUserAccessToken: encryptTokenAtRest('user_token_L15'),
        encryptedPageAccessToken: null,
        tokenType: 'USER',
        lastValidatedAt: new Date().toISOString(),
        tokenExpiresAt: new Date(futureTs(50) * 1000).toISOString(),
        lastRefreshAttemptAt: new Date().toISOString(),
        lastRefreshResult: 'failed:seeded backoff for L15',
      });
      await dbRepository.upsertSocialAccount(wks, 'instagram', {
        status: 'disconnected',
        encryptedUserAccessToken: null,
        encryptedPageAccessToken: null,
      });
      globalThis.fetch = (async () => {
        throw new Error('no live Meta calls expected in L15');
      }) as typeof fetch;
      const summary = await metaTokenLifecycleService.runLifecycleSweep();
      assert.ok(!summary.skipped);
      const recorded = getLastSweepSummaryForHealth();
      assert.ok(recorded);
      assert.equal(recorded.checked, summary.checked);
      assert.equal(recorded.skipped, null);
      assert.equal(recorded.error, null);
      assert.ok(!JSON.stringify(recorded).includes('user_token_L15'));
      // Error recording path (tick-level failures)
      recordLifecycleSweepErrorForHealth('boom TOKEN_SHOULD_NOT_APPEAR');
      const errRecorded = getLastSweepSummaryForHealth();
      assert.ok(errRecorded?.error?.includes('boom'));
      globalThis.fetch = originalFetch;
      metaTokenLifecycleService.__resetGuardsForTests();
      assert.equal(getLastSweepSummaryForHealth(), null);
      console.log('✓ L15 passed: sweep summary recorded for health; reset clears it');
    }

    // ------------------------------------------------------------------
    // L16 (D1): lifecycle validation surfaces sanitized debug detail
    // ------------------------------------------------------------------
    {
      await dbRepository.upsertSocialAccount(wks, 'facebook', {
        status: 'connected',
        encryptedUserAccessToken: encryptTokenAtRest('user_token_L16'),
        encryptedPageAccessToken: null,
        tokenType: 'USER',
        lastErrorMessage: null,
        lastValidatedAt: null,
      });
      globalThis.fetch = (async () =>
        jsonResponse(
          {
            error: {
              message: 'Invalid OAuth access token.',
              type: 'OAuthException',
              code: 190,
              error_subcode: 460,
            },
            fbtrace_id: 'TRACE_L16_ABC',
          },
          400
        )) as typeof fetch;
      const result = await metaTokenLifecycleService.validateConnection(wks, 'facebook');
      assert.equal(result.status, 'invalid_revoked');
      assert.ok(result.detail.includes('subcode 460'));
      assert.ok(result.detail.includes('trace TRACE_L16_ABC'));
      const rows = await dbRepository.listSocialAccounts(wks);
      const fb = rows.find((a) => a.platform === 'facebook')!;
      assert.equal(fb.status, 'error');
      assert.ok(fb.lastErrorMessage?.includes('subcode 460'));
      assert.ok(!JSON.stringify(result).includes('user_token_L16'));
      globalThis.fetch = originalFetch;
      console.log('✓ L16 passed: validation verdict carries sanitized subcode + trace');
    }

    // ------------------------------------------------------------------
    // L17 (D1): publish parser captures trace/type/user-msg, redacts secrets
    // ------------------------------------------------------------------
    {
      const err = parseMetaGraphApiError(
        400,
        {
          error: {
            message: 'Invalid OAuth access token. token=HUNTER2_LEAK',
            type: 'OAuthException',
            code: 190,
            error_subcode: 459,
            error_user_msg: 'Please reconnect your account.',
          },
          fbtrace_id: 'TRACE_L17_XYZ',
        },
        'fallback'
      );
      assert.equal(err.errorCode, 'META_PERMISSION_OR_TOKEN_ERROR');
      const details = err.rawDetails as Record<string, unknown>;
      assert.equal(details.code, 190);
      assert.equal(details.subcode, 459);
      assert.equal(details.traceId, 'TRACE_L17_XYZ');
      assert.equal(details.errorType, 'OAuthException');
      assert.equal(details.userMsg, 'Please reconnect your account.');
      assert.ok(!err.message.includes('HUNTER2_LEAK'));
      assert.ok(err.message.includes('[REDACTED]'));
      console.log('✓ L17 passed: publish error forensics captured + redacted');
    }
  } finally {
    globalThis.fetch = originalFetch;
    metaTokenLifecycleService.__resetGuardsForTests();
  }

  console.log('\n✅ ALL TOKEN LIFECYCLE REGRESSION TESTS PASSED!\n');
}

runTokenLifecycleTests().catch((err) => {
  console.error('\n❌ TOKEN LIFECYCLE TESTS FAILED:', err);
  process.exit(1);
});
