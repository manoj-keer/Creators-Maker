import assert from 'node:assert/strict';
import { dbRepository } from '../db/repository.ts';
import { metaOAuthService } from '../services/metaOAuthService.ts';
import {
  normalizeMimeType,
  validateMediaOnServer,
} from '../services/storageService.ts';

async function runProductionFixesTests() {
  console.log('\n=== Running Production Fixes Regression Suite ===\n');
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };

  try {
    // ------------------------------------------------------------------
    // FIX 1: MIME normalization — codecs params, empty MIME, case/space
    // ------------------------------------------------------------------
    {
      assert.equal(normalizeMimeType('video/webm;codecs=vp9'), 'video/webm');
      assert.equal(normalizeMimeType(' VIDEO/MP4 '), 'video/mp4');
      assert.equal(normalizeMimeType(''), '');

      // MediaRecorder WebM with codecs param must now validate
      const webmCodecs = validateMediaOnServer({
        originalFilename: 'reel.webm',
        mimeType: 'video/webm;codecs=vp9',
        fileSizeBytes: 1024 * 1024,
      });
      assert.equal(webmCodecs.valid, true, 'WebM with codecs param must validate');
      assert.equal(webmCodecs.mediaKind, 'video');

      // Empty MIME with allowlisted extension must validate (browser inconsistency)
      const emptyMimeMov = validateMediaOnServer({
        originalFilename: 'clip.mov',
        mimeType: '',
        fileSizeBytes: 1024 * 1024,
      });
      assert.equal(emptyMimeMov.valid, true, 'Empty MIME with .mov must validate');
      assert.equal(emptyMimeMov.mediaKind, 'video');

      const emptyMimeJpg = validateMediaOnServer({
        originalFilename: 'photo.jpg',
        mimeType: '',
        fileSizeBytes: 1024,
      });
      assert.equal(emptyMimeJpg.valid, true, 'Empty MIME with .jpg must validate');

      // Wrong-family MIME must still be rejected (security preserved)
      const wrongFamily = validateMediaOnServer({
        originalFilename: 'trick.mp4',
        mimeType: 'image/png',
        fileSizeBytes: 1024,
      });
      assert.equal(wrongFamily.valid, false, 'Cross-family MIME must still be rejected');

      const exe = validateMediaOnServer({
        originalFilename: 'malware.exe',
        mimeType: 'application/x-msdownload',
        fileSizeBytes: 1024,
      });
      assert.equal(exe.valid, false, 'Executable must still be rejected');

      console.log('✓ Fix 1 passed: MIME normalization (codecs params, empty MIME) with family checks preserved');
    }

    // ------------------------------------------------------------------
    // FIX 3: Facebook callback — empty grantedScopes must NOT skip the
    // required-scopes check (previously proceeded to /me/accounts and
    // surfaced Meta code 190 with a generic message)
    // ------------------------------------------------------------------
    {
      process.env.META_APP_ID = '123456789012345';
      process.env.META_APP_SECRET = 'meta_secret_for_fixes_test';
      const bundle = await dbRepository.ensureDefaultStudioAccount();

      const init = await metaOAuthService.initiateOAuth({
        workspaceId: bundle.workspace.id,
        userId: bundle.user.id,
        platform: 'facebook',
      });

      // /me/permissions returns empty data (e.g. declined permissions)
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const urlStr = String(input);
        if (urlStr.includes('/oauth/access_token')) {
          return new Response(
            JSON.stringify({ access_token: 'mock_user_tok', expires_in: 3600 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (urlStr.includes('/me/permissions')) {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        // /me/accounts must NOT be reached when scopes are missing
        throw new Error('/me/accounts must not be called when required scopes are missing');
      }) as typeof fetch;

      const outcome = await metaOAuthService.handleCallback({
        code: 'mock_code_empty_scopes',
        state: init.state,
      });
      assert.equal(outcome.success, false);
      assert.equal(outcome.errorCode, 'MISSING_REQUIRED_SCOPES');
      assert.ok(
        outcome.errorMessage?.includes('pages_show_list'),
        'Error must name the missing pages_show_list scope'
      );

      globalThis.fetch = originalFetch;
      delete process.env.META_APP_ID;
      delete process.env.META_APP_SECRET;
      console.log('✓ Fix 3 passed: Empty grantedScopes correctly rejected as MISSING_REQUIRED_SCOPES before /me/accounts');
    }

    // ------------------------------------------------------------------
    // FIX 4: SUAT failure must persist error state for UI display
    // ------------------------------------------------------------------
    {
      process.env.META_APP_ID = '123456789012345';
      process.env.META_APP_SECRET = 'meta_secret_for_fixes_test';
      process.env.META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN = 'mock_suat_token';
      process.env.META_INSTAGRAM_ACCOUNT_ID = '1234567890123456';
      process.env.META_INSTAGRAM_OWNER_EMAIL = 'owner@example.com';
      const bundle = await dbRepository.ensureDefaultStudioAccount();

      // debug_token reports invalid -> connect must fail AND persist error
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ data: { is_valid: false } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      await assert.rejects(
        metaOAuthService.connectInstagramSystemUserAccount({
          workspaceId: bundle.workspace.id,
          userEmail: 'owner@example.com',
        }),
        /invalid or revoked/
      );

      const accounts = await dbRepository.listSocialAccounts(bundle.workspace.id);
      const ig = accounts.find((a) => a.platform === 'instagram');
      assert.ok(ig, 'Instagram account record must exist after failed SUAT connect');
      assert.equal(ig.status, 'error');
      assert.ok(
        ig.lastErrorMessage?.includes('invalid or revoked'),
        'Persisted lastErrorMessage must contain the failure reason'
      );

      globalThis.fetch = originalFetch;
      delete process.env.META_APP_ID;
      delete process.env.META_APP_SECRET;
      delete process.env.META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN;
      delete process.env.META_INSTAGRAM_ACCOUNT_ID;
      delete process.env.META_INSTAGRAM_OWNER_EMAIL;
      console.log('✓ Fix 4 passed: SUAT failure persists error state + message for Connected Platforms UI');
    }

    console.log('\n✅ ALL PRODUCTION FIXES REGRESSION TESTS PASSED!\n');
  } finally {
    globalThis.fetch = originalFetch;
    for (const k of Object.keys(process.env)) {
      if (!(k in originalEnv)) delete process.env[k];
    }
    Object.assign(process.env, originalEnv);
  }
}

runProductionFixesTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Production fixes regression test failed:', err);
    process.exit(1);
  });
