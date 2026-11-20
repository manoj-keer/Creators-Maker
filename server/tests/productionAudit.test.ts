import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  validateProductionConfig,
  redactSensitiveText,
} from '../config/env.ts';
import { dbRepository } from '../db/repository.ts';
import { runDatabaseMigrations } from '../db/migrate.ts';
import { apiRouter } from '../routes/apiRouter.ts';
import { metaOAuthService } from '../services/metaOAuthService.ts';
import {
  publishingService,
  setPublishingTransportForTesting,
  type MetaGraphPublishingTransport,
} from '../services/publishingService.ts';
import { encryptTokenAtRest } from '../services/cryptoService.ts';

function extractCookieValue(
  setCookieHeaders: string[],
  cookieName: string
): string | null {
  for (const header of setCookieHeaders) {
    const firstPart = header.split(';')[0];
    const eq = firstPart.indexOf('=');
    if (eq > 0 && firstPart.slice(0, eq).trim() === cookieName) {
      return decodeURIComponent(firstPart.slice(eq + 1).trim());
    }
  }
  return null;
}

async function createTestServer(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const app = express();
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    const incoming = req.headers['x-request-id'];
    const reqId =
      typeof incoming === 'string' && /^[a-zA-Z0-9._-]{8,64}$/.test(incoming)
        ? incoming
        : crypto.randomUUID();
    res.setHeader('X-Request-Id', reqId);
    const isHttps =
      req.secure ||
      String(req.headers['x-forwarded-proto'] || '')
        .split(',')[0]
        .trim()
        .toLowerCase() === 'https';
    if (isHttps) {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains'
      );
    }
    next();
  });
  app.use(express.json({ limit: '15mb' }));
  app.use('/api', apiRouter);
  app.use('/api', (_req, res) => {
    res.status(404).json({
      success: false,
      errorCode: 'API_ROUTE_NOT_FOUND',
      error: 'API endpoint not found.',
    });
  });
  app.use(
    (
      err: { status?: number; type?: string },
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (req.path.startsWith('/api')) {
        if (err?.type === 'entity.parse.failed') {
          return res.status(400).json({
            success: false,
            errorCode: 'INVALID_JSON',
            error: 'Malformed JSON request body.',
          });
        }
      }
      next(err);
    }
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      ),
  };
}

async function registerAuthenticatedTestUser(
  baseUrl: string,
  email: string,
  password: string
): Promise<{ cookieHeader: string; csrfToken: string }> {
  const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`);
  assert.equal(csrfRes.status, 200);
  const csrfBody = (await csrfRes.json()) as { csrfToken: string };
  const csrfCookie = extractCookieValue(
    csrfRes.headers.getSetCookie(),
    'cm_studio_csrf'
  );
  assert.ok(csrfCookie && csrfBody.csrfToken);

  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: `cm_studio_csrf=${encodeURIComponent(csrfCookie)}`,
      'X-CSRF-Token': csrfBody.csrfToken,
    },
    body: JSON.stringify({
      email,
      password,
      displayName: 'Audit User',
      workspaceName: 'Audit Workspace',
    }),
  });
  assert.equal(regRes.status, 201);
  const sessionCookie = extractCookieValue(
    regRes.headers.getSetCookie(),
    'cm_studio_session'
  );
  assert.ok(sessionCookie);

  return {
    cookieHeader: `cm_studio_session=${encodeURIComponent(
      sessionCookie
    )}; cm_studio_csrf=${encodeURIComponent(csrfCookie)}`,
    csrfToken: csrfBody.csrfToken,
  };
}

async function runProductionAuditTests() {
  console.log('\n=== Running Creator\'s Maker Production Audit Regression Suite ===\n');

  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  try {
    // -------------------------------------------------------------------------
    // TEST 1: Fail-fast production configuration validation & secret redaction
    // -------------------------------------------------------------------------
    {
      process.env.NODE_ENV = 'production';
      delete process.env.DATABASE_URL;
      delete process.env.SESSION_SECRET;
      delete process.env.TOKEN_ENCRYPTION_KEY;
      delete process.env.APP_URL;

      const prodCheck = validateProductionConfig();
      assert.equal(prodCheck.valid, false);
      assert.ok(prodCheck.errors.some((e) => e.includes('DATABASE_URL')));
      assert.ok(prodCheck.errors.some((e) => e.includes('SESSION_SECRET')));
      assert.ok(
        prodCheck.errors.some((e) => e.includes('TOKEN_ENCRYPTION_KEY'))
      );

      // Valid production env passes
      process.env.DATABASE_URL = 'postgresql://user:pass@ep-demo.neon.tech/neondb?sslmode=require';
      process.env.SESSION_SECRET = 'a'.repeat(48);
      process.env.TOKEN_ENCRYPTION_KEY = 'b'.repeat(48);
      process.env.APP_URL = 'https://api.creatorsmaker.app';
      const validCheck = validateProductionConfig();
      assert.equal(validCheck.valid, true);
      assert.equal(validCheck.errors.length, 0);

      // Secret redaction covers tokens & session cookies
      const redacted = redactSensitiveText(
        'access_token=EAAG12345&session_token=secret_sess_999&client_secret=topsecret'
      );
      assert.ok(!redacted.includes('EAAG12345'));
      assert.ok(!redacted.includes('secret_sess_999'));
      assert.ok(!redacted.includes('topsecret'));

      // Restore test env
      Object.assign(process.env, originalEnv);
      delete process.env.DATABASE_URL;
      process.env.NODE_ENV = 'test';
      console.log('✓ Test 1 passed: Production config fail-fast validation & secret redaction');
    }

    // -------------------------------------------------------------------------
    // TEST 2: Safe migration dry-run check
    // -------------------------------------------------------------------------
    {
      const dryRunResult = await runDatabaseMigrations({ dryRun: true });
      assert.equal(dryRunResult.mode, 'dry_run');
      assert.equal(dryRunResult.applied, false);
      assert.equal(dryRunResult.version, '2026_01_initial_production_schema');
      console.log(
        `✓ Test 2 passed: Migration dry-run validated (${dryRunResult.version})`
      );
    }

    // -------------------------------------------------------------------------
    // TEST 3: Missing user bundle isolation (never falls back to default account)
    // -------------------------------------------------------------------------
    {
      const missingBundle = await dbRepository.getWorkspaceBundleForUser(
        'usr_nonexistent_isolation_check'
      );
      assert.equal(missingBundle, null);
      console.log('✓ Test 3 passed: Missing user ID returns null instead of default workspace');
    }

    // -------------------------------------------------------------------------
    // TEST 4: HTTP API hardening (/api/ready, X-Request-Id, HSTS, JSON 404/400)
    // -------------------------------------------------------------------------
    const srv = await createTestServer();
    try {
      const readyRes = await fetch(`${srv.baseUrl}/api/ready`, {
        headers: { 'X-Forwarded-Proto': 'https' },
      });
      assert.equal(readyRes.status, 200);
      assert.ok(readyRes.headers.get('x-request-id'));
      assert.ok(
        readyRes.headers
          .get('strict-transport-security')
          ?.includes('max-age=31536000')
      );
      const readyJson = (await readyRes.json()) as { ready: boolean };
      assert.equal(readyJson.ready, true);

      // Unknown API route returns clean JSON 404
      const notFoundRes = await fetch(`${srv.baseUrl}/api/does-not-exist`);
      assert.equal(notFoundRes.status, 404);
      const notFoundJson = (await notFoundRes.json()) as { errorCode: string };
      assert.equal(notFoundJson.errorCode, 'API_ROUTE_NOT_FOUND');

      // Malformed JSON returns 400 INVALID_JSON
      const csrfRes = await fetch(`${srv.baseUrl}/api/auth/csrf`);
      const csrfJson = (await csrfRes.json()) as { csrfToken: string };
      const csrfCookie = extractCookieValue(
        csrfRes.headers.getSetCookie(),
        'cm_studio_csrf'
      )!;
      const badJsonRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: srv.baseUrl,
          Cookie: `cm_studio_csrf=${encodeURIComponent(csrfCookie)}`,
          'X-CSRF-Token': csrfJson.csrfToken,
        },
        body: '{"broken_json": ',
      });
      assert.equal(badJsonRes.status, 400);
      const badJsonBody = (await badJsonRes.json()) as { errorCode: string };
      assert.equal(badJsonBody.errorCode, 'INVALID_JSON');

      console.log('✓ Test 4 passed: /api/ready, X-Request-Id, HSTS, JSON 404 & malformed JSON 400');

      // -----------------------------------------------------------------------
      // TEST 5: CRITICAL IDOR Fix on GET /api/media/raw/:filename
      // -----------------------------------------------------------------------
      const suffix = Date.now();
      const userA = await registerAuthenticatedTestUser(
        srv.baseUrl,
        `audit_a_${suffix}@example.com`,
        'StrongPass123!'
      );
      const userB = await registerAuthenticatedTestUser(
        srv.baseUrl,
        `audit_b_${suffix}@example.com`,
        'StrongPass123!'
      );

      // User A uploads a local media file
      const tinyPngBase64 =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      const uploadRes = await fetch(`${srv.baseUrl}/api/media/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: srv.baseUrl,
          Cookie: userA.cookieHeader,
          'X-CSRF-Token': userA.csrfToken,
        },
        body: JSON.stringify({
          originalFilename: 'private_asset.png',
          mimeType: 'image/png',
          fileSizeBytes: 128,
          base64Data: tinyPngBase64,
        }),
      });
      assert.equal(uploadRes.status, 201);
      const uploadJson = (await uploadRes.json()) as {
        media: { id: string; publicId: string; storageUrl: string };
      };
      const rawUrl = `${srv.baseUrl}${uploadJson.media.storageUrl}`;

      // 5a: Unauthenticated request MUST be rejected with 401
      const unauthRaw = await fetch(rawUrl);
      assert.equal(unauthRaw.status, 401);

      // 5b: User B (different workspace) MUST receive 404
      const crossWorkspaceRaw = await fetch(rawUrl, {
        headers: { Cookie: userB.cookieHeader },
      });
      assert.equal(crossWorkspaceRaw.status, 404);

      // 5c: User A (owner) receives 200 with nosniff header
      const ownerRaw = await fetch(rawUrl, {
        headers: { Cookie: userA.cookieHeader },
      });
      assert.equal(ownerRaw.status, 200);
      assert.equal(
        ownerRaw.headers.get('x-content-type-options'),
        'nosniff'
      );

      // Cleanup uploaded file
      const localPath = path.resolve(
        process.cwd(),
        'uploads_dev',
        uploadJson.media.publicId
      );
      if (fs.existsSync(localPath)) {
        fs.unlinkSync(localPath);
      }

      console.log('✓ Test 5 passed: /api/media/raw/:filename blocks unauthenticated (401) & cross-workspace IDOR (404), allows owner (200)');

      // -----------------------------------------------------------------------
      // TEST 6: Signed Cloudinary Direct Upload & Workspace Folder Ownership
      // -----------------------------------------------------------------------
      {
        process.env.CLOUDINARY_CLOUD_NAME = 'demo_studio_cloud';
        process.env.CLOUDINARY_API_KEY = '1234567890';
        process.env.CLOUDINARY_API_SECRET = 'super_secret_cloudinary_key_999';

        // 6a: Signature endpoint returns valid workspace-scoped signature and NEVER leaks apiSecret
        const sigRes = await fetch(
          `${srv.baseUrl}/api/media/cloudinary-signature`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: srv.baseUrl,
              Cookie: userA.cookieHeader,
              'X-CSRF-Token': userA.csrfToken,
            },
            body: JSON.stringify({
              originalFilename: 'reel_large_4k.mp4',
              mimeType: 'video/mp4',
              fileSizeBytes: 50 * 1024 * 1024,
            }),
          }
        );
        assert.equal(sigRes.status, 200);
        const sigText = await sigRes.text();
        assert.ok(!sigText.includes('super_secret_cloudinary_key_999'));
        const sigData = JSON.parse(sigText) as {
          folder: string;
          publicId: string;
          signature: string;
          uploadUrl: string;
          resourceType: string;
        };
        assert.ok(sigData.folder.startsWith('cm_studio_media/'));
        assert.equal(sigData.resourceType, 'video');
        assert.ok(sigData.uploadUrl.includes('/demo_studio_cloud/video/upload'));

        // 6b: Registering a foreign URL or wrong workspace folder MUST fail with 400
        const badUrlReg = await fetch(`${srv.baseUrl}/api/media/register`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: srv.baseUrl,
            Cookie: userA.cookieHeader,
            'X-CSRF-Token': userA.csrfToken,
          },
          body: JSON.stringify({
            originalFilename: 'reel_large_4k.mp4',
            mimeType: 'video/mp4',
            fileSizeBytes: 50 * 1024 * 1024,
            publicId: `${sigData.folder}/${sigData.publicId}`,
            storageUrl: 'https://evil.example.com/spoof.mp4',
          }),
        });
        assert.equal(badUrlReg.status, 400);

        const wrongFolderReg = await fetch(`${srv.baseUrl}/api/media/register`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: srv.baseUrl,
            Cookie: userA.cookieHeader,
            'X-CSRF-Token': userA.csrfToken,
          },
          body: JSON.stringify({
            originalFilename: 'reel_large_4k.mp4',
            mimeType: 'video/mp4',
            fileSizeBytes: 50 * 1024 * 1024,
            publicId: 'cm_studio_media/other_workspace/stolen_asset',
            storageUrl:
              'https://res.cloudinary.com/demo_studio_cloud/video/upload/v1/cm_studio_media/other_workspace/stolen_asset.mp4',
          }),
        });
        assert.equal(wrongFolderReg.status, 400);

        // 6c: Valid registration succeeds (201)
        const goodReg = await fetch(`${srv.baseUrl}/api/media/register`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: srv.baseUrl,
            Cookie: userA.cookieHeader,
            'X-CSRF-Token': userA.csrfToken,
          },
          body: JSON.stringify({
            originalFilename: 'reel_large_4k.mp4',
            mimeType: 'video/mp4',
            fileSizeBytes: 50 * 1024 * 1024,
            publicId: `${sigData.folder}/${sigData.publicId}`,
            storageUrl: `https://res.cloudinary.com/demo_studio_cloud/video/upload/v1/${sigData.folder}/${sigData.publicId}.mp4`,
            durationSeconds: 32,
            width: 1080,
            height: 1920,
          }),
        });
        assert.equal(goodReg.status, 201);

        // 6d: Legacy /api/media/upload rejects missing base64Data when Cloudinary is active (no fake header buffer!)
        const fakeHeaderUpload = await fetch(`${srv.baseUrl}/api/media/upload`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: srv.baseUrl,
            Cookie: userA.cookieHeader,
            'X-CSRF-Token': userA.csrfToken,
          },
          body: JSON.stringify({
            originalFilename: 'large_no_binary.mp4',
            mimeType: 'video/mp4',
            fileSizeBytes: 25 * 1024 * 1024,
          }),
        });
        assert.equal(fakeHeaderUpload.status, 400);

        delete process.env.CLOUDINARY_CLOUD_NAME;
        delete process.env.CLOUDINARY_API_KEY;
        delete process.env.CLOUDINARY_API_SECRET;
        console.log('✓ Test 6 passed: Signed Cloudinary upload workflow, secret isolation, URL/folder ownership & fake-buffer rejection');
      }

      // -----------------------------------------------------------------------
      // TEST 7: Preferences & Template Validation
      // -----------------------------------------------------------------------
      {
        const badTheme = await fetch(`${srv.baseUrl}/api/workspace/preferences`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Origin: srv.baseUrl,
            Cookie: userA.cookieHeader,
            'X-CSRF-Token': userA.csrfToken,
          },
          body: JSON.stringify({ theme: 'neon-rainbow' }),
        });
        assert.equal(badTheme.status, 400);

        const badTz = await fetch(`${srv.baseUrl}/api/workspace/preferences`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Origin: srv.baseUrl,
            Cookie: userA.cookieHeader,
            'X-CSRF-Token': userA.csrfToken,
          },
          body: JSON.stringify({ timezone: 'Mars/Olympus_Mons' }),
        });
        assert.equal(badTz.status, 400);

        console.log('✓ Test 7 passed: Workspace preferences reject invalid theme and invalid IANA timezone');
      }

      // -----------------------------------------------------------------------
      // TEST 8: Meta OAuth Callback Hardening (Exact postMessage Origin,
      //         Missing Required Scopes, Missing Page Access Token)
      // -----------------------------------------------------------------------
      {
        process.env.META_APP_ID = '123456789012345';
        process.env.META_APP_SECRET = 'meta_secret_for_audit_test';
        process.env.FRONTEND_URL = 'https://creators-maker.vercel.app';

        // 8a: Verify callback HTML uses exact targetOrigin (NOT '*') and frontend fallback URL
        const initRes = await fetch(`${srv.baseUrl}/api/oauth/meta/init`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: srv.baseUrl,
            Cookie: userA.cookieHeader,
            'X-CSRF-Token': userA.csrfToken,
          },
          body: JSON.stringify({ platform: 'facebook' }),
        });
        assert.equal(initRes.status, 200);
        const initData = (await initRes.json()) as { state: string };

        const htmlCallbackRes = await fetch(
          `${srv.baseUrl}/api/oauth/meta/callback?state=${encodeURIComponent(
            initData.state
          )}&error=access_denied&error_reason=user_denied`
        );
        assert.equal(htmlCallbackRes.status, 400);
        const htmlText = await htmlCallbackRes.text();
        assert.ok(
          htmlText.includes('https://creators-maker.vercel.app'),
          'Callback HTML must target configured FRONTEND_URL origin'
        );
        assert.ok(
          !htmlText.includes("postMessage(payload, '*')"),
          'Callback HTML must NEVER use wildcard postMessage targetOrigin'
        );

        // 8b: Missing required publishing scopes rejected cleanly
        const userARec = await dbRepository.findUserByEmail(
          `audit_a_${suffix}@example.com`
        );
        assert.ok(userARec);
        const bundleA = await dbRepository.getWorkspaceBundleForUser(userARec.id);
        assert.ok(bundleA);

        const initMissingScopes = await metaOAuthService.initiateOAuth({
          workspaceId: bundleA.workspace.id,
          userId: userARec.id,
          platform: 'facebook',
        });

        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const urlStr = String(input);
          if (urlStr.includes('/oauth/access_token')) {
            return new Response(
              JSON.stringify({ access_token: 'mock_user_tok', expires_in: 3600 }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (urlStr.includes('/me/permissions')) {
            return new Response(
              JSON.stringify({
                data: [{ permission: 'public_profile', status: 'granted' }],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }) as typeof fetch;

        const missingScopeOutcome = await metaOAuthService.handleCallback({
          code: 'mock_code_1',
          state: initMissingScopes.state,
        });
        assert.equal(missingScopeOutcome.success, false);
        assert.equal(missingScopeOutcome.errorCode, 'MISSING_REQUIRED_SCOPES');

        // 8c: Missing Page access_token is NOT silently replaced with User access token
        const initMissingPageTok = await metaOAuthService.initiateOAuth({
          workspaceId: bundleA.workspace.id,
          userId: userARec.id,
          platform: 'facebook',
        });

        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const urlStr = String(input);
          if (urlStr.includes('/oauth/access_token')) {
            return new Response(
              JSON.stringify({ access_token: 'mock_user_tok', expires_in: 3600 }),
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
                data: [{ id: 'page_no_token_1', name: 'ReadOnly Page' }],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response('{}', { status: 200 });
        }) as typeof fetch;

        const missingPageTokOutcome = await metaOAuthService.handleCallback({
          code: 'mock_code_2',
          state: initMissingPageTok.state,
        });
        assert.equal(missingPageTokOutcome.success, false);
        assert.equal(
          missingPageTokOutcome.errorCode,
          'MISSING_PAGE_ACCESS_TOKEN'
        );

        globalThis.fetch = originalFetch;
        delete process.env.META_APP_ID;
        delete process.env.META_APP_SECRET;
        delete process.env.FRONTEND_URL;
        console.log('✓ Test 8 passed: Meta OAuth callback exact postMessage origin, required scopes enforcement & missing Page token rejection');

        // ---------------------------------------------------------------------
        // TEST 9: Publishing Engine Atomic Claim & Already-PUBLISHED IG Guard
        // ---------------------------------------------------------------------
        await dbRepository.upsertSocialAccount(bundleA.workspace.id, 'instagram', {
          status: 'connected',
          platformAccountId: 'ig_audit_999',
          accountName: 'Audit Creator',
          accountHandle: '@auditcreator',
          encryptedPageAccessToken: encryptTokenAtRest('tok_ig_audit_valid'),
          tokenExpiresAt: new Date(Date.now() + 86400_000).toISOString(),
        });

        let publishCallCount = 0;
        const mockTransport: MetaGraphPublishingTransport = {
          async createInstagramContainer() {
            return { containerId: 'cont_already_pub_1', rawResponse: { id: 'cont_already_pub_1' } };
          },
          async getInstagramContainerStatus() {
            // Simulate Meta reporting container already PUBLISHED
            return {
              statusCode: 'PUBLISHED',
              rawResponse: { id: 'cont_already_pub_1', status_code: 'PUBLISHED' },
            };
          },
          async publishInstagramContainer() {
            publishCallCount += 1;
            return {
              externalPostId: 'ig_dup_should_not_happen',
              publishedUrl: 'https://instagram.com/p/dup',
              rawResponse: {},
            };
          },
          async publishToFacebookPage() {
            publishCallCount += 1;
            await new Promise((r) => setTimeout(r, 40));
            return {
              externalPostId: 'fb_post_atomic_1',
              publishedUrl: 'https://facebook.com/fb_post_atomic_1',
              rawResponse: { id: 'fb_post_atomic_1' },
            };
          },
        };
        setPublishingTransportForTesting(mockTransport, true);

        const igJob = await dbRepository.createPublishingJob({
          id: `job_ig_pub_guard_${suffix}`,
          workspaceId: bundleA.workspace.id,
          draftId: null,
          platform: 'instagram',
          status: 'pending',
          publishMode: 'immediate',
          scheduledFor: null,
          timezone: 'UTC',
          title: 'IG Guard Test',
          caption: 'Caption',
          firstComment: '',
          mediaKind: 'image',
          mediaName: 'pic.jpg',
          mediaMimeType: 'image/jpeg',
          mediaSizeBytes: 1024,
          mediaStorageUrl: 'https://res.cloudinary.com/demo/image/upload/pic.jpg',
          mediaProvider: 'cloudinary',
          isPermanentCloud: true,
          idempotencyKey: `idem_ig_${suffix}`,
          attemptCount: 0,
          maxAttempts: 3,
          nextRetryAt: null,
          externalContainerId: 'cont_already_pub_1',
          containerStatusCode: 'IN_PROGRESS',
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

        const igResult = await publishingService.processPublishingJob(
          igJob.id,
          bundleA.workspace.id
        );
        assert.equal(igResult?.status, 'published');
        assert.equal(
          publishCallCount,
          0,
          'publishInstagramContainer MUST NOT be called when container status is already PUBLISHED'
        );

        // Concurrent atomic claim test for Facebook job
        await dbRepository.upsertSocialAccount(bundleA.workspace.id, 'facebook', {
          status: 'connected',
          platformAccountId: 'fb_page_audit_999',
          selectedFacebookPageId: 'fb_page_audit_999',
          selectedFacebookPageName: 'Audit Page',
          encryptedPageAccessToken: encryptTokenAtRest('tok_fb_audit_valid'),
          tokenExpiresAt: new Date(Date.now() + 86400_000).toISOString(),
        });

        const fbJob = await dbRepository.createPublishingJob({
          id: `job_fb_atomic_${suffix}`,
          workspaceId: bundleA.workspace.id,
          draftId: null,
          platform: 'facebook',
          status: 'pending',
          publishMode: 'immediate',
          scheduledFor: null,
          timezone: 'UTC',
          title: 'FB Atomic Test',
          caption: 'Caption',
          firstComment: '',
          mediaKind: 'image',
          mediaName: 'pic.jpg',
          mediaMimeType: 'image/jpeg',
          mediaSizeBytes: 1024,
          mediaStorageUrl: 'https://res.cloudinary.com/demo/image/upload/pic.jpg',
          mediaProvider: 'cloudinary',
          isPermanentCloud: true,
          idempotencyKey: `idem_fb_${suffix}`,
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

        await Promise.all([
          publishingService.processPublishingJob(fbJob.id, bundleA.workspace.id),
          publishingService.processPublishingJob(fbJob.id, bundleA.workspace.id),
          publishingService.processPublishingJob(fbJob.id, bundleA.workspace.id),
        ]);

        assert.equal(
          publishCallCount,
          1,
          'Concurrent processPublishingJob invocations MUST publish exactly once'
        );

        setPublishingTransportForTesting(null, null);
        console.log('✓ Test 9 passed: Atomic publishing claim prevents duplicates & PUBLISHED IG container skips /media_publish');
      }
    } finally {
      await srv.close();
    }

    console.log('\n✅ ALL 9 PRODUCTION AUDIT REGRESSION TESTS PASSED!\n');
  } finally {
    globalThis.fetch = originalFetch;
    setPublishingTransportForTesting(null, null);
    for (const k of Object.keys(process.env)) {
      if (!(k in originalEnv)) {
        delete process.env[k];
      }
    }
    Object.assign(process.env, originalEnv);
  }
}

runProductionAuditTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Production audit regression test failed:', err);
    process.exit(1);
  });
