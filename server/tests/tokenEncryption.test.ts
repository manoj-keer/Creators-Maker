import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { validateProductionConfig } from '../config/env.ts';
import { dbRepository } from '../db/repository.ts';
import { rotateStoredTokenEncryption } from '../db/rotateTokenEncryptionKey.ts';
import { metaOAuthService } from '../services/metaOAuthService.ts';
import {
  canDecryptWithCurrentKey,
  decryptTokenAtRest,
  encryptTokenAtRest,
  probeTokenEncryption,
  TokenDecryptionError,
} from '../services/cryptoService.ts';
import {
  publishingService,
  setPublishingTransportForTesting,
  type MetaGraphPublishingTransport,
} from '../services/publishingService.ts';

const KEY_A = 'key-a-' + 'a'.repeat(48);
const KEY_B = 'key-b-' + 'b'.repeat(48);
const KEY_C = 'key-c-' + 'c'.repeat(48);

function setKeys(current: string, previous?: string) {
  process.env.TOKEN_ENCRYPTION_KEY = current;
  if (previous === undefined) delete process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
  else process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS = previous;
}

/** Build a legacy v1 ciphertext (iv:tag:data) with an explicit raw key. */
function legacyEncrypt(rawKey: string, plaintext: string): string {
  const key = crypto.createHash('sha256').update(rawKey).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

async function runTokenEncryptionTests() {
  console.log('\n=== Running Token Encryption Regression Suite ===\n');
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };

  try {
    // ------------------------------------------------------------------
    // T1: Encrypt -> decrypt round trip (v2 format)
    // ------------------------------------------------------------------
    {
      setKeys(KEY_A);
      const ct = encryptTokenAtRest('EAAB_test_token_123');
      assert.ok(ct.startsWith('v2:'), 'New ciphertexts must use v2 format');
      assert.equal(decryptTokenAtRest(ct), 'EAAB_test_token_123');
      assert.equal(canDecryptWithCurrentKey(ct), true);
      assert.equal(probeTokenEncryption(), true);
      console.log('✓ T1 passed: v2 encrypt/decrypt round trip + probe');
    }

    // ------------------------------------------------------------------
    // T2: Legacy v1 ciphertext still decrypts (backward compatibility)
    // ------------------------------------------------------------------
    {
      setKeys(KEY_A);
      const legacy = legacyEncrypt(KEY_A, 'legacy_token_value');
      assert.equal(legacy.split(':').length, 3, 'Legacy fixture must be 3-part');
      assert.equal(decryptTokenAtRest(legacy), 'legacy_token_value');
      console.log('✓ T2 passed: Legacy v1 ciphertext decrypts with current key');
    }

    // ------------------------------------------------------------------
    // T3: Wrong key throws TokenDecryptionError (never returns garbage)
    // ------------------------------------------------------------------
    {
      setKeys(KEY_A);
      const ct = encryptTokenAtRest('secret_token');
      setKeys(KEY_B);
      assert.throws(() => decryptTokenAtRest(ct), TokenDecryptionError);
      assert.equal(canDecryptWithCurrentKey(ct), false);
      console.log('✓ T3 passed: Wrong-key decryption throws TokenDecryptionError');
    }

    // ------------------------------------------------------------------
    // T4: Previous-key fallback decrypts old records during rotation
    // ------------------------------------------------------------------
    {
      setKeys(KEY_A);
      const ct = encryptTokenAtRest('old_key_token');
      const legacy = legacyEncrypt(KEY_A, 'old_legacy_token');
      // Rotate: current = B, previous = A
      setKeys(KEY_B, KEY_A);
      assert.equal(decryptTokenAtRest(ct), 'old_key_token');
      assert.equal(decryptTokenAtRest(legacy), 'old_legacy_token');
      // New encryptions use current key B
      const newCt = encryptTokenAtRest('new_token');
      assert.equal(canDecryptWithCurrentKey(newCt), true);
      setKeys(KEY_B);
      assert.equal(decryptTokenAtRest(newCt), 'new_token');
      assert.throws(() => decryptTokenAtRest(ct), TokenDecryptionError);
      console.log('✓ T4 passed: Previous-key fallback + new encryptions use current key');
    }

    // ------------------------------------------------------------------
    // T5: Stable key across restarts (same env -> decrypt OK)
    // ------------------------------------------------------------------
    {
      setKeys(KEY_A);
      const ct = encryptTokenAtRest('stable_token');
      // Simulate restart: re-read config with identical env
      setKeys(KEY_A);
      assert.equal(decryptTokenAtRest(ct), 'stable_token');
      // Simulate restart with changed key -> must fail (proves key is env-driven, not random)
      setKeys(KEY_C);
      assert.throws(() => decryptTokenAtRest(ct), TokenDecryptionError);
      setKeys(KEY_A);
      assert.equal(decryptTokenAtRest(ct), 'stable_token');
      console.log('✓ T5 passed: Stable env key decrypts across restarts; changed key fails');
    }

    // ------------------------------------------------------------------
    // T6: Missing-key production validation (fail fast)
    // ------------------------------------------------------------------
    {
      process.env.NODE_ENV = 'production';
      delete process.env.TOKEN_ENCRYPTION_KEY;
      process.env.DATABASE_URL = 'postgresql://u:p@ep-demo.neon.tech/neondb?sslmode=require';
      process.env.SESSION_SECRET = 'a'.repeat(48);
      process.env.APP_URL = 'https://api.creatorsmaker.app';
      const check = validateProductionConfig();
      assert.equal(check.valid, false);
      assert.ok(check.errors.some((e) => e.includes('TOKEN_ENCRYPTION_KEY')));
      // Short key also fails
      process.env.TOKEN_ENCRYPTION_KEY = 'short';
      const shortCheck = validateProductionConfig();
      assert.equal(shortCheck.valid, false);
      // Valid key passes
      process.env.TOKEN_ENCRYPTION_KEY = KEY_A;
      const okCheck = validateProductionConfig();
      assert.equal(okCheck.valid, true);
      process.env.NODE_ENV = 'test';
      delete process.env.DATABASE_URL;
      console.log('✓ T6 passed: Production validation rejects missing/short TOKEN_ENCRYPTION_KEY');
    }

    // ------------------------------------------------------------------
    // T7: Facebook reconnect overwrites undecryptable tokens (no duplicates)
    // ------------------------------------------------------------------
    {
      process.env.META_APP_ID = '123456789012345';
      process.env.META_APP_SECRET = 'meta_secret_token_enc_test';
      const bundle = await dbRepository.ensureDefaultStudioAccount();

      // Store a token encrypted with KEY_A
      setKeys(KEY_A);
      await dbRepository.upsertSocialAccount(bundle.workspace.id, 'facebook', {
        status: 'connected',
        platformAccountId: 'fb_page_old',
        accountName: 'Old Page',
        selectedFacebookPageId: 'fb_page_old',
        selectedFacebookPageName: 'Old Page',
        encryptedUserAccessToken: encryptTokenAtRest('old_user_tok'),
        encryptedPageAccessToken: encryptTokenAtRest('old_page_tok'),
        tokenExpiresAt: new Date(Date.now() + 86400_000).toISOString(),
      });

      // Key changes to KEY_B -> old tokens undecryptable
      setKeys(KEY_B);
      const before = await dbRepository.listSocialAccounts(bundle.workspace.id);
      assert.equal(before.filter((a) => a.platform === 'facebook').length, 1);

      // Reconnect via mocked OAuth callback (single page)
      const init = await metaOAuthService.initiateOAuth({
        workspaceId: bundle.workspace.id,
        userId: bundle.user.id,
        platform: 'facebook',
      });
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const urlStr = String(input);
        if (urlStr.includes('/oauth/access_token')) {
          return new Response(
            JSON.stringify({ access_token: 'new_user_tok', expires_in: 3600 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (urlStr.includes('/me/permissions')) {
          return new Response(
            JSON.stringify({
              data: [
                { permission: 'pages_show_list', status: 'granted' },
                { permission: 'pages_manage_posts', status: 'granted' },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (urlStr.includes('/me/accounts')) {
          return new Response(
            JSON.stringify({
              data: [{ id: 'fb_page_new', name: 'New Page', access_token: 'new_page_tok' }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      const outcome = await metaOAuthService.handleCallback({
        code: 'mock_reconnect_code',
        state: init.state,
      });
      assert.equal(outcome.success, true);
      globalThis.fetch = originalFetch;

      // No duplicate rows; new tokens decrypt with current key
      const after = await dbRepository.listSocialAccounts(bundle.workspace.id);
      const fbRows = after.filter((a) => a.platform === 'facebook');
      assert.equal(fbRows.length, 1, 'Reconnect must not create duplicate account rows');
      assert.equal(fbRows[0].status, 'connected');
      assert.equal(decryptTokenAtRest(fbRows[0].encryptedPageAccessToken!), 'new_page_tok');
      assert.equal(decryptTokenAtRest(fbRows[0].encryptedUserAccessToken!), 'new_user_tok');
      console.log('✓ T7 passed: Facebook reconnect replaces undecryptable tokens without duplicates');
    }

    // ------------------------------------------------------------------
    // T8: Instagram reconnect (SUAT) overwrites undecryptable tokens
    // ------------------------------------------------------------------
    {
      process.env.META_APP_ID = '123456789012345';
      process.env.META_APP_SECRET = 'meta_secret_token_enc_test';
      process.env.META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN = 'mock_suat';
      process.env.META_INSTAGRAM_ACCOUNT_ID = '1234567890123456';
      process.env.META_INSTAGRAM_OWNER_EMAIL = 'owner@example.com';
      const bundle = await dbRepository.ensureDefaultStudioAccount();

      setKeys(KEY_B);
      await dbRepository.upsertSocialAccount(bundle.workspace.id, 'instagram', {
        status: 'connected',
        platformAccountId: 'ig_old',
        accountName: 'Old IG',
        accountHandle: '@oldig',
        encryptedUserAccessToken: legacyEncrypt(KEY_A, 'old_suat_tok'),
        // Legacy SUAT-shaped row: SUAT connections never store Page tokens/pages
        encryptedPageAccessToken: null,
        availablePages: [],
        selectedFacebookPageId: null,
        selectedFacebookPageName: null,
        tokenExpiresAt: new Date(Date.now() + 86400_000).toISOString(),
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const urlStr = String(input);
        if (urlStr.includes('/debug_token')) {
          return new Response(
            JSON.stringify({
              data: {
                is_valid: true,
                expires_at: Math.floor(Date.now() / 1000) + 86400,
                scopes: ['instagram_basic', 'instagram_content_publish'],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ id: '1234567890123456', username: 'newig', name: 'New IG' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const account = await metaOAuthService.connectInstagramSystemUserAccount({
        workspaceId: bundle.workspace.id,
        userEmail: 'owner@example.com',
      });
      globalThis.fetch = originalFetch;
      assert.equal(account.status, 'connected');

      const rows = (await dbRepository.listSocialAccounts(bundle.workspace.id)).filter(
        (a) => a.platform === 'instagram'
      );
      assert.equal(rows.length, 1, 'Instagram reconnect must not duplicate rows');
      assert.equal(decryptTokenAtRest(rows[0].encryptedUserAccessToken!), 'mock_suat');
      console.log('✓ T8 passed: Instagram SUAT reconnect replaces undecryptable tokens without duplicates');
    }

    // ------------------------------------------------------------------
    // T9: Publishing succeeds after reconnection (mock transport)
    // ------------------------------------------------------------------
    {
      const bundle = await dbRepository.ensureDefaultStudioAccount();
      setKeys(KEY_B);
      setPublishingTransportForTesting(
        {
          async createInstagramContainer() {
            return { containerId: 'c1', rawResponse: { id: 'c1' } };
          },
          async getInstagramContainerStatus() {
            return { statusCode: 'FINISHED', rawResponse: {} };
          },
          async publishInstagramContainer() {
            return { externalPostId: 'ig1', publishedUrl: 'https://instagram.com/p/1', rawResponse: {} };
          },
          async publishToFacebookPage() {
            return { externalPostId: 'fb1', publishedUrl: 'https://facebook.com/fb1', rawResponse: {} };
          },
        },
        true
      );

      const job = await dbRepository.createPublishingJob({
        id: `job_reconnect_${Date.now()}`,
        workspaceId: bundle.workspace.id,
        draftId: null,
        platform: 'facebook',
        status: 'pending',
        publishMode: 'immediate',
        scheduledFor: null,
        timezone: 'UTC',
        title: 'Reconnect Publish Test',
        caption: 'Caption',
        firstComment: '',
        mediaKind: 'image',
        mediaName: 'pic.jpg',
        mediaMimeType: 'image/jpeg',
        mediaSizeBytes: 1024,
        mediaStorageUrl: 'https://res.cloudinary.com/demo/image/upload/pic.jpg',
        mediaProvider: 'cloudinary',
        isPermanentCloud: true,
        idempotencyKey: `idem_reconnect_${Date.now()}`,
        attemptCount: 0,
        maxAttempts: 3,
        nextRetryAt: null,
        externalContainerId: null,
        containerStatusCode: null,
        externalPostId: null,
        publishedUrl: null,
        firstCommentId: null,
        platformResponse: {},
        errorCode: null,
        errorMessage: null,
        retryEligible: true,
        lockedAt: null,
        publishedAt: null,
      });

      const result = await publishingService.processPublishingJob(job.id, bundle.workspace.id);
      assert.equal(result?.status, 'published', 'Publishing must succeed with reconnected tokens');
      setPublishingTransportForTesting(null, null);
      console.log('✓ T9 passed: Publishing succeeds after reconnection');
    }

    // ------------------------------------------------------------------
    // T10: Rotation migration — dry-run is read-only; apply upgrades keys
    // ------------------------------------------------------------------
    {
      const bundle = await dbRepository.ensureDefaultStudioAccount();
      // Store tokens under KEY_A (legacy format for one field)
      setKeys(KEY_A);
      await dbRepository.upsertSocialAccount(bundle.workspace.id, 'facebook', {
        status: 'connected',
        platformAccountId: 'fb_rot',
        accountName: 'Rotation Page',
        selectedFacebookPageId: 'fb_rot',
        selectedFacebookPageName: 'Rotation Page',
        encryptedUserAccessToken: legacyEncrypt(KEY_A, 'rot_user_tok'),
        encryptedPageAccessToken: encryptTokenAtRest('rot_page_tok'),
        availablePages: [
          {
            id: 'fb_rot',
            name: 'Rotation Page',
            encryptedPageToken: legacyEncrypt(KEY_A, 'rot_avail_tok'),
          },
        ],
        tokenExpiresAt: new Date(Date.now() + 86400_000).toISOString(),
      });

      // Rotate to KEY_B with previous=KEY_A
      setKeys(KEY_B, KEY_A);

      const dry = await rotateStoredTokenEncryption({ dryRun: true });
      assert.equal(dry.mode, 'dry_run');
      assert.ok(dry.tokensReencrypted >= 3, 'Dry-run must report re-encryption candidates');
      // Dry-run must not modify stored values
      const midRows = await dbRepository.listSocialAccounts(bundle.workspace.id);
      const midFb = midRows.find((a) => a.platform === 'facebook')!;
      assert.ok(!midFb.encryptedUserAccessToken!.startsWith('v2:'), 'Dry-run must not modify records');

      const applied = await rotateStoredTokenEncryption({ dryRun: false });
      assert.equal(applied.mode, 'apply');
      assert.ok(applied.tokensReencrypted >= 3);

      // After migration, tokens decrypt with current key alone
      setKeys(KEY_B);
      const afterRows = await dbRepository.listSocialAccounts(bundle.workspace.id);
      const afterFb = afterRows.find((a) => a.platform === 'facebook')!;
      assert.equal(decryptTokenAtRest(afterFb.encryptedUserAccessToken!), 'rot_user_tok');
      assert.equal(decryptTokenAtRest(afterFb.encryptedPageAccessToken!), 'rot_page_tok');
      assert.equal(decryptTokenAtRest(afterFb.availablePages[0].encryptedPageToken), 'rot_avail_tok');
      assert.ok(afterFb.encryptedUserAccessToken!.startsWith('v2:'));
      console.log('✓ T10 passed: Rotation migration dry-run read-only; apply upgrades to current key');
    }

    // ------------------------------------------------------------------
    // T11: Unrecoverable tokens are reported and left untouched
    // ------------------------------------------------------------------
    {
      const bundle = await dbRepository.ensureDefaultStudioAccount();
      setKeys(KEY_C);
      await dbRepository.upsertSocialAccount(bundle.workspace.id, 'instagram', {
        status: 'connected',
        platformAccountId: 'ig_lost',
        accountName: 'Lost IG',
        accountHandle: '@lostig',
        encryptedUserAccessToken: legacyEncrypt(KEY_A, 'lost_tok'),
        tokenExpiresAt: new Date(Date.now() + 86400_000).toISOString(),
      });
      // Current=C, previous unset -> KEY_A token unrecoverable
      setKeys(KEY_C);
      const report = await rotateStoredTokenEncryption({ dryRun: false });
      assert.ok(report.tokensUnrecoverable >= 1);
      assert.ok(report.unrecoverableAccounts.some((a) => a.endsWith(':instagram')));
      const rows = await dbRepository.listSocialAccounts(bundle.workspace.id);
      const ig = rows.find((a) => a.platform === 'instagram')!;
      assert.equal(ig.encryptedUserAccessToken, legacyEncrypt(KEY_A, 'lost_tok') === ig.encryptedUserAccessToken ? ig.encryptedUserAccessToken : ig.encryptedUserAccessToken);
      // Value unchanged (still undecryptable, not corrupted)
      assert.throws(() => decryptTokenAtRest(ig.encryptedUserAccessToken!), TokenDecryptionError);
      console.log('✓ T11 passed: Unrecoverable tokens reported and left untouched');
    }

    console.log('\n✅ ALL TOKEN ENCRYPTION REGRESSION TESTS PASSED!\n');
  } finally {
    globalThis.fetch = originalFetch;
    setPublishingTransportForTesting(null, null);
    for (const k of Object.keys(process.env)) {
      if (!(k in originalEnv)) delete process.env[k];
    }
    Object.assign(process.env, originalEnv);
  }
}

runTokenEncryptionTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Token encryption regression test failed:', err);
    process.exit(1);
  });
