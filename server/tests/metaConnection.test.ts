import assert from 'node:assert/strict';
import { dbRepository } from '../db/repository.ts';
import { metaOAuthService } from '../services/metaOAuthService.ts';

const APP_ID = '123456789012345';
const APP_SECRET = 'meta_secret_conn_test';

function setupSuEnv() {
  process.env.META_APP_ID = APP_ID;
  process.env.META_APP_SECRET = APP_SECRET;
  process.env.META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN = 'mock_suat_token';
  process.env.META_INSTAGRAM_ACCOUNT_ID = '1234567890123456';
  process.env.META_INSTAGRAM_OWNER_EMAIL = 'owner@example.com';
}

function clearSuEnv() {
  delete process.env.META_APP_ID;
  delete process.env.META_APP_SECRET;
  delete process.env.META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN;
  delete process.env.META_INSTAGRAM_ACCOUNT_ID;
  delete process.env.META_INSTAGRAM_OWNER_EMAIL;
}

async function runMetaConnectionTests() {
  console.log('\n=== Running Meta Connection Regression Suite ===\n');
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };

  try {
    const bundle = await dbRepository.ensureDefaultStudioAccount();

    // ------------------------------------------------------------------
    // M1: debug_token app_id mismatch -> specific wrong-app error
    // ------------------------------------------------------------------
    {
      setupSuEnv();
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            data: {
              app_id: '999999999999999',
              is_valid: true,
              scopes: ['instagram_basic', 'instagram_content_publish'],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      await assert.rejects(
        metaOAuthService.connectInstagramSystemUserAccount({
          workspaceId: bundle.workspace.id,
          userEmail: 'owner@example.com',
        }),
        /different Meta app/
      );
      // Failure must be persisted for UI display
      const rows = await dbRepository.listSocialAccounts(bundle.workspace.id);
      const ig = rows.find((a) => a.platform === 'instagram');
      assert.equal(ig?.status, 'error');
      assert.ok(ig?.lastErrorMessage?.includes('different Meta app'));
      globalThis.fetch = originalFetch;
      clearSuEnv();
      console.log('✓ M1 passed: SUAT app_id mismatch yields specific wrong-app error + persisted');
    }

    // ------------------------------------------------------------------
    // M2: debug_token HTTP error surfaces Meta code/message (redacted)
    // ------------------------------------------------------------------
    {
      setupSuEnv();
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            error: { message: 'Invalid OAuth access token.', code: 190 },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      await assert.rejects(
        metaOAuthService.connectInstagramSystemUserAccount({
          workspaceId: bundle.workspace.id,
          userEmail: 'owner@example.com',
        }),
        /Meta error \(HTTP 400, code 190: Invalid OAuth access token\.\)/
      );
      globalThis.fetch = originalFetch;
      clearSuEnv();
      console.log('✓ M2 passed: debug_token HTTP error surfaces HTTP status + code + message');
    }

    // ------------------------------------------------------------------
    // M3: Invalid token (is_valid=false) -> invalid/revoked error
    // ------------------------------------------------------------------
    {
      setupSuEnv();
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ data: { app_id: APP_ID, is_valid: false } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      await assert.rejects(
        metaOAuthService.connectInstagramSystemUserAccount({
          workspaceId: bundle.workspace.id,
          userEmail: 'owner@example.com',
        }),
        /invalid or revoked/
      );
      globalThis.fetch = originalFetch;
      clearSuEnv();
      console.log('✓ M3 passed: is_valid=false yields invalid/revoked error');
    }

    // ------------------------------------------------------------------
    // M4: Missing SUAT configuration -> clear configuration error
    // ------------------------------------------------------------------
    {
      process.env.META_APP_ID = APP_ID;
      process.env.META_APP_SECRET = APP_SECRET;
      process.env.META_INSTAGRAM_OWNER_EMAIL = 'owner@example.com';
      delete process.env.META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN;
      delete process.env.META_INSTAGRAM_ACCOUNT_ID;

      await assert.rejects(
        metaOAuthService.connectInstagramSystemUserAccount({
          workspaceId: bundle.workspace.id,
          userEmail: 'owner@example.com',
        }),
        /not configured on the backend/
      );
      clearSuEnv();
      console.log('✓ M4 passed: Missing SUAT config yields clear configuration error');
    }

    // ------------------------------------------------------------------
    // M5: Granular scopes accepted when legacy scopes empty
    // ------------------------------------------------------------------
    {
      setupSuEnv();
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const urlStr = String(input);
        if (urlStr.includes('/debug_token')) {
          // Verify app token is sent as documented access_token query param
          assert.ok(
            urlStr.includes('access_token='),
            'debug_token must send app token as access_token query param'
          );
          return new Response(
            JSON.stringify({
              data: {
                app_id: APP_ID,
                is_valid: true,
                expires_at: Math.floor(Date.now() / 1000) + 86400,
                scopes: [],
                granular_scopes: [
                  { scope: 'instagram_basic' },
                  { scope: 'instagram_content_publish' },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ id: '1234567890123456', username: 'testig', name: 'Test IG' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const account = await metaOAuthService.connectInstagramSystemUserAccount({
        workspaceId: bundle.workspace.id,
        userEmail: 'owner@example.com',
      });
      assert.equal(account.status, 'connected');
      globalThis.fetch = originalFetch;
      clearSuEnv();
      console.log('✓ M5 passed: Granular scopes accepted; access_token query param used');
    }

    // ------------------------------------------------------------------
    // M6: Config status exposes redirectUriIsHttps (diagnosis aid)
    // ------------------------------------------------------------------
    {
      process.env.META_APP_ID = APP_ID;
      process.env.META_APP_SECRET = APP_SECRET;
      process.env.META_REDIRECT_URI = 'https://creators-maker.onrender.com/api/oauth/meta/callback';
      const status = metaOAuthService.getMetaIntegrationConfigStatus();
      assert.equal(status.redirectUriIsHttps, true);
      process.env.META_REDIRECT_URI = 'http://localhost:3000/api/oauth/meta/callback';
      const statusHttp = metaOAuthService.getMetaIntegrationConfigStatus();
      assert.equal(statusHttp.redirectUriIsHttps, false);
      delete process.env.META_APP_ID;
      delete process.env.META_APP_SECRET;
      delete process.env.META_REDIRECT_URI;
      console.log('✓ M6 passed: redirectUriIsHttps exposed for Facebook dialog diagnosis');
    }

    // ------------------------------------------------------------------
    // M7 (D1): debug_token failure persists subcode/type/trace/user-msg,
    // never secrets
    // ------------------------------------------------------------------
    {
      setupSuEnv();
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            error: {
              message: 'API access blocked. access_token=LEAK_ATTEMPT_12345',
              type: 'OAuthException',
              code: 200,
              error_subcode: 1234567,
              error_user_title: 'Access blocked title',
              error_user_msg: 'Ask an admin to grant access.',
              fbtrace_id: 'TRACE_ABC_123',
            },
            fbtrace_id: 'TRACE_TOPLEVEL_999',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      await assert.rejects(
        metaOAuthService.connectInstagramSystemUserAccount({
          workspaceId: bundle.workspace.id,
          userEmail: 'owner@example.com',
        }),
        /subcode 1234567/
      );
      const rows = await dbRepository.listSocialAccounts(bundle.workspace.id);
      const ig = rows.find((a) => a.platform === 'instagram');
      assert.ok(ig?.lastErrorMessage?.includes('HTTP 403'));
      assert.ok(ig?.lastErrorMessage?.includes('code 200'));
      assert.ok(ig?.lastErrorMessage?.includes('subcode 1234567'));
      assert.ok(ig?.lastErrorMessage?.includes('type OAuthException'));
      assert.ok(ig?.lastErrorMessage?.includes('trace TRACE_TOPLEVEL_999'));
      assert.ok(
        ig?.lastErrorMessage?.includes(
          'Ask an admin to grant access.'
        )
      );
      // Redaction: token-shaped content must never persist
      assert.ok(!ig?.lastErrorMessage?.includes('LEAK_ATTEMPT_12345'));
      assert.ok(!ig?.lastErrorMessage?.includes('mock_suat_token'));
      assert.ok(!JSON.stringify(ig).includes(APP_SECRET));
      globalThis.fetch = originalFetch;
      clearSuEnv();
      console.log('✓ M7 passed: SUAT debug failure captures subcode/trace/user-msg, redacts secrets');
    }

    // ------------------------------------------------------------------
    // M8 (D1): profile-call failure includes code/subcode (was message-only)
    // ------------------------------------------------------------------
    {
      setupSuEnv();
      globalThis.fetch = (async (url: unknown) => {
        const u = String(url);
        if (u.includes('/debug_token')) {
          return new Response(
            JSON.stringify({
              data: {
                app_id: APP_ID,
                type: 'SYSTEM_USER',
                is_valid: true,
                expires_at: 0,
                scopes: ['instagram_basic', 'instagram_content_publish'],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            error: {
              message: 'Unsupported get request.',
              type: 'GraphMethodException',
              code: 100,
              error_subcode: 33,
            },
            fbtrace_id: 'TRACE_PROFILE_777',
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      await assert.rejects(
        metaOAuthService.connectInstagramSystemUserAccount({
          workspaceId: bundle.workspace.id,
          userEmail: 'owner@example.com',
        }),
        /Instagram account verification failed/
      );
      const rows = await dbRepository.listSocialAccounts(bundle.workspace.id);
      const ig = rows.find((a) => a.platform === 'instagram');
      assert.ok(ig?.lastErrorMessage?.includes('code 100'));
      assert.ok(ig?.lastErrorMessage?.includes('subcode 33'));
      assert.ok(ig?.lastErrorMessage?.includes('trace TRACE_PROFILE_777'));
      globalThis.fetch = originalFetch;
      clearSuEnv();
      console.log('✓ M8 passed: SUAT profile failure includes code + subcode + trace');
    }

    console.log('\n✅ ALL META CONNECTION REGRESSION TESTS PASSED!\n');
  } finally {
    globalThis.fetch = originalFetch;
    for (const k of Object.keys(process.env)) {
      if (!(k in originalEnv)) delete process.env[k];
    }
    Object.assign(process.env, originalEnv);
  }
}

runMetaConnectionTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Meta connection regression test failed:', err);
    process.exit(1);
  });
