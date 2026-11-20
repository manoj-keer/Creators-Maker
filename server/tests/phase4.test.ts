import assert from 'node:assert/strict';
import http from 'node:http';
import { createExpressApp } from '../../server.ts';
import {
  computeAggregateDraftStatus,
  dbRepository,
  toPublicSocialAccountDTO,
} from '../db/repository.ts';
import {
  decryptTokenAtRest,
  encryptTokenAtRest,
} from '../services/cryptoService.ts';
import { validateMediaOnServer } from '../services/storageService.ts';
import { metaOAuthService } from '../services/metaOAuthService.ts';
import {
  parseScheduledDateTimeInTimezone,
  publishingService,
  setPublishingTransportForTesting,
  validateDraftForPublishing,
} from '../services/publishingService.ts';

async function runTests() {
  console.log('==============================================================');
  console.log(
    "Running Creator's Maker (CM Studio) — Phase 4 & Phase 5 Test Suite"
  );
  console.log('==============================================================\n');

  const app = createExpressApp();
  const server = http.createServer(app);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  const defaultBundle = await dbRepository.ensureDefaultStudioAccount();

  const extractSetCookieLines = (res: globalThis.Response): string[] => {
    const hdrs = res.headers as unknown as {
      getSetCookie?: () => string[];
      get: (name: string) => string | null;
    };
    if (typeof hdrs.getSetCookie === 'function') {
      return hdrs.getSetCookie();
    }
    const raw = hdrs.get('set-cookie');
    return raw ? [raw] : [];
  };

  const extractCookiePair = (
    res: globalThis.Response,
    cookieName: string
  ): string => {
    for (const line of extractSetCookieLines(res)) {
      const pair = line.split(';')[0].trim();
      if (pair.startsWith(`${cookieName}=`)) {
        return pair;
      }
    }
    return '';
  };

  const mergeCookies = (...cookies: Array<string | undefined>): string =>
    cookies.filter((c): c is string => Boolean(c && c.trim())).join('; ');

  try {
    // Obtain genuine CSRF token & cookie pair from GET /api/auth/csrf
    const csrfBootRes = await fetch(`${baseUrl}/api/auth/csrf`);
    assert.equal(csrfBootRes.status, 200, 'GET /api/auth/csrf must return 200');
    const csrfBootJson = (await csrfBootRes.json()) as {
      success: boolean;
      csrfToken: string;
    };
    assert.equal(csrfBootJson.success, true);
    assert.ok(csrfBootJson.csrfToken && csrfBootJson.csrfToken.includes('.'));
    const csrfCookie = extractCookiePair(csrfBootRes, 'cm_studio_csrf');
    const csrfToken = csrfBootJson.csrfToken;
    assert.ok(csrfCookie.startsWith('cm_studio_csrf='));
    const localCsrfSetCookie = extractSetCookieLines(csrfBootRes).join('; ');
    assert.equal(
      localCsrfSetCookie.includes('Partitioned'),
      false,
      'Local plain HTTP CSRF cookie must remain non-Partitioned'
    );
    assert.equal(
      localCsrfSetCookie.includes('Secure'),
      false,
      'Local plain HTTP CSRF cookie must remain non-Secure'
    );

    const buildHeaders = (
      extra: Record<string, string> = {},
      session?: string
    ): Record<string, string> => ({
      ...extra,
      'X-CSRF-Token': csrfToken,
      Cookie: mergeCookies(csrfCookie, session),
    });

    // ------------------------------------------------------------------------
    // Test 1: Unauthorized Account Access Rejection
    // ------------------------------------------------------------------------
    console.log('1. Testing unauthorized access protection on private routes...');
    for (const protectedRoute of [
      { method: 'GET', path: '/api/auth/me' },
      { method: 'POST', path: '/api/auth/bootstrap' },
      { method: 'GET', path: '/api/workspace' },
      { method: 'GET', path: '/api/drafts' },
      { method: 'POST', path: '/api/media/upload' },
      { method: 'POST', path: '/api/oauth/meta/init' },
      { method: 'POST', path: '/api/oauth/meta/disconnect' },
      { method: 'GET', path: '/api/publishing/jobs' },
      { method: 'POST', path: '/api/publishing/publish' },
    ]) {
      const res = await fetch(`${baseUrl}${protectedRoute.path}`, {
        method: protectedRoute.method,
        headers: buildHeaders({ 'Content-Type': 'application/json' }),
      });
      assert.equal(
        res.status,
        401,
        `Expected 401 Unauthorized for unauthenticated ${protectedRoute.method} ${protectedRoute.path}`
      );

      // Also verify forged/invalid session token is rejected with 401
      const forgedRes = await fetch(`${baseUrl}${protectedRoute.path}`, {
        method: protectedRoute.method,
        headers: buildHeaders(
          { 'Content-Type': 'application/json' },
          'cm_studio_session=forged_invalid_token_999999999999'
        ),
      });
      assert.equal(
        forgedRes.status,
        401,
        `Expected 401 Unauthorized for forged session on ${protectedRoute.method} ${protectedRoute.path}`
      );
    }
    console.log(
      '   ✓ Protected endpoints and /api/auth/bootstrap reject unauthenticated & forged sessions with 401.\n'
    );

    // Authenticate default studio account via real verified login for subsequent tests
    const loginBootRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        email: defaultBundle.user.email,
        password: 'CreatorStudioPass!2026',
      }),
    });
    assert.equal(loginBootRes.status, 200, 'Verified login for test suite user must succeed');
    const setCookieHeader = extractSetCookieLines(loginBootRes).join('; ');
    assert.ok(
      setCookieHeader.includes('HttpOnly'),
      'Session cookie must be HttpOnly'
    );
    assert.equal(
      setCookieHeader.includes('Partitioned'),
      false,
      'Local plain HTTP session cookie must remain non-Partitioned'
    );
    const sessionCookie = extractCookiePair(loginBootRes, 'cm_studio_session');
    assert.ok(sessionCookie.startsWith('cm_studio_session='));

    // ------------------------------------------------------------------------
    // Test 2: OAuth State Validation (One-Time Use & Expiration)
    // ------------------------------------------------------------------------
    console.log(
      '2. Testing OAuth state generation, one-time consumption, and expiry...'
    );
    const initRes = await fetch(`${baseUrl}/api/oauth/meta/init`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({ platform: 'instagram' }),
    });
    assert.equal(initRes.status, 200);
    const initJson = (await initRes.json()) as {
      success: boolean;
      state: string;
    };
    assert.ok(initJson.state && initJson.state.length >= 32);

    const firstConsume = await dbRepository.validateAndConsumeOAuthState(
      initJson.state
    );
    assert.ok(firstConsume, 'First consumption of valid state should succeed');

    const replayConsume = await dbRepository.validateAndConsumeOAuthState(
      initJson.state
    );
    assert.equal(
      replayConsume,
      null,
      'Replayed OAuth state token must be rejected'
    );

    const expiredToken = 'expired_state_token_test_12345';
    await dbRepository.createOAuthState({
      stateToken: expiredToken,
      workspaceId: defaultBundle.workspace.id,
      userId: defaultBundle.user.id,
      platform: 'facebook',
      redirectUri: 'http://localhost:3000/api/oauth/meta/callback',
      consumed: false,
      expiresAt: new Date(Date.now() - 5000).toISOString(),
      createdAt: new Date(Date.now() - 60000).toISOString(),
    });
    const expiredConsume =
      await dbRepository.validateAndConsumeOAuthState(expiredToken);
    assert.equal(expiredConsume, null, 'Expired OAuth state must be rejected');
    console.log('   ✓ OAuth state one-time use and expiration verified.\n');

    // ------------------------------------------------------------------------
    // Test 3: Invalid OAuth Callbacks & Denied Permissions
    // ------------------------------------------------------------------------
    console.log(
      '3. Testing invalid OAuth callbacks and user-denied permission handling...'
    );
    const missingStateOutcome = await metaOAuthService.handleCallback({
      code: 'some_code',
    });
    assert.equal(missingStateOutcome.success, false);
    assert.equal(missingStateOutcome.errorCode, 'MISSING_STATE');

    const forgedStateOutcome = await metaOAuthService.handleCallback({
      code: 'some_code',
      state: 'forged_nonexistent_state_999',
    });
    assert.equal(forgedStateOutcome.success, false);
    assert.equal(forgedStateOutcome.errorCode, 'INVALID_OR_EXPIRED_STATE');

    const deniedStateInit = await metaOAuthService.initiateOAuth({
      workspaceId: defaultBundle.workspace.id,
      userId: defaultBundle.user.id,
      platform: 'facebook',
    });
    const deniedOutcome = await metaOAuthService.handleCallback({
      state: deniedStateInit.state,
      error: 'access_denied',
      error_reason: 'user_denied',
      error_description: 'The user denied your request.',
    });
    assert.equal(deniedOutcome.success, false);
    assert.equal(deniedOutcome.errorCode, 'PERMISSION_DENIED');

    // Verify authorization URL generation for both Classic Scope Flow and Facebook Login for Business (config_id)
    const prevMetaAppId = process.env.META_APP_ID;
    const prevMetaAppSecret = process.env.META_APP_SECRET;
    const prevFbConfigId = process.env.META_FACEBOOK_CONFIG_ID;
    const prevLoginConfigId = process.env.META_LOGIN_CONFIG_ID;
    const prevIgConfigId = process.env.META_INSTAGRAM_CONFIG_ID;
    const prevGraphVersion = process.env.META_GRAPH_API_VERSION;

    try {
      process.env.META_APP_ID = 'test_app_id_123456';
      process.env.META_APP_SECRET = 'test_app_secret_123456';
      process.env.META_GRAPH_API_VERSION = 'v27.0';
      delete process.env.META_FACEBOOK_CONFIG_ID;
      delete process.env.META_LOGIN_CONFIG_ID;
      delete process.env.META_INSTAGRAM_CONFIG_ID;

      // Classic Facebook Login flow preserves required scopes
      const classicFbInit = await metaOAuthService.initiateOAuth({
        workspaceId: defaultBundle.workspace.id,
        userId: defaultBundle.user.id,
        platform: 'facebook',
      });
      assert.equal(classicFbInit.configured, true);
      assert.equal(classicFbInit.authMode, 'classic_facebook_login');
      assert.equal(classicFbInit.usesConfigId, false);
      const classicFbUrl = new URL(classicFbInit.authorizationUrl!);
      assert.equal(classicFbUrl.origin, 'https://www.facebook.com');
      assert.equal(classicFbUrl.pathname, '/v27.0/dialog/oauth');
      assert.equal(
        classicFbUrl.searchParams.get('redirect_uri'),
        classicFbInit.redirectUri
      );
      assert.equal(classicFbUrl.searchParams.get('response_type'), 'code');
      assert.equal(
        classicFbUrl.searchParams.get('scope'),
        'pages_show_list,pages_read_engagement,pages_manage_posts,business_management'
      );
      assert.equal(classicFbUrl.searchParams.get('config_id'), null);

      // Facebook Login for Business flow uses config_id + override_default_response_type and omits scope
      process.env.META_FACEBOOK_CONFIG_ID = 'biz_cfg_987654321';
      const businessFbInit = await metaOAuthService.initiateOAuth({
        workspaceId: defaultBundle.workspace.id,
        userId: defaultBundle.user.id,
        platform: 'facebook',
      });
      assert.equal(businessFbInit.configured, true);
      assert.equal(businessFbInit.authMode, 'facebook_login_for_business');
      assert.equal(businessFbInit.usesConfigId, true);
      const businessFbUrl = new URL(businessFbInit.authorizationUrl!);
      assert.equal(businessFbUrl.origin, 'https://www.facebook.com');
      assert.equal(businessFbUrl.pathname, '/v27.0/dialog/oauth');
      assert.equal(
        businessFbUrl.searchParams.get('config_id'),
        'biz_cfg_987654321'
      );
      assert.equal(
        businessFbUrl.searchParams.get('override_default_response_type'),
        'true'
      );
      assert.equal(businessFbUrl.searchParams.get('response_type'), 'code');
      assert.equal(
        businessFbUrl.searchParams.get('scope'),
        null,
        'Facebook Login for Business URL must omit raw scope parameter when config_id is active'
      );

      // Verify Instagram OAuth remains unaffected when only META_FACEBOOK_CONFIG_ID is set
      const igInit = await metaOAuthService.initiateOAuth({
        workspaceId: defaultBundle.workspace.id,
        userId: defaultBundle.user.id,
        platform: 'instagram',
      });
      assert.equal(igInit.authMode, 'classic_facebook_login');
      const igUrl = new URL(igInit.authorizationUrl!);
      assert.equal(
        igUrl.searchParams.get('scope'),
        'instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement,business_management'
      );
    } finally {
      if (prevMetaAppId === undefined) delete process.env.META_APP_ID;
      else process.env.META_APP_ID = prevMetaAppId;
      if (prevMetaAppSecret === undefined) delete process.env.META_APP_SECRET;
      else process.env.META_APP_SECRET = prevMetaAppSecret;
      if (prevFbConfigId === undefined) delete process.env.META_FACEBOOK_CONFIG_ID;
      else process.env.META_FACEBOOK_CONFIG_ID = prevFbConfigId;
      if (prevLoginConfigId === undefined) delete process.env.META_LOGIN_CONFIG_ID;
      else process.env.META_LOGIN_CONFIG_ID = prevLoginConfigId;
      if (prevIgConfigId === undefined) delete process.env.META_INSTAGRAM_CONFIG_ID;
      else process.env.META_INSTAGRAM_CONFIG_ID = prevIgConfigId;
      if (prevGraphVersion === undefined) delete process.env.META_GRAPH_API_VERSION;
      else process.env.META_GRAPH_API_VERSION = prevGraphVersion;
    }

    console.log(
      '   ✓ Invalid callbacks, permission denials, Classic Scope & Facebook Login for Business URL generation verified.\n'
    );

    // ------------------------------------------------------------------------
    // Test 4: Server-Side Media Validation & Upload Failure Handling
    // ------------------------------------------------------------------------
    console.log(
      '4. Testing server-side media validation & upload error handling...'
    );
    const validVideo = validateMediaOnServer({
      originalFilename: 'studio_reel.mp4',
      mimeType: 'video/mp4',
      fileSizeBytes: 5 * 1024 * 1024,
    });
    assert.equal(validVideo.valid, true);
    assert.equal(validVideo.mediaKind, 'video');

    const validImage = validateMediaOnServer({
      originalFilename: 'cover_post.png',
      mimeType: 'image/png',
      fileSizeBytes: 512 * 1024,
    });
    assert.equal(validImage.valid, true);
    assert.equal(validImage.mediaKind, 'image');

    const invalidExecutable = validateMediaOnServer({
      originalFilename: 'malicious.exe',
      mimeType: 'application/x-msdownload',
      fileSizeBytes: 1024,
    });
    assert.equal(invalidExecutable.valid, false);

    const mismatchedMime = validateMediaOnServer({
      originalFilename: 'trick.mp4',
      mimeType: 'text/plain',
      fileSizeBytes: 2048,
    });
    assert.equal(mismatchedMime.valid, false);

    const oversizedImage = validateMediaOnServer({
      originalFilename: 'huge.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: 50 * 1024 * 1024,
    });
    assert.equal(oversizedImage.valid, false);

    const badUploadRes = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        originalFilename: 'bad_script.sh',
        mimeType: 'application/x-sh',
        fileSizeBytes: 1200,
      }),
    });
    assert.equal(badUploadRes.status, 400);

    const goodUploadRes = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        originalFilename: 'test_card.png',
        mimeType: 'image/png',
        fileSizeBytes: 2048,
        width: 1080,
        height: 1080,
      }),
    });
    assert.equal(goodUploadRes.status, 201);
    const goodUploadJson = (await goodUploadRes.json()) as {
      success: boolean;
      media: { id: string };
    };
    assert.ok(goodUploadJson.media.id);

    const delMediaRes = await fetch(
      `${baseUrl}/api/media/${goodUploadJson.media.id}`,
      {
        method: 'DELETE',
        headers: buildHeaders({}, sessionCookie),
      }
    );
    assert.equal(delMediaRes.status, 200);
    console.log(
      '   ✓ Media validation, storage upload, and deletion verified.\n'
    );

    // ------------------------------------------------------------------------
    // Test 5: Token Encryption at Rest & Account Disconnection
    // ------------------------------------------------------------------------
    console.log(
      '5. Testing AES-256-GCM token encryption at rest and disconnection...'
    );
    const sampleSecretToken =
      'EAABsbCS1iHgBO_SensitiveMetaAccessToken_987654321';
    const ciphertext = encryptTokenAtRest(sampleSecretToken);
    assert.ok(!ciphertext.includes(sampleSecretToken));
    const decrypted = decryptTokenAtRest(ciphertext);
    assert.equal(decrypted, sampleSecretToken);

    const savedAcct = await dbRepository.upsertSocialAccount(
      defaultBundle.workspace.id,
      'facebook',
      {
        status: 'connected',
        platformAccountId: 'fb_page_101',
        accountName: 'Creator Studio Official Page',
        selectedFacebookPageId: 'fb_page_101',
        selectedFacebookPageName: 'Creator Studio Official Page',
        encryptedUserAccessToken: ciphertext,
        encryptedPageAccessToken: ciphertext,
        connectedAt: new Date().toISOString(),
      }
    );
    const publicDto = toPublicSocialAccountDTO(savedAcct);
    const serializedDto = JSON.stringify(publicDto);
    assert.ok(
      !serializedDto.includes(sampleSecretToken) &&
        !serializedDto.includes(ciphertext)
    );

    const discRes = await fetch(`${baseUrl}/api/oauth/meta/disconnect`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({ platform: 'facebook' }),
    });
    assert.equal(discRes.status, 200);
    console.log(
      '   ✓ AES-256-GCM encryption, DTO sanitization, and account disconnection verified.\n'
    );

    // ------------------------------------------------------------------------
    // Test 6 (Phase 5): Pre-Flight Publishing Validation & Honest Unconfigured Failure
    // ------------------------------------------------------------------------
    console.log(
      '6. Testing Phase 5 pre-flight validation & honest unconfigured failure...'
    );

    // Missing media and platforms should be rejected with 400
    const invalidPubRes = await fetch(`${baseUrl}/api/publishing/publish`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        draft: {
          title: 'Invalid Draft',
          caption: 'No media or platform',
          platforms: [],
          publishMode: 'immediate',
          mediaMeta: null,
        },
      }),
    });
    assert.equal(invalidPubRes.status, 400);
    const invalidPubJson = (await invalidPubRes.json()) as {
      success: boolean;
      errorCode: string;
    };
    assert.equal(invalidPubJson.errorCode, 'VALIDATION_ERROR');

    // Over-limit hashtags (> 30) should fail validation
    const manyHashtags = Array.from({ length: 32 }, (_, i) => `#tag${i}`).join(
      ' '
    );
    const hashtagCheck = validateDraftForPublishing({
      id: 'd_test',
      workspaceId: defaultBundle.workspace.id,
      title: 'Hashtag test',
      internalNotes: '',
      caption: manyHashtags,
      firstComment: '',
      platforms: ['instagram'],
      publishMode: 'immediate',
      scheduledDate: '',
      scheduledTime: '',
      status: 'draft',
      mediaMeta: {
        id: 'm1',
        draftId: 'd_test',
        mediaStorageId: null,
        kind: 'image',
        name: 'photo.jpg',
        type: 'image/jpeg',
        sizeBytes: 10240,
        storageUrl: 'https://res.cloudinary.com/demo/image/upload/photo.jpg',
        publicId: 'photo',
        provider: 'cloudinary',
        isPermanentCloud: true,
        durationSeconds: null,
        width: 1080,
        height: 1080,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    assert.equal(hashtagCheck.valid, false);

    // When Meta credentials are not configured, publishing must fail honestly with CONFIGURATION_REQUIRED (never fake success)
    setPublishingTransportForTesting(null, false);
    const unconfRes = await fetch(`${baseUrl}/api/publishing/publish`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        draft: {
          title: 'Unconfigured Meta Test',
          caption: 'Testing honest failure when Meta credentials are missing',
          platforms: ['instagram'],
          publishMode: 'immediate',
          mediaMeta: {
            kind: 'image',
            name: 'card.png',
            type: 'image/png',
            sizeBytes: 4096,
            storageUrl: 'https://res.cloudinary.com/demo/image/upload/card.png',
            publicId: 'card_1',
            provider: 'cloudinary',
            isPermanentCloud: true,
            width: 1080,
            height: 1080,
          },
        },
      }),
    });
    assert.equal(unconfRes.status, 200);
    const unconfJson = (await unconfRes.json()) as {
      draft: { id: string; status: string };
      jobs: Array<{ status: string; errorCode: string }>;
    };
    assert.equal(unconfJson.jobs[0].status, 'failed');
    assert.equal(unconfJson.jobs[0].errorCode, 'CONFIGURATION_REQUIRED');
    assert.equal(unconfJson.draft.status, 'failed');
    console.log(
      '   ✓ Pre-flight validation and honest CONFIGURATION_REQUIRED failure verified.\n'
    );

    // ------------------------------------------------------------------------
    // Test 7 (Phase 5): Independent Platform Status, Partial Failure & Selective Retry
    // ------------------------------------------------------------------------
    console.log(
      '7. Testing independent platform statuses, partial failure, duplicate protection & selective retry...'
    );

    let igShouldFail = true;
    let fbCallCount = 0;
    let igCallCount = 0;

    setPublishingTransportForTesting(
      {
        async createInstagramContainer() {
          igCallCount += 1;
          if (igShouldFail) {
            throw new Error(
              'Simulated Instagram container API error on first attempt'
            );
          }
          return {
            containerId: 'ig_container_9001',
            rawResponse: { id: 'ig_container_9001' },
          };
        },
        async getInstagramContainerStatus() {
          return {
            statusCode: 'FINISHED',
            rawResponse: { id: 'ig_container_9001', status_code: 'FINISHED' },
          };
        },
        async publishInstagramContainer() {
          return {
            externalPostId: 'ig_media_777',
            publishedUrl: 'https://www.instagram.com/p/CMStudio777/',
            firstCommentId: 'ig_comment_1',
            rawResponse: { id: 'ig_media_777' },
          };
        },
        async publishToFacebookPage() {
          fbCallCount += 1;
          return {
            externalPostId: 'fb_post_888',
            publishedUrl: 'https://www.facebook.com/fb_page_101/posts/888',
            firstCommentId: 'fb_comment_1',
            rawResponse: { id: 'fb_post_888' },
          };
        },
      },
      true
    );

    // Connect both Instagram Creator and Facebook Page accounts in DB with encrypted tokens
    await dbRepository.upsertSocialAccount(
      defaultBundle.workspace.id,
      'facebook',
      {
        status: 'connected',
        platformAccountId: 'fb_page_101',
        selectedFacebookPageId: 'fb_page_101',
        selectedFacebookPageName: 'CM Studio Page',
        encryptedPageAccessToken: ciphertext,
        encryptedUserAccessToken: ciphertext,
      }
    );
    await dbRepository.upsertSocialAccount(
      defaultBundle.workspace.id,
      'instagram',
      {
        status: 'connected',
        platformAccountId: 'ig_creator_202',
        accountName: 'CM Studio IG',
        accountHandle: '@cmstudio',
        encryptedPageAccessToken: ciphertext,
        encryptedUserAccessToken: ciphertext,
      }
    );

    // Publish to BOTH Instagram and Facebook where Facebook succeeds and Instagram fails
    const dualRes = await fetch(`${baseUrl}/api/publishing/publish`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        draft: {
          title: 'Dual Platform Launch Video',
          caption: 'Testing independent platform status #creator',
          firstComment: 'Follow for more behind-the-scenes!',
          platforms: ['instagram', 'facebook'],
          publishMode: 'immediate',
          mediaMeta: {
            kind: 'video',
            name: 'launch_reel.mp4',
            type: 'video/mp4',
            sizeBytes: 5242880,
            storageUrl:
              'https://res.cloudinary.com/demo/video/upload/launch_reel.mp4',
            publicId: 'launch_reel',
            provider: 'cloudinary',
            isPermanentCloud: true,
            durationSeconds: 15,
            width: 1080,
            height: 1920,
          },
        },
      }),
    });
    assert.equal(dualRes.status, 200);
    const dualJson = (await dualRes.json()) as {
      draft: {
        id: string;
        status: string;
        platformJobs: Array<{
          id: string;
          platform: string;
          status: string;
          publishedUrl: string | null;
        }>;
      };
    };

    const fbJob = dualJson.draft.platformJobs.find(
      (j) => j.platform === 'facebook'
    );
    const igJob = dualJson.draft.platformJobs.find(
      (j) => j.platform === 'instagram'
    );
    assert.ok(fbJob && igJob);
    assert.equal(fbJob.status, 'published', 'Facebook job should succeed');
    assert.equal(
      fbJob.publishedUrl,
      'https://www.facebook.com/fb_page_101/posts/888'
    );
    assert.equal(igJob.status, 'failed', 'Instagram job should fail');
    assert.notEqual(
      dualJson.draft.status,
      'published',
      'CRITICAL: Post must NEVER be marked published when only one platform succeeded'
    );
    assert.equal(dualJson.draft.status, 'failed');
    assert.equal(fbCallCount, 1);
    assert.equal(igCallCount, 1);

    // Now allow Instagram to succeed and retry failed platforms for the draft
    igShouldFail = false;
    const retryRes = await fetch(
      `${baseUrl}/api/publishing/drafts/${dualJson.draft.id}/retry`,
      {
        method: 'POST',
        headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      }
    );
    assert.equal(retryRes.status, 200);
    const retryJson = (await retryRes.json()) as {
      draft: {
        id: string;
        status: string;
        platformJobs: Array<{
          platform: string;
          status: string;
          publishedUrl: string | null;
        }>;
      };
    };
    assert.equal(
      fbCallCount,
      1,
      'Facebook must NOT be called again when retrying failed platforms'
    );
    assert.equal(igCallCount, 2, 'Instagram should be retried once');
    assert.equal(
      retryJson.draft.status,
      'published',
      'Draft status should become published once both platforms succeed'
    );

    // Duplicate prevention: attempting to submit the already-published post again must return 409 Conflict
    const dupRes = await fetch(`${baseUrl}/api/publishing/publish`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        draftId: dualJson.draft.id,
      }),
    });
    assert.equal(
      dupRes.status,
      409,
      'Duplicate publishing of already-published post must be rejected with 409'
    );
    console.log(
      '   ✓ Independent platform statuses, partial failure protection, selective retry & duplicate prevention verified.\n'
    );

    // ------------------------------------------------------------------------
    // Test 8 (Phase 5): Scheduling, Timezone Conversion, Rescheduling, Cancellation & Due Execution
    // ------------------------------------------------------------------------
    console.log(
      '8. Testing backend scheduler, timezone handling, rescheduling & cancellation...'
    );

    const utcParsed = parseScheduledDateTimeInTimezone(
      '2027-05-15',
      '14:30',
      'UTC'
    );
    assert.equal(utcParsed?.toISOString(), '2027-05-15T14:30:00.000Z');

    const nyParsed = parseScheduledDateTimeInTimezone(
      '2027-01-15',
      '10:00',
      'America/New_York'
    );
    // January in New York is EST (UTC-5) -> 15:00 UTC
    assert.equal(nyParsed?.toISOString(), '2027-01-15T15:00:00.000Z');

    // Create a scheduled post in the future
    const schedRes = await fetch(`${baseUrl}/api/publishing/publish`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        draft: {
          title: 'Scheduled Future Post',
          caption: 'Scheduled via backend worker',
          platforms: ['facebook'],
          publishMode: 'scheduled',
          scheduledDate: '2027-06-01',
          scheduledTime: '12:00',
          mediaMeta: {
            kind: 'image',
            name: 'scheduled_banner.png',
            type: 'image/png',
            sizeBytes: 8192,
            storageUrl:
              'https://res.cloudinary.com/demo/image/upload/scheduled_banner.png',
            publicId: 'scheduled_banner',
            provider: 'cloudinary',
            isPermanentCloud: true,
            width: 1080,
            height: 1080,
          },
        },
      }),
    });
    assert.equal(schedRes.status, 200);
    const schedJson = (await schedRes.json()) as {
      draft: { id: string; status: string };
      jobs: Array<{ id: string; status: string; scheduledFor: string }>;
    };
    assert.equal(schedJson.jobs[0].status, 'scheduled');

    // Edit scheduled timing before processing
    const reschedRes = await fetch(
      `${baseUrl}/api/publishing/drafts/${schedJson.draft.id}/schedule`,
      {
        method: 'PUT',
        headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
        body: JSON.stringify({
          scheduledDate: '2027-06-02',
          scheduledTime: '16:45',
        }),
      }
    );
    assert.equal(reschedRes.status, 200);
    const reschedJson = (await reschedRes.json()) as {
      updatedJobs: Array<{ scheduledFor: string }>;
    };
    assert.equal(
      reschedJson.updatedJobs[0].scheduledFor,
      '2027-06-02T16:45:00.000Z'
    );

    // Process due jobs when time reaches 2027-06-02T16:46:00.000Z
    const tickOutcome = await publishingService.processDuePublishingJobs(
      '2027-06-02T16:46:00.000Z'
    );
    assert.equal(tickOutcome.processedJobs.length, 1);
    assert.equal(tickOutcome.processedJobs[0].status, 'published');

    // Create another scheduled post and cancel it before processing
    const cancelTargetRes = await fetch(`${baseUrl}/api/publishing/publish`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        draft: {
          title: 'To Be Cancelled Post',
          caption: 'Testing schedule cancellation',
          platforms: ['instagram'],
          publishMode: 'scheduled',
          scheduledDate: '2027-08-10',
          scheduledTime: '09:00',
          mediaMeta: {
            kind: 'image',
            name: 'cancel_test.png',
            type: 'image/png',
            sizeBytes: 4096,
            storageUrl:
              'https://res.cloudinary.com/demo/image/upload/cancel_test.png',
            publicId: 'cancel_test',
            provider: 'cloudinary',
            isPermanentCloud: true,
            width: 1080,
            height: 1080,
          },
        },
      }),
    });
    assert.equal(cancelTargetRes.status, 200);
    const cancelTargetJson = (await cancelTargetRes.json()) as {
      draft: { id: string };
    };

    const cancelRes = await fetch(
      `${baseUrl}/api/publishing/drafts/${cancelTargetJson.draft.id}/cancel`,
      {
        method: 'POST',
        headers: buildHeaders({}, sessionCookie),
      }
    );
    assert.equal(cancelRes.status, 200);
    const cancelJson = (await cancelRes.json()) as {
      draft: { status: string };
      cancelledCount: number;
    };
    assert.equal(cancelJson.cancelledCount, 1);
    assert.equal(cancelJson.draft.status, 'draft');
    console.log(
      '   ✓ Scheduling, timezone conversion, rescheduling, due job execution & cancellation verified.\n'
    );

    // Verify computeAggregateDraftStatus unit invariants directly
    assert.equal(
      computeAggregateDraftStatus(
        ['instagram', 'facebook'],
        [
          { platform: 'instagram', status: 'published', createdAt: '2026-11-18T00:00:00Z' } as never,
          { platform: 'facebook', status: 'failed', createdAt: '2026-11-18T00:00:00Z' } as never,
        ]
      ),
      'failed'
    );

    // ------------------------------------------------------------------------
    // Test 9 (Phase 6): Media Library & Active Publishing Job Deletion Protection
    // ------------------------------------------------------------------------
    console.log(
      '9. Testing Media Library listing, reuse, and active publishing job deletion lock...'
    );
    const libUploadRes = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        originalFilename: 'locked_scheduled_video.mp4',
        mimeType: 'video/mp4',
        fileSizeBytes: 3145728,
        durationSeconds: 12,
        width: 1080,
        height: 1920,
      }),
    });
    assert.equal(libUploadRes.status, 201);
    const libUploadJson = (await libUploadRes.json()) as {
      media: { id: string; storageUrl: string };
      mediaLibrary: Array<{ id: string; inUseByActiveJobs: boolean }>;
    };
    const lockedMediaId = libUploadJson.media.id;
    assert.ok(lockedMediaId);

    // Schedule a post referencing this uploaded media asset
    const lockedSchedRes = await fetch(`${baseUrl}/api/publishing/publish`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        draft: {
          title: 'Post Locking Media Asset',
          caption: 'This scheduled post references lockedMediaId',
          platforms: ['instagram'],
          publishMode: 'scheduled',
          scheduledDate: '2027-09-15',
          scheduledTime: '14:00',
          mediaMeta: {
            mediaStorageId: lockedMediaId,
            kind: 'video',
            name: 'locked_scheduled_video.mp4',
            type: 'video/mp4',
            sizeBytes: 3145728,
            storageUrl:
              libUploadJson.media.storageUrl ||
              'https://res.cloudinary.com/demo/video/upload/locked.mp4',
            publicId: 'locked_vid',
            provider: 'cloudinary',
            isPermanentCloud: true,
            durationSeconds: 12,
            width: 1080,
            height: 1920,
          },
        },
      }),
    });
    assert.equal(lockedSchedRes.status, 200);
    const lockedSchedJson = (await lockedSchedRes.json()) as {
      draft: { id: string };
    };

    // Attempting to delete the media while the scheduled job is active MUST fail with 409 Conflict
    const blockedDelRes = await fetch(
      `${baseUrl}/api/media/${encodeURIComponent(lockedMediaId)}`,
      {
        method: 'DELETE',
        headers: buildHeaders({}, sessionCookie),
      }
    );
    assert.equal(
      blockedDelRes.status,
      409,
      'Deleting media used by an active scheduled job must be rejected with 409 Conflict'
    );
    const blockedDelJson = (await blockedDelRes.json()) as {
      errorCode: string;
    };
    assert.equal(blockedDelJson.errorCode, 'MEDIA_IN_ACTIVE_PUBLISHING_JOB');

    // Cancel the scheduled job, then verify the media CAN be deleted
    await fetch(
      `${baseUrl}/api/publishing/drafts/${encodeURIComponent(lockedSchedJson.draft.id)}/cancel`,
      {
        method: 'POST',
        headers: buildHeaders({}, sessionCookie),
      }
    );
    const unlockedDelRes = await fetch(
      `${baseUrl}/api/media/${encodeURIComponent(lockedMediaId)}`,
      {
        method: 'DELETE',
        headers: buildHeaders({}, sessionCookie),
      }
    );
    assert.equal(
      unlockedDelRes.status,
      200,
      'Media deletion should succeed once no active publishing jobs reference it'
    );
    console.log(
      '   ✓ Media Library listing and active publishing job deletion protection verified.\n'
    );

    // ------------------------------------------------------------------------
    // Test 10 (Phase 6): Caption Templates CRUD, Draft Autosave & Persistent Notifications
    // ------------------------------------------------------------------------
    console.log(
      '10. Testing Caption Templates CRUD, Draft Autosave, and Persistent Notifications...'
    );
    const createTplRes = await fetch(`${baseUrl}/api/templates`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        title: 'Launch Day Hook',
        category: 'Product Launch',
        caption: 'Big studio update dropping today! #creator #studio',
        firstComment: 'Link in bio for full release notes.',
        platformScope: 'both',
        instagramCaptionOverride: 'IG Exclusive: Big studio update! #reels',
        facebookCaptionOverride: '',
      }),
    });
    assert.equal(createTplRes.status, 201);
    const createTplJson = (await createTplRes.json()) as {
      template: { id: string; title: string; category: string };
    };
    assert.equal(createTplJson.template.title, 'Launch Day Hook');

    const updateTplRes = await fetch(
      `${baseUrl}/api/templates/${encodeURIComponent(createTplJson.template.id)}`,
      {
        method: 'PUT',
        headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
        body: JSON.stringify({
          title: 'Updated Launch Hook',
          category: 'Announcement',
          caption: 'Updated caption text #creator',
        }),
      }
    );
    assert.equal(updateTplRes.status, 200);
    const updateTplJson = (await updateTplRes.json()) as {
      template: { title: string; category: string };
    };
    assert.equal(updateTplJson.template.title, 'Updated Launch Hook');

    const delTplRes = await fetch(
      `${baseUrl}/api/templates/${encodeURIComponent(createTplJson.template.id)}`,
      {
        method: 'DELETE',
        headers: buildHeaders({}, sessionCookie),
      }
    );
    assert.equal(delTplRes.status, 200);

    // Draft Autosave (isAutosave: true creates/updates draft without spamming activity log)
    const autosaveCreateRes = await fetch(`${baseUrl}/api/drafts`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        title: 'Autosaved Draft Post',
        caption: 'Typing in progress...',
        platforms: ['instagram'],
        publishMode: 'immediate',
        isAutosave: true,
      }),
    });
    assert.equal(autosaveCreateRes.status, 200);
    const autosaveCreateJson = (await autosaveCreateRes.json()) as {
      draft: { id: string; caption: string };
      activity: unknown;
    };
    assert.ok(autosaveCreateJson.draft.id);
    assert.equal(
      Boolean(autosaveCreateJson.activity),
      false,
      'Silent autosave must not create noisy activity log entries'
    );

    // Persistent Notifications listing and mark-all-read
    const notifRes = await fetch(`${baseUrl}/api/notifications`, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(notifRes.status, 200);
    const notifJson = (await notifRes.json()) as {
      notifications: Array<{ id: string; isRead: boolean }>;
    };
    assert.ok(
      notifJson.notifications.length > 0,
      'Notifications should be recorded from publishing and media upload events'
    );

    const markAllRes = await fetch(`${baseUrl}/api/notifications/read-all`, {
      method: 'POST',
      headers: buildHeaders({}, sessionCookie),
    });
    assert.equal(markAllRes.status, 200);
    const markAllJson = (await markAllRes.json()) as {
      notifications: Array<{ isRead: boolean }>;
    };
    assert.ok(
      markAllJson.notifications.every((n) => n.isRead),
      'All notifications should be marked as read'
    );
    console.log(
      '   ✓ Caption Templates CRUD, Draft Autosave, and Persistent Notifications verified.\n'
    );

    // ------------------------------------------------------------------------
    // Test 11 (Phase 3 Mandatory Authentication Security Suite):
    // Registration, Duplicate Email, Email Format, Password Hashing, Login,
    // Wrong Password, Non-Existent Email, Empty Credentials, Random Credentials,
    // Protected Routes, Forged Session, Multi-User Workspace Isolation,
    // Logout & Browser Refresh (No Automatic / Fake Session)
    // ------------------------------------------------------------------------
    console.log(
      '11. Running Mandatory Authentication Security Test Suite (12 scenarios)...'
    );

    // 11.1 Reject invalid email formats during registration
    for (const badEmail of [
      'not-an-email',
      '@',
      'creator@',
      '@cmstudio.local',
      'creator@cmstudio',
      'creator..double@cmstudio.local',
      '.leadingdot@cmstudio.local',
    ]) {
      const badEmailRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          email: badEmail,
          password: 'StrongPassword!2026',
        }),
      });
      assert.equal(
        badEmailRes.status,
        400,
        `Invalid email format "${badEmail}" must be rejected with HTTP 400`
      );
    }

    // 11.2 Register a new account
    const secondEmail = `isolated_${Date.now()}@cmstudio.local`;
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        email: secondEmail,
        password: 'StrongPassword!2026',
        displayName: 'Second Creator',
      }),
    });
    assert.equal(regRes.status, 201, 'User registration must return HTTP 201');
    const secondSetCookie = extractSetCookieLines(regRes).join('; ');
    assert.ok(
      secondSetCookie && secondSetCookie.includes('HttpOnly'),
      'Registration must issue an HTTP-only session cookie'
    );
    const secondCookie = extractCookiePair(regRes, 'cm_studio_session');
    assert.ok(secondCookie.startsWith('cm_studio_session='));

    // Verify stored user record hashes password with scrypt and NEVER stores plaintext
    const storedSecondUser = await dbRepository.findUserByEmail(secondEmail);
    assert.ok(storedSecondUser, 'Registered user must be persisted in database');
    assert.notEqual(
      storedSecondUser.passwordHash,
      'StrongPassword!2026',
      'Plaintext password must NEVER be stored'
    );
    assert.ok(
      /^[0-9a-f]{32}:[0-9a-f]{128}$/i.test(storedSecondUser.passwordHash),
      'Password must be stored as a salted scrypt hash (salt:derivedKey)'
    );

    // 11.3 Register the same email twice (exact and case-insensitive)
    const dupRegRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        email: secondEmail.toUpperCase(),
        password: 'AnotherPassword!2026',
      }),
    });
    assert.equal(
      dupRegRes.status,
      409,
      'Duplicate email registration must be rejected with HTTP 409'
    );

    // 11.4 Verify /api/auth/me returns the newly registered user
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: secondCookie },
    });
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as {
      user: { email: string; displayName: string };
    };
    assert.equal(meJson.user.email, secondEmail);

    // 11.5 Multi-user workspace isolation (User B cannot access User A's workspace)
    const userBDraftsRes = await fetch(`${baseUrl}/api/drafts`, {
      headers: { Cookie: secondCookie },
    });
    assert.equal(userBDraftsRes.status, 200);
    const userBDraftsJson = (await userBDraftsRes.json()) as {
      drafts: Array<{ id: string }>;
    };
    assert.equal(
      userBDraftsJson.drafts.length,
      0,
      'Second user workspace must be strictly isolated from User A drafts'
    );

    const crossGetRes = await fetch(
      `${baseUrl}/api/drafts/${encodeURIComponent(autosaveCreateJson.draft.id)}`,
      {
        headers: { Cookie: secondCookie },
      }
    );
    assert.equal(
      crossGetRes.status,
      404,
      'User B must not be able to read User A draft by ID'
    );

    const crossPutRes = await fetch(
      `${baseUrl}/api/drafts/${encodeURIComponent(autosaveCreateJson.draft.id)}`,
      {
        method: 'PUT',
        headers: buildHeaders({ 'Content-Type': 'application/json' }, secondCookie),
        body: JSON.stringify({
          title: 'Hijacked Title',
          caption: 'Hijacked Caption',
          platforms: ['instagram'],
        }),
      }
    );
    assert.equal(
      crossPutRes.status,
      404,
      'User B must not be able to update User A draft via PUT'
    );

    const crossPostRes = await fetch(`${baseUrl}/api/drafts`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, secondCookie),
      body: JSON.stringify({
        id: autosaveCreateJson.draft.id,
        title: 'Hijacked via POST',
        caption: 'Hijacked Caption',
        platforms: ['instagram'],
      }),
    });
    assert.equal(
      crossPostRes.status,
      403,
      'User B must be blocked with 403 when attempting to upsert a draft ID owned by User A'
    );

    const crossDelRes = await fetch(
      `${baseUrl}/api/drafts/${encodeURIComponent(autosaveCreateJson.draft.id)}`,
      {
        method: 'DELETE',
        headers: buildHeaders({}, secondCookie),
      }
    );
    assert.equal(
      crossDelRes.status,
      404,
      'User B must not be able to delete User A draft'
    );

    const crossPubRes = await fetch(`${baseUrl}/api/publishing/publish`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, secondCookie),
      body: JSON.stringify({
        draftId: autosaveCreateJson.draft.id,
      }),
    });
    assert.equal(
      crossPubRes.status,
      404,
      'User B must not be able to publish User A draft'
    );

    // 11.6 Login with incorrect password -> HTTP 401
    const badLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        email: secondEmail,
        password: 'WrongPassword123',
      }),
    });
    assert.equal(badLoginRes.status, 401, 'Incorrect password must return HTTP 401');
    const badLoginJson = (await badLoginRes.json()) as {
      success: boolean;
      error: string;
    };
    assert.equal(badLoginJson.success, false);
    assert.equal(badLoginJson.error, 'Invalid email or password.');

    // 11.7 Login with non-existent email -> HTTP 401 with identical message (no account enumeration)
    const nonExistentLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        email: `nonexistent_user_${Date.now()}@cmstudio.local`,
        password: 'StrongPassword!2026',
      }),
    });
    assert.equal(
      nonExistentLoginRes.status,
      401,
      'Non-existent account login must return HTTP 401'
    );
    const nonExistentJson = (await nonExistentLoginRes.json()) as {
      success: boolean;
      error: string;
    };
    assert.equal(nonExistentJson.success, false);
    assert.equal(
      nonExistentJson.error,
      badLoginJson.error,
      'Non-existent email error message must be identical to wrong password message'
    );

    // 11.8 Login with empty credentials -> HTTP 401
    for (const emptyPayload of [
      {},
      { email: '', password: '' },
      { email: '   ', password: 'StrongPassword!2026' },
      { email: secondEmail, password: '' },
    ]) {
      const emptyRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(emptyPayload),
      });
      assert.equal(
        emptyRes.status,
        401,
        'Empty credentials must be rejected with HTTP 401'
      );
    }

    // 11.9 CRITICAL TEST: Random email and random password combinations must NEVER produce a successful login
    for (let i = 0; i < 10; i++) {
      const randEmail = `random_probe_${Date.now()}_${i}_${Math.random()
        .toString(36)
        .slice(2)}@example.org`;
      const randPassword = `RandomSecret_${Math.random()
        .toString(36)
        .slice(2)}_${Date.now()}!`;
      const randRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ email: randEmail, password: randPassword }),
      });
      assert.equal(
        randRes.status,
        401,
        `CRITICAL: Random credentials (${randEmail}) must return 401, got ${randRes.status}`
      );
      const randData = (await randRes.json()) as { success: boolean };
      assert.equal(randData.success, false);
      const randCookie = extractCookiePair(randRes, 'cm_studio_session');
      const randSetCookie = extractSetCookieLines(randRes).join('; ');
      assert.ok(
        !randCookie ||
          randSetCookie.includes('Max-Age=0') ||
          randSetCookie.includes('Expires=Thu, 01 Jan 1970'),
        'Random login failure must NEVER issue a live session cookie'
      );
    }

    // 11.10 Login with correct email and password -> HTTP 200 & genuine server-side session
    const goodLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        email: secondEmail,
        password: 'StrongPassword!2026',
      }),
    });
    assert.equal(goodLoginRes.status, 200, 'Valid login must return HTTP 200');
    const loginCookie = extractCookiePair(goodLoginRes, 'cm_studio_session');
    assert.ok(loginCookie.startsWith('cm_studio_session='));

    // Verify POST /api/auth/bootstrap succeeds ONLY when a valid session cookie is presented
    const validBootRes = await fetch(`${baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: buildHeaders({}, loginCookie),
    });
    assert.equal(validBootRes.status, 200);
    const validBootJson = (await validBootRes.json()) as {
      success: boolean;
      authenticated: boolean;
      user: { email: string };
    };
    assert.equal(validBootJson.success, true);
    assert.equal(validBootJson.authenticated, true);
    assert.equal(validBootJson.user.email, secondEmail);

    // 11.11 Logout revokes the actual session in persistent storage
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: buildHeaders({}, loginCookie),
    });
    assert.equal(logoutRes.status, 200);

    const afterLogoutMeRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: loginCookie },
    });
    assert.equal(
      afterLogoutMeRes.status,
      401,
      'Revoked session token must return 401 on GET /api/auth/me after logout'
    );

    const afterLogoutWksRes = await fetch(`${baseUrl}/api/workspace`, {
      headers: { Cookie: loginCookie },
    });
    assert.equal(
      afterLogoutWksRes.status,
      401,
      'Revoked session token must return 401 on GET /api/workspace after logout'
    );

    // 11.12 Verify browser refresh (calling /api/auth/bootstrap or /api/workspace after logout or without session)
    // NEVER creates a fake or automatic authenticated session
    const refreshBootWithOldCookie = await fetch(
      `${baseUrl}/api/auth/bootstrap`,
      {
        method: 'POST',
        headers: buildHeaders({}, loginCookie),
      }
    );
    assert.equal(
      refreshBootWithOldCookie.status,
      401,
      'Refreshing browser with logged-out cookie must return 401 and never auto-authenticate'
    );
    const refreshBootNoCookie = await fetch(`${baseUrl}/api/auth/bootstrap`, {
      method: 'POST',
      headers: buildHeaders(),
    });
    assert.equal(
      refreshBootNoCookie.status,
      401,
      'Refreshing browser without a cookie must return 401 and never auto-authenticate'
    );

    console.log(
      '   ✓ All 12 Mandatory Authentication Security tests passed (including 10/10 random credential rejections).\n'
    );

    // ------------------------------------------------------------------------
    // Test 12 (Audit): XSS Protection, CSRF Origin Guard, Security Headers, Expired Token Handling & Interrupted Job Recovery
    // ------------------------------------------------------------------------
    console.log(
      '12. Testing OAuth XSS escaping, CSRF Origin guard, Security Headers, Expired Token handling & Interrupted Job recovery...'
    );
    const csrfRes = await fetch(`${baseUrl}/api/drafts`, {
      method: 'POST',
      headers: {
        ...buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
        Origin: 'https://malicious-attacker.example.com',
      },
      body: JSON.stringify({
        title: 'CSRF Attempt',
        caption: 'Should be blocked by Origin guard',
      }),
    });
    assert.equal(
      csrfRes.status,
      403,
      'Cross-origin state-changing request from untrusted Origin must be blocked with 403'
    );

    const xssInit = await metaOAuthService.initiateOAuth({
      workspaceId: defaultBundle.workspace.id,
      userId: defaultBundle.user.id,
      platform: 'instagram',
    });
    const xssRes = await fetch(
      `${baseUrl}/api/oauth/meta/callback?state=${encodeURIComponent(xssInit.state || '')}&error=access_denied&error_description=${encodeURIComponent('<script>alert("xss")</script>')}`,
      {
        headers: { Accept: 'text/html' },
      }
    );
    assert.equal(xssRes.status, 400);
    assert.equal(
      xssRes.headers.get('x-content-type-options'),
      'nosniff',
      'Security header X-Content-Type-Options: nosniff must be present'
    );
    assert.equal(
      xssRes.headers.get('referrer-policy'),
      'strict-origin-when-cross-origin',
      'Security header Referrer-Policy must be present'
    );
    const xssHtml = await xssRes.text();
    assert.equal(
      xssHtml.includes('<script>alert("xss")</script>'),
      false,
      'CRITICAL: Unescaped <script> tag must NEVER appear in OAuth callback HTML'
    );
    assert.ok(
      xssHtml.includes('&lt;script&gt;') && xssHtml.includes('\\u003cscript\\u003e'),
      'Both HTML body and JSON script payload must escape < and > characters'
    );

    // Test expired token handling during publishing
    await dbRepository.upsertSocialAccount(
      defaultBundle.workspace.id,
      'facebook',
      {
        status: 'connected',
        platformAccountId: 'fb_user_999',
        accountName: 'CM Studio Page',
        selectedFacebookPageId: 'fb_page_101',
        selectedFacebookPageName: 'CM Studio Official Page',
        encryptedUserAccessToken: encryptTokenAtRest('EAABsbCS_expired_token'),
        encryptedPageAccessToken: encryptTokenAtRest(
          'EAABsbCS_expired_page_token'
        ),
        tokenExpiresAt: new Date(Date.now() - 60_000).toISOString(), // Expired 1 minute ago
      }
    );

    const expiredPubRes = await fetch(`${baseUrl}/api/publishing/publish`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }, sessionCookie),
      body: JSON.stringify({
        draft: {
          title: 'Expired Token Test Post',
          caption: 'Should fail cleanly with TOKEN_EXPIRED',
          platforms: ['facebook'],
          publishMode: 'immediate',
          mediaMeta: {
            kind: 'image',
            name: 'expired_test.png',
            type: 'image/png',
            sizeBytes: 4096,
            storageUrl:
              'https://res.cloudinary.com/demo/image/upload/expired_test.png',
            publicId: 'expired_test',
            provider: 'cloudinary',
            isPermanentCloud: true,
            width: 1080,
            height: 1080,
          },
        },
      }),
    });
    assert.equal(expiredPubRes.status, 200);
    const expiredPubJson = (await expiredPubRes.json()) as {
      jobs: Array<{ status: string; errorCode: string; retryEligible: boolean }>;
    };
    assert.equal(expiredPubJson.jobs[0].status, 'failed');
    assert.equal(
      expiredPubJson.jobs[0].errorCode,
      'TOKEN_EXPIRED',
      'Expired OAuth token must fail with TOKEN_EXPIRED'
    );

    // Test interrupted job recovery
    const staleLockIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const stuckJob = await dbRepository.createPublishingJob({
      id: `pjob_stuck_${Date.now()}`,
      workspaceId: defaultBundle.workspace.id,
      draftId: null,
      platform: 'instagram',
      status: 'processing',
      publishMode: 'immediate',
      scheduledFor: null,
      timezone: 'UTC',
      title: 'Interrupted Job',
      caption: 'Testing stale lock recovery',
      firstComment: '',
      mediaKind: 'image',
      mediaName: 'stuck.png',
      mediaMimeType: 'image/png',
      mediaSizeBytes: 2048,
      mediaStorageUrl: 'https://res.cloudinary.com/demo/image/upload/stuck.png',
      mediaProvider: 'cloudinary',
      isPermanentCloud: true,
      idempotencyKey: null,
      attemptCount: 1,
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
      lockedAt: staleLockIso,
      publishedAt: null,
    });

    const recoveredCount = await dbRepository.recoverInterruptedPublishingJobs(
      new Date(Date.now() - 5 * 60 * 1000).toISOString()
    );
    assert.equal(recoveredCount, 1, 'Stale processing job should be recovered');
    const recoveredJob = await dbRepository.getPublishingJobById(
      stuckJob.id,
      defaultBundle.workspace.id
    );
    assert.equal(
      recoveredJob?.status,
      'pending',
      'Recovered job with remaining attempts should return to pending status'
    );
    assert.equal(recoveredJob?.lockedAt, null);
    console.log(
      '   ✓ OAuth XSS escaping, security headers, expired token handling & interrupted job recovery verified.\n'
    );

    // ------------------------------------------------------------------------
    // Test 13 (Production Deployment Security):
    // Strict CSRF Enforcement on Auth Routes, No Wildcard *.run.app Trust,
    // Reverse-Proxy Same-Origin HTTPS Cookies & Exact ALLOWED_ORIGINS
    // ------------------------------------------------------------------------
    console.log(
      '13. Testing production CSRF token enforcement, exact Origin validation, proxy HTTPS cookies & ALLOWED_ORIGINS...'
    );

    // 13.1 Login and Registration must NEVER bypass CSRF token validation
    for (const authEndpoint of ['/api/auth/register', '/api/auth/login']) {
      const noCsrfRes = await fetch(`${baseUrl}${authEndpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: `nocsrf_${Date.now()}@cmstudio.local`,
          password: 'StrongPassword!2026',
        }),
      });
      assert.equal(
        noCsrfRes.status,
        403,
        `${authEndpoint} without CSRF token must return 403`
      );
      const noCsrfJson = (await noCsrfRes.json()) as { errorCode: string };
      assert.equal(noCsrfJson.errorCode, 'CSRF_TOKEN_MISSING');

      const badCsrfRes = await fetch(`${baseUrl}${authEndpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: csrfCookie,
          'X-CSRF-Token': 'tampered.token.value',
        },
        body: JSON.stringify({
          email: `badcsrf_${Date.now()}@cmstudio.local`,
          password: 'StrongPassword!2026',
        }),
      });
      assert.equal(
        badCsrfRes.status,
        403,
        `${authEndpoint} with forged CSRF token must return 403`
      );
      const badCsrfJson = (await badCsrfRes.json()) as { errorCode: string };
      assert.equal(badCsrfJson.errorCode, 'CSRF_TOKEN_INVALID');
    }

    // 13.2 Untrusted origins (including unrelated *.run.app hosts!) must be blocked on auth & API routes
    for (const untrustedOrigin of [
      'https://malicious-attacker.example.com',
      'https://evil-tenant.asia-east1.run.app',
    ]) {
      const untrustedLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          ...buildHeaders({ 'Content-Type': 'application/json' }),
          Origin: untrustedOrigin,
        },
        body: JSON.stringify({
          email: secondEmail,
          password: 'StrongPassword!2026',
        }),
      });
      assert.equal(
        untrustedLoginRes.status,
        403,
        `Origin ${untrustedOrigin} must be blocked on /api/auth/login (no wildcard trust)`
      );
      const untrustedLoginJson = (await untrustedLoginRes.json()) as {
        errorCode: string;
      };
      assert.equal(untrustedLoginJson.errorCode, 'CSRF_ORIGIN_MISMATCH');

      const untrustedRegRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          ...buildHeaders({ 'Content-Type': 'application/json' }),
          Origin: untrustedOrigin,
        },
        body: JSON.stringify({
          email: `evil_${Date.now()}@example.com`,
          password: 'StrongPassword!2026',
        }),
      });
      assert.equal(
        untrustedRegRes.status,
        403,
        `Origin ${untrustedOrigin} must be blocked on /api/auth/register`
      );
    }

    // 13.3 Deployed HTTPS Reverse-Proxy Same-Origin Simulation (e.g. Cloud Run / custom domain)
    // Even if APP_URL points elsewhere, exact same-origin (Origin === X-Forwarded-Proto + X-Forwarded-Host) MUST work
    const deployedOrigin = 'https://prod.creatorsmaker.example';
    const proxyHeaders = {
      'X-Forwarded-Host': 'prod.creatorsmaker.example',
      'X-Forwarded-Proto': 'https',
      Origin: deployedOrigin,
    };

    const prodCsrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      headers: proxyHeaders,
    });
    assert.equal(prodCsrfRes.status, 200);
    const prodCsrfJson = (await prodCsrfRes.json()) as {
      success: boolean;
      csrfToken: string;
    };
    const prodCsrfSetCookie = extractSetCookieLines(prodCsrfRes).join('; ');
    assert.ok(
      prodCsrfSetCookie.includes('Secure') &&
        prodCsrfSetCookie.includes('SameSite=None') &&
        prodCsrfSetCookie.includes('Partitioned'),
      'HTTPS proxy CSRF cookie must include Secure, SameSite=None, and Partitioned'
    );
    const prodCsrfCookie = extractCookiePair(prodCsrfRes, 'cm_studio_csrf');

    const prodEmail = `prod_user_${Date.now()}@cmstudio.local`;
    const prodRegRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        ...proxyHeaders,
        'Content-Type': 'application/json',
        'X-CSRF-Token': prodCsrfJson.csrfToken,
        Cookie: prodCsrfCookie,
      },
      body: JSON.stringify({
        email: prodEmail,
        password: 'ProdStrongPassword!2026',
        displayName: 'Deployed Creator',
      }),
    });
    assert.equal(
      prodRegRes.status,
      201,
      'Same-origin registration behind HTTPS proxy must succeed with 201'
    );
    const prodRegSetCookie = extractSetCookieLines(prodRegRes).join('; ');
    assert.ok(
      prodRegSetCookie.includes('HttpOnly') &&
        prodRegSetCookie.includes('Secure') &&
        prodRegSetCookie.includes('SameSite=None') &&
        prodRegSetCookie.includes('Partitioned'),
      'Deployed HTTPS session cookie must include HttpOnly, Secure, SameSite=None, and Partitioned'
    );

    const prodLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        ...proxyHeaders,
        'Content-Type': 'application/json',
        'X-CSRF-Token': prodCsrfJson.csrfToken,
        Cookie: prodCsrfCookie,
      },
      body: JSON.stringify({
        email: prodEmail,
        password: 'ProdStrongPassword!2026',
      }),
    });
    assert.equal(
      prodLoginRes.status,
      200,
      'Same-origin sign in behind HTTPS proxy must succeed with 200'
    );
    const prodSessionCookie = extractCookiePair(prodLoginRes, 'cm_studio_session');
    assert.ok(prodSessionCookie.startsWith('cm_studio_session='));

    const prodMeRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: {
        ...proxyHeaders,
        Cookie: prodSessionCookie,
      },
    });
    assert.equal(prodMeRes.status, 200);

    const prodLogoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        ...proxyHeaders,
        'X-CSRF-Token': prodCsrfJson.csrfToken,
        Cookie: mergeCookies(prodCsrfCookie, prodSessionCookie),
      },
    });
    assert.equal(prodLogoutRes.status, 200);
    const prodLogoutSetCookie = extractSetCookieLines(prodLogoutRes).join('; ');
    assert.ok(
      prodLogoutSetCookie.includes('HttpOnly') &&
        prodLogoutSetCookie.includes('Secure') &&
        prodLogoutSetCookie.includes('SameSite=None') &&
        prodLogoutSetCookie.includes('Partitioned'),
      'Cleared HTTPS session cookie must retain HttpOnly, Secure, SameSite=None, and Partitioned'
    );

    // 13.4 Explicit ALLOWED_ORIGINS support for separate frontend/backend deployments
    const prevAllowedOrigins = process.env.ALLOWED_ORIGINS;
    try {
      process.env.ALLOWED_ORIGINS = 'https://studio-web.example';

      const preflightRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://studio-web.example',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type, X-CSRF-Token',
        },
      });
      assert.equal(preflightRes.status, 204);
      assert.equal(
        preflightRes.headers.get('access-control-allow-origin'),
        'https://studio-web.example'
      );
      assert.equal(
        preflightRes.headers.get('access-control-allow-credentials'),
        'true'
      );
      assert.ok(
        (preflightRes.headers.get('access-control-allow-headers') || '').includes(
          'X-CSRF-Token'
        )
      );

      const allowedCorsLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          Origin: 'https://studio-web.example',
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          Cookie: csrfCookie,
        },
        body: JSON.stringify({
          email: prodEmail,
          password: 'ProdStrongPassword!2026',
        }),
      });
      assert.equal(allowedCorsLoginRes.status, 200);
      assert.equal(
        allowedCorsLoginRes.headers.get('access-control-allow-origin'),
        'https://studio-web.example'
      );

      const unlistedOriginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          Origin: 'https://unlisted-frontend.example',
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          Cookie: csrfCookie,
        },
        body: JSON.stringify({
          email: prodEmail,
          password: 'ProdStrongPassword!2026',
        }),
      });
      assert.equal(unlistedOriginRes.status, 403);
    } finally {
      if (prevAllowedOrigins === undefined) {
        delete process.env.ALLOWED_ORIGINS;
      } else {
        process.env.ALLOWED_ORIGINS = prevAllowedOrigins;
      }
    }

    // 13.5 Meta OAuth Initiation behind HTTP-hop nginx proxy (X-Forwarded-Proto: http)
    const nginxOrigin =
      'https://ais-pre-t2774mr7i365r3lf6mi6r4-290048331180.asia-east1.run.app';
    const nginxProxyHeaders = {
      'X-Forwarded-Host':
        'ais-pre-t2774mr7i365r3lf6mi6r4-290048331180.asia-east1.run.app',
      'X-Forwarded-Proto': 'http',
      Origin: nginxOrigin,
    };

    const nginxCsrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      headers: nginxProxyHeaders,
    });
    assert.equal(nginxCsrfRes.status, 200);
    const nginxCsrfJson = (await nginxCsrfRes.json()) as { csrfToken: string };
    const nginxCsrfSetCookie = extractSetCookieLines(nginxCsrfRes).join('; ');
    assert.ok(
      nginxCsrfSetCookie.includes('Secure') &&
        nginxCsrfSetCookie.includes('SameSite=None') &&
        nginxCsrfSetCookie.includes('Partitioned'),
      'CSRF cookie behind nginx X-Forwarded-Proto: http must use Secure, SameSite=None, and Partitioned when APP_URL is https'
    );
    const nginxCsrfCookie = extractCookiePair(nginxCsrfRes, 'cm_studio_csrf');

    const nginxLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        ...nginxProxyHeaders,
        'Content-Type': 'application/json',
        'X-CSRF-Token': nginxCsrfJson.csrfToken,
        Cookie: nginxCsrfCookie,
      },
      body: JSON.stringify({
        email: prodEmail,
        password: 'ProdStrongPassword!2026',
      }),
    });
    assert.equal(nginxLoginRes.status, 200);
    const nginxSessionSetCookie = extractSetCookieLines(nginxLoginRes).join('; ');
    assert.ok(
      nginxSessionSetCookie.includes('HttpOnly') &&
        nginxSessionSetCookie.includes('Secure') &&
        nginxSessionSetCookie.includes('SameSite=None') &&
        nginxSessionSetCookie.includes('Partitioned'),
      'Session cookie behind nginx X-Forwarded-Proto: http must use HttpOnly, Secure, SameSite=None, and Partitioned'
    );
    const nginxSessionCookie = extractCookiePair(
      nginxLoginRes,
      'cm_studio_session'
    );

    const prevOAuthTestAppId = process.env.META_APP_ID;
    const prevOAuthTestAppSecret = process.env.META_APP_SECRET;
    try {
      process.env.META_APP_ID = 'test_fb_oauth_app_id';
      process.env.META_APP_SECRET = 'test_fb_oauth_app_secret';

      // Valid session + valid CSRF + matching Origin succeeds (200) & generates Facebook OAuth URL
      const fbOAuthInitRes = await fetch(`${baseUrl}/api/oauth/meta/init`, {
        method: 'POST',
        headers: {
          ...nginxProxyHeaders,
          'Content-Type': 'application/json',
          'X-CSRF-Token': nginxCsrfJson.csrfToken,
          Cookie: mergeCookies(nginxCsrfCookie, nginxSessionCookie),
        },
        body: JSON.stringify({ platform: 'facebook' }),
      });
      assert.equal(
        fbOAuthInitRes.status,
        200,
        'POST /api/oauth/meta/init must succeed with valid session, CSRF token, and same-origin nginx proxy headers'
      );
      const fbOAuthInitJson = (await fbOAuthInitRes.json()) as {
        success: boolean;
        configured: boolean;
        authorizationUrl?: string;
      };
      assert.equal(fbOAuthInitJson.success, true);
      assert.equal(fbOAuthInitJson.configured, true);
      assert.ok(
        fbOAuthInitJson.authorizationUrl?.startsWith(
          'https://www.facebook.com/'
        ),
        'Facebook OAuth authorizationUrl must be generated'
      );

      // Missing CSRF token on /api/oauth/meta/init -> 403 CSRF_TOKEN_MISSING
      const missingCsrfOAuthRes = await fetch(
        `${baseUrl}/api/oauth/meta/init`,
        {
          method: 'POST',
          headers: {
            ...nginxProxyHeaders,
            'Content-Type': 'application/json',
            Cookie: nginxSessionCookie,
          },
          body: JSON.stringify({ platform: 'facebook' }),
        }
      );
      assert.equal(missingCsrfOAuthRes.status, 403);
      assert.equal(
        ((await missingCsrfOAuthRes.json()) as { errorCode: string }).errorCode,
        'CSRF_TOKEN_MISSING'
      );

      // Forged CSRF token on /api/oauth/meta/init -> 403 CSRF_TOKEN_INVALID
      const badCsrfOAuthRes = await fetch(`${baseUrl}/api/oauth/meta/init`, {
        method: 'POST',
        headers: {
          ...nginxProxyHeaders,
          'Content-Type': 'application/json',
          'X-CSRF-Token': 'forged.csrf.token',
          Cookie: mergeCookies(nginxCsrfCookie, nginxSessionCookie),
        },
        body: JSON.stringify({ platform: 'facebook' }),
      });
      assert.equal(badCsrfOAuthRes.status, 403);
      assert.equal(
        ((await badCsrfOAuthRes.json()) as { errorCode: string }).errorCode,
        'CSRF_TOKEN_INVALID'
      );

      // Untrusted Origin on /api/oauth/meta/init -> 403 CSRF_ORIGIN_MISMATCH
      const untrustedOriginOAuthRes = await fetch(
        `${baseUrl}/api/oauth/meta/init`,
        {
          method: 'POST',
          headers: {
            ...nginxProxyHeaders,
            Origin: 'https://evil-tenant.asia-east1.run.app',
            'Content-Type': 'application/json',
            'X-CSRF-Token': nginxCsrfJson.csrfToken,
            Cookie: mergeCookies(nginxCsrfCookie, nginxSessionCookie),
          },
          body: JSON.stringify({ platform: 'facebook' }),
        }
      );
      assert.equal(untrustedOriginOAuthRes.status, 403);
      assert.equal(
        ((await untrustedOriginOAuthRes.json()) as { errorCode: string })
          .errorCode,
        'CSRF_ORIGIN_MISMATCH'
      );
    } finally {
      if (prevOAuthTestAppId === undefined) delete process.env.META_APP_ID;
      else process.env.META_APP_ID = prevOAuthTestAppId;
      if (prevOAuthTestAppSecret === undefined)
        delete process.env.META_APP_SECRET;
      else process.env.META_APP_SECRET = prevOAuthTestAppSecret;
    }

    console.log(
      '   ✓ Production CSRF enforcement, exact Origin matching, HTTPS proxy cookies, ALLOWED_ORIGINS & Meta OAuth init verified.\n'
    );

    console.log(
      'All 13 Phase 4, Phase 5, Phase 6 & Production-Readiness Audit tests passed successfully!'
    );
  } finally {
    // Restore transport & clean workspace state so studio starts with zero fabricated records
    setPublishingTransportForTesting(null, null);
    await dbRepository.disconnectSocialAccount(
      defaultBundle.workspace.id,
      'facebook'
    );
    await dbRepository.disconnectSocialAccount(
      defaultBundle.workspace.id,
      'instagram'
    );
    await dbRepository.resetWorkspaceData(defaultBundle.workspace.id);
    server.close();
  }
}

runTests().catch((err) => {
  console.error('Test suite failed:', err);
  process.exit(1);
});
