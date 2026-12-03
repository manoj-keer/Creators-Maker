/**
 * Isolated YouTube Shorts API router.
 *
 * Mounted ONLY via server/youtubeMount.ts (standalone youtubeApp for
 * dev/test, or the documented one-line production mount). Never imported
 * by server.ts or apiRouter.ts — both are freeze-protected.
 *
 * Conventions mirrored read-only from the existing API:
 * - requireAuth on every endpoint except the OAuth callback (workspace comes
 *   from the encrypted state there, same as the Meta callback pattern).
 * - requireCsrfProtection on all mutating routes.
 * - createRateLimiter per route family.
 * - Popup postMessage callback page (YOUTUBE_OAUTH_RESULT) with a
 *   hash-route fallback redirect (/#/youtube-shorts?youtube=...).
 * - Never logs or returns tokens, secrets, or session URIs.
 */
import express, { type Router } from 'express';
import {
  requireAuth,
  requireCsrfProtection,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { getConfig, parseExactOrigin } from '../config/env.ts';
import {
  decryptTokenAtRest,
  encryptTokenAtRest,
} from '../services/cryptoService.ts';
import {
  buildYoutubeAuthorizationUrl,
  decryptYoutubeCredentials,
  exchangeYoutubeCode,
  fetchOwnYoutubeChannel,
  parseYoutubeOAuthState,
  revokeYoutubeToken,
  YoutubeError,
  youtubeNotConfiguredError,
  type YoutubeFetchImpl,
} from '../services/youtubeOAuthService.ts';
import {
  computeBackoffDelayMs,
  fetchVideoLiveStatus,
  initResumableSession,
  isRetriableYoutubeError,
  setVideoThumbnail,
  sleep,
  toPublicYoutubeError,
  uploadChunk,
  updateVideoMetadata,
  YOUTUBE_CHUNK_SIZE_BYTES,
  type YoutubeVideoMetadata,
} from '../services/youtubeUploadService.ts';
import { resolveYoutubeAccountAccess } from '../services/youtubeAccountAccess.ts';
import {
  getChannelOverviewReport,
  getVideoReport,
} from '../services/youtubeAnalyticsService.ts';
import {
  createYoutubeUpload,
  deleteYoutubeAccount,
  getYoutubeAccountById,
  getYoutubeUploadById,
  listYoutubeAccounts,
  listYoutubeUploads,
  updateYoutubeUpload,
  upsertYoutubeAccount,
  type YoutubeDbClient,
} from '../db/youtubeRepository.ts';
import type { YoutubeUploadRecord } from '../db/youtubeSchema.ts';
import {
  SHORTS_CHUNK_SIZE_BYTES,
  validateShortsFile,
  validateShortsMetadata,
  YOUTUBE_CATEGORIES,
} from '../../shared/youtubeShorts.ts';
import type { Request, Response } from 'express';

export interface YoutubeRouterDeps {
  fetchImpl?: YoutubeFetchImpl;
  db?: YoutubeDbClient;
}

const defaultFetch: YoutubeFetchImpl = (input, init) => fetch(input, init);

/** Max YouTube custom thumbnail size (documented 2 MB). */
const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;
/** Bounded in-request retries for transient chunk failures. */
const CHUNK_REQUEST_MAX_ATTEMPTS = 3;

function escapeHtmlEntities(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isDbUnavailableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (/DATABASE_URL is not configured|requires PostgreSQL/i.test(msg)) return true;
  const code = (err as { code?: string })?.code;
  return (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN'
  );
}

function sendYoutubeError(res: Response, err: unknown): Response {
  if (err instanceof YoutubeError) {
    const pub = toPublicYoutubeError(err);
    return res.status(pub.status).json({
      success: false,
      errorCode: pub.errorCode,
      error: pub.error,
      retriable: pub.retriable,
    });
  }
  if (isDbUnavailableError(err)) {
    return res.status(503).json({
      success: false,
      errorCode: 'YOUTUBE_DB_UNAVAILABLE',
      error: 'YouTube storage is unavailable. Please try again shortly.',
    });
  }
  console.error('YouTube request failed:', err);
  return res.status(500).json({
    success: false,
    errorCode: 'YOUTUBE_INTERNAL_ERROR',
    error: 'YouTube request failed. Please try again.',
  });
}

function parseTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 30);
}

function parseOptionalDate(raw: unknown): Date | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') return new Date(NaN);
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? new Date(NaN) : new Date(ms);
}

function toNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'string' ? Number(value) : value;
  return Number.isFinite(n) ? n : null;
}

/** Public upload DTO — never includes session URIs or tokens. */
function toPublicUpload(row: YoutubeUploadRecord): Record<string, unknown> {
  let tags: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.tags_json || '[]');
    if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string');
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    accountId: row.youtube_account_id,
    channelId: row.channel_id,
    channelTitle: row.channel_title,
    title: row.title,
    description: row.description,
    tags,
    categoryId: row.category_id,
    privacyStatus: row.privacy_status,
    publishAt: row.publish_at,
    fileName: row.file_name,
    mimeType: row.mime_type,
    fileSizeBytes: toNumber(row.file_size_bytes),
    durationSeconds: row.duration_seconds,
    width: row.width,
    height: row.height,
    bytesReceived: toNumber(row.bytes_received) || 0,
    youtubeVideoId: row.youtube_video_id,
    youtubeUrl: row.youtube_url,
    thumbnailUrl: row.thumbnail_url,
    status: row.upload_status,
    processingStatus: row.processing_status,
    attemptCount: row.attempt_count,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toPublicAccount(row: {
  id: string;
  channel_id: string;
  channel_title: string;
  channel_thumbnail: string;
  scopes: string;
  connection_status: string;
  last_error: string | null;
  connected_at: string;
  updated_at: string;
}): Record<string, unknown> {
  return {
    id: row.id,
    channelId: row.channel_id,
    channelTitle: row.channel_title,
    channelThumbnail: row.channel_thumbnail,
    scopes: row.scopes ? row.scopes.split(' ') : [],
    connectionStatus: row.connection_status,
    lastError: row.last_error,
    connectedAt: row.connected_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Shared YouTube OAuth callback handler factory.
 *
 * One implementation serves BOTH callback paths: the router-local
 * `/auth/callback` (effective `/api/youtube/auth/callback`) and the
 * Meta-style alias `/oauth/youtube/callback` registered by the production
 * preload (and the standalone dev server). Dependency-injectable so tests
 * keep using mocked fetch + fake DB.
 */
export function createYoutubeOAuthCallbackHandler(
  deps?: YoutubeRouterDeps
): (req: Request, res: Response) => Promise<Response> {
  const callbackFetch = deps?.fetchImpl || defaultFetch;
  const callbackDb = deps?.db;
  return async (req: Request, res: Response) => {

    const outcome: {
      success: boolean;
      channelId?: string;
      channelTitle?: string;
      errorCode?: string;
      errorMessage?: string;
    } = { success: false };

    try {
      const providerError = req.query.error as string | undefined;
      if (providerError) {
        outcome.errorCode = 'YOUTUBE_OAUTH_DENIED';
        outcome.errorMessage =
          (req.query.error_description as string) ||
          'YouTube authorization was denied or cancelled.';
      } else {
        const code = req.query.code as string | undefined;
        const state = req.query.state as string | undefined;
        if (!code) {
          throw new YoutubeError('YOUTUBE_OAUTH_NO_CODE', 'Missing authorization code.', {
            status: 400,
          });
        }
        const parsed = parseYoutubeOAuthState(state);
        const tokens = await exchangeYoutubeCode(code, callbackFetch);
        const channel = await fetchOwnYoutubeChannel(tokens.accessToken, callbackFetch);
        await upsertYoutubeAccount(
          {
            workspaceId: parsed.w,
            channelId: channel.channelId,
            channelTitle: channel.channelTitle,
            channelThumbnail: channel.channelThumbnail,
            encryptedAccessToken: encryptTokenAtRest(tokens.accessToken),
            encryptedRefreshToken: tokens.refreshToken
              ? encryptTokenAtRest(tokens.refreshToken)
              : '',
            tokenExpiresAt: tokens.expiresAt,
            scopes: tokens.scopes,
          },
          callbackDb
        );
        outcome.success = true;
        outcome.channelId = channel.channelId;
        outcome.channelTitle = channel.channelTitle;
      }
    } catch (err) {
      if (isDbUnavailableError(err)) {
        outcome.errorCode = 'YOUTUBE_DB_UNAVAILABLE';
        outcome.errorMessage = 'YouTube storage is unavailable. Please try again shortly.';
      } else {
        const pub = toPublicYoutubeError(err);
        outcome.errorCode = pub.errorCode;
        outcome.errorMessage = pub.error;
      }
      console.error('YouTube OAuth callback failed:', outcome.errorCode);
    }

    if (req.headers.accept?.includes('application/json')) {
      return res.status(outcome.success ? 200 : 400).json(outcome);
    }

    const safePayload = JSON.stringify({ type: 'YOUTUBE_OAUTH_RESULT', ...outcome })
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026');
    const safeMessage = escapeHtmlEntities(
      outcome.errorMessage || 'YouTube authorization could not be completed.'
    );
    const config = getConfig();
    const targetOrigin =
      parseExactOrigin(config.frontendUrl) ||
      parseExactOrigin(config.appUrl) ||
      `http://localhost:${config.port}`;
    const redirectBase = config.frontendUrl.replace(/\/$/, '') || targetOrigin;
    const fallbackRedirectUrl = `${redirectBase}/#/youtube-shorts?youtube=${
      outcome.success ? 'success' : 'error'
    }`;
    const safeTargetOriginJson = JSON.stringify(targetOrigin);
    const safeRedirectUrlJson = JSON.stringify(fallbackRedirectUrl);

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(outcome.success ? 200 : 400).send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Creator's Maker — YouTube OAuth</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #0B0C10; color: #F4F4F5; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
      .box { max-width: 420px; padding: 24px; border-radius: 12px; border: 1px solid #27272A; background: #11131A; text-align: center; }
      h1 { font-size: 16px; margin: 0 0 8px; }
      p { font-size: 13px; color: #A1A1AA; line-height: 1.5; margin: 0; }
    </style>
  </head>
  <body>
    <div class="box">
      <h1>${outcome.success ? 'Channel Connected' : 'Authorization Notice'}</h1>
      <p>${
        outcome.success
          ? 'Your YouTube channel has been connected. This window will close automatically.'
          : safeMessage
      }</p>
    </div>
    <script>
      (function() {
        var payload = ${safePayload};
        var targetOrigin = ${safeTargetOriginJson};
        var fallbackUrl = ${safeRedirectUrlJson};
        if (window.opener) {
          try {
            window.opener.postMessage(payload, targetOrigin);
          } catch (e) {}
          setTimeout(function() { window.close(); }, 600);
        } else {
          setTimeout(function() { window.location.href = fallbackUrl; }, 1500);
        }
      })();
    </script>
  </body>
</html>`);
  };
}

/**
 * Default live-fetch/live-pool callback instance for the preload +
 * standalone aliases. No DB/HTTP at import (pool + fetch resolve per call).
 */
export const youtubeOAuthCallbackHandler = createYoutubeOAuthCallbackHandler();

export function createYoutubeRouter(deps?: YoutubeRouterDeps): Router {
  const router = express.Router();
  const fetchImpl = deps?.fetchImpl || defaultFetch;
  const db = deps?.db;

  const youtubeOAuthLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 25,
    keyPrefix: 'youtube-oauth',
  });
  const youtubeApiLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 60,
    keyPrefix: 'youtube-api',
  });
  const youtubeChunkLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 120,
    keyPrefix: 'youtube-chunk',
  });

  // -------------------------------------------------------------------------
  // Status + OAuth
  // -------------------------------------------------------------------------

  router.get('/status', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { getYoutubeEnv } = await import('../config/youtubeEnv.ts');
      const env = getYoutubeEnv();
      let accountsConnected = 0;
      let dbOk = true;
      try {
        const accounts = await listYoutubeAccounts(req.workspace!.id, db);
        accountsConnected = accounts.length;
      } catch (err) {
        if (isDbUnavailableError(err)) {
          dbOk = false;
        } else {
          throw err;
        }
      }
      return res.json({
        success: true,
        configured: env.configured,
        missing: env.missing,
        dbOk,
        accountsConnected,
        chunkSizeBytes: SHORTS_CHUNK_SIZE_BYTES,
        categories: YOUTUBE_CATEGORIES,
      });
    } catch (err) {
      return sendYoutubeError(res, err);
    }
  });

  router.get(
    '/auth/url',
    requireAuth,
    youtubeOAuthLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const { url } = buildYoutubeAuthorizationUrl(req.workspace!.id);
        return res.json({ success: true, url });
      } catch (err) {
        return sendYoutubeError(res, err);
      }
    }
  );

  // OAuth callback: public (workspace comes from encrypted state). Mirrors
  // the Meta popup convention: JSON for API clients, postMessage HTML page
  // for browser popups, hash-route fallback redirect otherwise.
  router.get('/auth/callback', youtubeOAuthLimiter, createYoutubeOAuthCallbackHandler({ fetchImpl, db }));

  // -------------------------------------------------------------------------
  // Accounts
  // -------------------------------------------------------------------------

  router.get('/accounts', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const accounts = await listYoutubeAccounts(req.workspace!.id, db);
      return res.json({ success: true, accounts: accounts.map(toPublicAccount) });
    } catch (err) {
      return sendYoutubeError(res, err);
    }
  });

  router.delete(
    '/accounts/:id',
    requireAuth,
    requireCsrfProtection,
    youtubeApiLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const account = await getYoutubeAccountById(req.workspace!.id, req.params.id, db);
        if (!account) {
          return res.status(404).json({
            success: false,
            errorCode: 'YOUTUBE_ACCOUNT_NOT_FOUND',
            error: 'This YouTube channel is not connected to the workspace.',
          });
        }
        // Best-effort server-side revocation; never blocks disconnect.
        try {
          const creds = decryptYoutubeCredentials({
            encrypted_access_token: account.encrypted_access_token,
            encrypted_refresh_token: account.encrypted_refresh_token,
          });
          await revokeYoutubeToken(creds.refreshToken || creds.accessToken, fetchImpl);
        } catch {
          // Revocation is advisory only.
        }
        await deleteYoutubeAccount(req.workspace!.id, account.id, db);
        return res.json({ success: true });
      } catch (err) {
        return sendYoutubeError(res, err);
      }
    }
  );

  // -------------------------------------------------------------------------
  // Uploads
  // -------------------------------------------------------------------------

  router.get('/uploads', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
      const offset = req.query.offset !== undefined ? Number(req.query.offset) : undefined;
      const uploads = await listYoutubeUploads(
        req.workspace!.id,
        {
          status,
          limit: Number.isFinite(limit as number) ? (limit as number) : undefined,
          offset: Number.isFinite(offset as number) ? (offset as number) : undefined,
        },
        db
      );
      return res.json({ success: true, uploads: uploads.map(toPublicUpload) });
    } catch (err) {
      return sendYoutubeError(res, err);
    }
  });

  router.get('/uploads/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const row = await getYoutubeUploadById(req.workspace!.id, req.params.id, db);
      if (!row) {
        return res.status(404).json({
          success: false,
          errorCode: 'YOUTUBE_UPLOAD_NOT_FOUND',
          error: 'Upload not found.',
        });
      }
      return res.json({
        success: true,
        upload: toPublicUpload(row),
        chunkSizeBytes: SHORTS_CHUNK_SIZE_BYTES,
      });
    } catch (err) {
      return sendYoutubeError(res, err);
    }
  });

  router.post(
    '/uploads',
    requireAuth,
    requireCsrfProtection,
    youtubeApiLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const body = req.body || {};
        const accountId = typeof body.accountId === 'string' ? body.accountId : '';
        if (!accountId) {
          return res.status(400).json({
            success: false,
            errorCode: 'YOUTUBE_ACCOUNT_REQUIRED',
            error: 'A connected YouTube channel is required.',
          });
        }
        const access = await resolveYoutubeAccountAccess(req.workspace!.id, accountId, { db, fetchImpl });

        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const description = typeof body.description === 'string' ? body.description : '';
        const tags = parseTags(body.tags);
        const categoryId = typeof body.categoryId === 'string' ? body.categoryId : '22';
        const privacyStatus = typeof body.privacyStatus === 'string' ? body.privacyStatus : 'unlisted';
        const publishAtRaw = typeof body.publishAt === 'string' && body.publishAt ? body.publishAt : null;

        const metaCheck = validateShortsMetadata({
          title,
          description,
          tags,
          categoryId,
          privacyStatus,
          publishAt: publishAtRaw,
        });
        if (metaCheck.errors.length > 0) {
          return res.status(400).json({
            success: false,
            errorCode: 'YOUTUBE_METADATA_INVALID',
            error: metaCheck.errors[0],
            errors: metaCheck.errors,
          });
        }
        const fileCheck = validateShortsFile({
          fileName: typeof body.fileName === 'string' ? body.fileName : '',
          mimeType: typeof body.mimeType === 'string' ? body.mimeType : '',
          fileSizeBytes: typeof body.fileSizeBytes === 'number' ? body.fileSizeBytes : -1,
          durationSeconds:
            typeof body.durationSeconds === 'number' ? body.durationSeconds : null,
          width: typeof body.width === 'number' ? body.width : null,
          height: typeof body.height === 'number' ? body.height : null,
        });
        if (fileCheck.errors.length > 0) {
          return res.status(400).json({
            success: false,
            errorCode: 'YOUTUBE_FILE_INVALID',
            error: fileCheck.errors[0],
            errors: fileCheck.errors,
          });
        }

        const metadata: YoutubeVideoMetadata = {
          title,
          description,
          tags,
          categoryId,
          privacyStatus: privacyStatus as 'public' | 'unlisted' | 'private',
          publishAt: publishAtRaw,
        };
        const sessionUri = await initResumableSession(
          access.accessToken,
          metadata,
          typeof body.mimeType === 'string' ? body.mimeType : 'video/mp4',
          body.fileSizeBytes as number,
          fetchImpl
        );

        const created = await createYoutubeUpload(
          {
            workspaceId: req.workspace!.id,
            youtubeAccountId: access.accountId,
            channelId: access.channelId,
            channelTitle: access.channelTitle,
            title,
            description,
            tags,
            categoryId,
            privacyStatus,
            publishAt: parseOptionalDate(publishAtRaw),
            fileName: body.fileName as string,
            mimeType: body.mimeType as string,
            fileSizeBytes: body.fileSizeBytes as number,
            durationSeconds: typeof body.durationSeconds === 'number' ? body.durationSeconds : null,
            width: typeof body.width === 'number' ? body.width : null,
            height: typeof body.height === 'number' ? body.height : null,
          },
          db
        );
        const withSession = await updateYoutubeUpload(
          req.workspace!.id,
          created.id,
          { sessionUriEncrypted: encryptTokenAtRest(sessionUri), uploadStatus: 'uploading' },
          db
        );
        return res.status(201).json({
          success: true,
          upload: toPublicUpload(withSession || created),
          chunkSizeBytes: SHORTS_CHUNK_SIZE_BYTES,
          warnings: [...metaCheck.warnings, ...fileCheck.warnings],
        });
      } catch (err) {
        if (err instanceof YoutubeError && err.code === 'YOUTUBE_NOT_CONFIGURED') {
          return sendYoutubeError(res, err);
        }
        return sendYoutubeError(res, err);
      }
    }
  );

  const chunkBodyParser = express.raw({
    type: 'application/octet-stream',
    limit: '12mb',
  });

  router.post(
    '/uploads/:id/chunks',
    requireAuth,
    requireCsrfProtection,
    youtubeChunkLimiter,
    chunkBodyParser,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const row = await getYoutubeUploadById(req.workspace!.id, req.params.id, db);
        if (!row) {
          return res.status(404).json({
            success: false,
            errorCode: 'YOUTUBE_UPLOAD_NOT_FOUND',
            error: 'Upload not found.',
          });
        }
        if (!['queued', 'uploading'].includes(row.upload_status)) {
          return res.status(409).json({
            success: false,
            errorCode: 'YOUTUBE_UPLOAD_NOT_ACTIVE',
            error: `This upload is ${row.upload_status} and no longer accepts data.`,
            upload: toPublicUpload(row),
          });
        }
        if (!row.youtube_account_id) {
          return res.status(409).json({
            success: false,
            errorCode: 'YOUTUBE_ACCOUNT_DISCONNECTED',
            error: 'The connected channel was removed. Reconnect it and create a new upload.',
          });
        }
        const chunk = req.body as Buffer;
        if (!Buffer.isBuffer(chunk) || chunk.length === 0) {
          return res.status(400).json({
            success: false,
            errorCode: 'YOUTUBE_CHUNK_EMPTY',
            error: 'Empty chunk body. Send binary data with Content-Type: application/octet-stream.',
          });
        }
        const offset = Number(req.query.offset);
        const receivedSoFar = toNumber(row.bytes_received) || 0;
        if (!Number.isInteger(offset) || offset < 0 || offset !== receivedSoFar) {
          return res.status(409).json({
            success: false,
            errorCode: 'YOUTUBE_OFFSET_MISMATCH',
            error: 'Chunk offset does not match server progress. Resume from receivedBytes.',
            receivedBytes: receivedSoFar,
          });
        }
        const totalBytes = toNumber(row.file_size_bytes) || 0;
        if (offset + chunk.length > totalBytes) {
          return res.status(400).json({
            success: false,
            errorCode: 'YOUTUBE_CHUNK_OVERFLOW',
            error: 'Chunk exceeds the declared file size.',
            receivedBytes: receivedSoFar,
          });
        }

        const access = await resolveYoutubeAccountAccess(
          req.workspace!.id,
          row.youtube_account_id,
          { db, fetchImpl }
        );

        // Lazily (re)create the session when missing (e.g. after retry reset).
        let sessionUri: string | null = null;
        if (row.session_uri_encrypted) {
          try {
            sessionUri = decryptTokenAtRest(row.session_uri_encrypted);
          } catch {
            sessionUri = null;
          }
        }
        if (!sessionUri) {
          const metadata: YoutubeVideoMetadata = {
            title: row.title,
            description: row.description,
            tags: parseTags(JSON.parse(row.tags_json || '[]')),
            categoryId: row.category_id,
            privacyStatus: row.privacy_status as 'public' | 'unlisted' | 'private',
            publishAt: row.publish_at,
          };
          sessionUri = await initResumableSession(
            access.accessToken,
            metadata,
            row.mime_type || 'video/mp4',
            totalBytes,
            fetchImpl
          );
          await updateYoutubeUpload(
            req.workspace!.id,
            row.id,
            { sessionUriEncrypted: encryptTokenAtRest(sessionUri), uploadStatus: 'uploading' },
            db
          );
        }

        let attempt = 0;
        let lastError: unknown = null;
        while (attempt < CHUNK_REQUEST_MAX_ATTEMPTS) {
          try {
            const result = await uploadChunk(
              sessionUri,
              access.accessToken,
              new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
              offset,
              totalBytes,
              row.mime_type || 'video/mp4',
              fetchImpl
            );
            if (result.done) {
              const videoUrl = `https://www.youtube.com/shorts/${result.video.videoId}`;
              let patch: Record<string, unknown> = {
                uploadStatus: 'uploaded',
                bytesReceived: totalBytes,
                youtubeVideoId: result.video.videoId,
                youtubeUrl: videoUrl,
                errorCode: null,
                errorMessage: null,
                nextRetryAt: null,
              };
              // One quota-1 status lookup to capture processing state.
              try {
                const live = await fetchVideoLiveStatus(access.accessToken, result.video.videoId, fetchImpl);
                patch = {
                  ...patch,
                  processingStatus:
                    live.processingStatus || live.uploadStatus || row.processing_status,
                  thumbnailUrl: live.thumbnailUrl || row.thumbnail_url,
                };
              } catch {
                // Processing state resolves on manual refresh; upload still counts.
              }
              const updated = await updateYoutubeUpload(req.workspace!.id, row.id, patch as never, db);
              return res.json({
                success: true,
                done: true,
                receivedBytes: totalBytes,
                upload: toPublicUpload(updated || row),
              });
            }
            const newReceived = offset + chunk.length;
            const updated = await updateYoutubeUpload(
              req.workspace!.id,
              row.id,
              { bytesReceived: newReceived, uploadStatus: 'uploading' },
              db
            );
            return res.json({
              success: true,
              done: false,
              receivedBytes: newReceived,
              upload: toPublicUpload(updated || row),
            });
          } catch (err) {
            lastError = err;
            if (err instanceof YoutubeError && err.code === 'YOUTUBE_SESSION_EXPIRED') {
              // Session expired mid-upload: mint a fresh one; client restarts at 0.
              const metadata: YoutubeVideoMetadata = {
                title: row.title,
                description: row.description,
                tags: parseTags(JSON.parse(row.tags_json || '[]')),
                categoryId: row.category_id,
                privacyStatus: row.privacy_status as 'public' | 'unlisted' | 'private',
                publishAt: row.publish_at,
              };
              const fresh = await initResumableSession(
                access.accessToken,
                metadata,
                row.mime_type || 'video/mp4',
                totalBytes,
                fetchImpl
              );
              await updateYoutubeUpload(
                req.workspace!.id,
                row.id,
                {
                  sessionUriEncrypted: encryptTokenAtRest(fresh),
                  bytesReceived: 0,
                  uploadStatus: 'uploading',
                  attemptCount: (row.attempt_count || 0) + 1,
                },
                db
              );
              return res.status(409).json({
                success: false,
                errorCode: 'YOUTUBE_SESSION_EXPIRED',
                error: 'The YouTube upload session expired. Restart the upload from byte 0.',
                receivedBytes: 0,
                retryFromByte: 0,
              });
            }
            if (isRetriableYoutubeError(err) && attempt + 1 < CHUNK_REQUEST_MAX_ATTEMPTS) {
              await sleep(computeBackoffDelayMs(attempt));
              attempt += 1;
              continue;
            }
            throw err;
          }
        }
        throw lastError;
      } catch (err) {
        return sendYoutubeError(res, err);
      }
    }
  );

  router.post(
    '/uploads/:id/cancel',
    requireAuth,
    requireCsrfProtection,
    youtubeApiLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const row = await getYoutubeUploadById(req.workspace!.id, req.params.id, db);
        if (!row) {
          return res.status(404).json({
            success: false,
            errorCode: 'YOUTUBE_UPLOAD_NOT_FOUND',
            error: 'Upload not found.',
          });
        }
        if (!['queued', 'uploading', 'paused', 'failed'].includes(row.upload_status)) {
          return res.status(409).json({
            success: false,
            errorCode: 'YOUTUBE_CANCEL_INVALID_STATE',
            error: `A ${row.upload_status} upload cannot be cancelled.`,
            upload: toPublicUpload(row),
          });
        }
        const updated = await updateYoutubeUpload(
          req.workspace!.id,
          row.id,
          { uploadStatus: 'cancelled', errorCode: null, errorMessage: null, nextRetryAt: null },
          db
        );
        return res.json({ success: true, upload: toPublicUpload(updated || row) });
      } catch (err) {
        return sendYoutubeError(res, err);
      }
    }
  );

  router.post(
    '/uploads/:id/retry',
    requireAuth,
    requireCsrfProtection,
    youtubeApiLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const row = await getYoutubeUploadById(req.workspace!.id, req.params.id, db);
        if (!row) {
          return res.status(404).json({
            success: false,
            errorCode: 'YOUTUBE_UPLOAD_NOT_FOUND',
            error: 'Upload not found.',
          });
        }
        if (!['failed', 'cancelled'].includes(row.upload_status)) {
          return res.status(409).json({
            success: false,
            errorCode: 'YOUTUBE_RETRY_INVALID_STATE',
            error: `A ${row.upload_status} upload cannot be retried.`,
            upload: toPublicUpload(row),
          });
        }
        // Resume when a session still exists; otherwise re-queue from byte 0
        // (the next chunk lazily mints a fresh session).
        const resume = Boolean(row.session_uri_encrypted);
        const updated = await updateYoutubeUpload(
          req.workspace!.id,
          row.id,
          {
            uploadStatus: resume ? 'uploading' : 'queued',
            bytesReceived: resume ? toNumber(row.bytes_received) || 0 : 0,
            sessionUriEncrypted: resume ? row.session_uri_encrypted : null,
            errorCode: null,
            errorMessage: null,
            nextRetryAt: null,
            attemptCount: (row.attempt_count || 0) + 1,
          },
          db
        );
        return res.json({
          success: true,
          upload: toPublicUpload(updated || row),
          chunkSizeBytes: SHORTS_CHUNK_SIZE_BYTES,
          resumeFromByte: resume ? toNumber(row.bytes_received) || 0 : 0,
        });
      } catch (err) {
        return sendYoutubeError(res, err);
      }
    }
  );

  router.post(
    '/uploads/:id/refresh',
    requireAuth,
    requireCsrfProtection,
    youtubeApiLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const row = await getYoutubeUploadById(req.workspace!.id, req.params.id, db);
        if (!row) {
          return res.status(404).json({
            success: false,
            errorCode: 'YOUTUBE_UPLOAD_NOT_FOUND',
            error: 'Upload not found.',
          });
        }
        if (!row.youtube_video_id || !row.youtube_account_id) {
          return res.status(409).json({
            success: false,
            errorCode: 'YOUTUBE_NOT_UPLOADED_YET',
            error: 'This upload has no YouTube video yet.',
            upload: toPublicUpload(row),
          });
        }
        const access = await resolveYoutubeAccountAccess(
          req.workspace!.id,
          row.youtube_account_id,
          { db, fetchImpl }
        );
        const live = await fetchVideoLiveStatus(access.accessToken, row.youtube_video_id, fetchImpl);

        let status = row.upload_status;
        let errorCode: string | null = null;
        let errorMessage: string | null = null;
        const processing = (live.processingStatus || '').toLowerCase();
        const uploadState = (live.uploadStatus || '').toLowerCase();
        if (uploadState === 'failed' || uploadState === 'rejected' || processing === 'failed' || processing === 'terminated') {
          status = 'failed';
          errorCode = 'YOUTUBE_PROCESSING_FAILED';
          errorMessage =
            live.processingFailureReason ||
            'YouTube failed to process this video. Try re-uploading.';
        } else if (processing === 'processing' || uploadState === 'uploaded') {
          status = 'processing';
        } else {
          const publishAtMs = row.publish_at ? Date.parse(row.publish_at) : NaN;
          const isScheduled =
            row.privacy_status === 'private' && Number.isFinite(publishAtMs) && publishAtMs > Date.now();
          status = isScheduled ? 'scheduled' : 'published';
        }
        const updated = await updateYoutubeUpload(
          req.workspace!.id,
          row.id,
          {
            uploadStatus: status,
            processingStatus: live.processingStatus || live.uploadStatus,
            thumbnailUrl: live.thumbnailUrl || row.thumbnail_url,
            errorCode,
            errorMessage,
            publishedAt: status === 'published' ? new Date(live.publishedAt || Date.now()) : null,
          },
          db
        );
        return res.json({
          success: true,
          upload: toPublicUpload(updated || row),
          live: {
            privacyStatus: live.privacyStatus,
            publishAt: live.publishAt,
            uploadStatus: live.uploadStatus,
            processingStatus: live.processingStatus,
          },
        });
      } catch (err) {
        return sendYoutubeError(res, err);
      }
    }
  );

  router.put(
    '/uploads/:id/metadata',
    requireAuth,
    requireCsrfProtection,
    youtubeApiLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const row = await getYoutubeUploadById(req.workspace!.id, req.params.id, db);
        if (!row) {
          return res.status(404).json({
            success: false,
            errorCode: 'YOUTUBE_UPLOAD_NOT_FOUND',
            error: 'Upload not found.',
          });
        }
        const body = req.body || {};
        let existingTags: string[] = [];
        try {
          const parsed: unknown = JSON.parse(row.tags_json || '[]');
          if (Array.isArray(parsed)) existingTags = parsed.filter((t): t is string => typeof t === 'string');
        } catch {
          existingTags = [];
        }
        const merged = {
          title: typeof body.title === 'string' ? body.title.trim() : row.title,
          description: typeof body.description === 'string' ? body.description : row.description,
          tags: body.tags !== undefined ? parseTags(body.tags) : existingTags,
          categoryId: typeof body.categoryId === 'string' ? body.categoryId : row.category_id,
          privacyStatus:
            typeof body.privacyStatus === 'string' ? body.privacyStatus : row.privacy_status,
          publishAt: body.publishAt !== undefined ? body.publishAt : row.publish_at,
        };
        const check = validateShortsMetadata({
          title: merged.title,
          description: merged.description,
          tags: merged.tags,
          categoryId: merged.categoryId,
          privacyStatus: merged.privacyStatus,
          publishAt: typeof merged.publishAt === 'string' ? merged.publishAt : null,
        });
        if (check.errors.length > 0) {
          return res.status(400).json({
            success: false,
            errorCode: 'YOUTUBE_METADATA_INVALID',
            error: check.errors[0],
            errors: check.errors,
          });
        }
        let syncedToYoutube = false;
        if (row.youtube_video_id && row.youtube_account_id) {
          const access = await resolveYoutubeAccountAccess(
            req.workspace!.id,
            row.youtube_account_id,
            { db, fetchImpl }
          );
          await updateVideoMetadata(
            access.accessToken,
            row.youtube_video_id,
            {
              title: merged.title,
              description: merged.description,
              tags: merged.tags,
              categoryId: merged.categoryId,
              privacyStatus: merged.privacyStatus as 'public' | 'unlisted' | 'private',
              publishAt: typeof merged.publishAt === 'string' ? merged.publishAt : null,
            },
            fetchImpl
          );
          syncedToYoutube = true;
        }
        const updated = await updateYoutubeUpload(
          req.workspace!.id,
          row.id,
          {
            title: merged.title,
            description: merged.description,
            tags: merged.tags,
            categoryId: merged.categoryId,
            privacyStatus: merged.privacyStatus,
            publishAt:
              merged.publishAt === null || merged.publishAt === undefined
                ? null
                : parseOptionalDate(merged.publishAt as string),
          },
          db
        );
        return res.json({
          success: true,
          upload: toPublicUpload(updated || row),
          syncedToYoutube,
        });
      } catch (err) {
        return sendYoutubeError(res, err);
      }
    }
  );

  const thumbnailBodyParser = express.raw({
    type: ['image/jpeg', 'image/png'],
    limit: '3mb',
  });

  router.post(
    '/uploads/:id/thumbnail',
    requireAuth,
    requireCsrfProtection,
    youtubeApiLimiter,
    thumbnailBodyParser,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const row = await getYoutubeUploadById(req.workspace!.id, req.params.id, db);
        if (!row) {
          return res.status(404).json({
            success: false,
            errorCode: 'YOUTUBE_UPLOAD_NOT_FOUND',
            error: 'Upload not found.',
          });
        }
        if (!row.youtube_video_id || !row.youtube_account_id) {
          return res.status(409).json({
            success: false,
            errorCode: 'YOUTUBE_NOT_UPLOADED_YET',
            error: 'Upload the video before setting a thumbnail.',
          });
        }
        const image = req.body as Buffer;
        if (!Buffer.isBuffer(image) || image.length === 0) {
          return res.status(400).json({
            success: false,
            errorCode: 'YOUTUBE_THUMBNAIL_EMPTY',
            error: 'Send JPEG or PNG bytes with the matching Content-Type.',
          });
        }
        if (image.length > THUMBNAIL_MAX_BYTES) {
          return res.status(400).json({
            success: false,
            errorCode: 'YOUTUBE_THUMBNAIL_TOO_LARGE',
            error: 'Thumbnails must be 2 MB or smaller (YouTube limit).',
          });
        }
        const access = await resolveYoutubeAccountAccess(
          req.workspace!.id,
          row.youtube_account_id,
          { db, fetchImpl }
        );
        const contentType = req.headers['content-type'] || 'image/jpeg';
        const url = await setVideoThumbnail(
          access.accessToken,
          row.youtube_video_id,
          new Uint8Array(image.buffer, image.byteOffset, image.byteLength),
          contentType,
          fetchImpl
        );
        const updated = await updateYoutubeUpload(
          req.workspace!.id,
          row.id,
          { thumbnailUrl: url || row.thumbnail_url },
          db
        );
        return res.json({
          success: true,
          thumbnailUrl: url,
          upload: toPublicUpload(updated || row),
        });
      } catch (err) {
        return sendYoutubeError(res, err);
      }
    }
  );

  // -------------------------------------------------------------------------
  // Analytics (explicit user request only; cached for quota protection)
  // -------------------------------------------------------------------------

  router.get('/analytics/channel', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const accountId = typeof req.query.accountId === 'string' ? req.query.accountId : '';
      const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : '';
      const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : '';
      if (!accountId) {
        return res.status(400).json({
          success: false,
          errorCode: 'YOUTUBE_ACCOUNT_REQUIRED',
          error: 'accountId is required.',
        });
      }
      const access = await resolveYoutubeAccountAccess(req.workspace!.id, accountId, { db, fetchImpl });
      const report = await getChannelOverviewReport(
        req.workspace!.id,
        access.accountId,
        access.accessToken,
        startDate,
        endDate,
        { db, fetchImpl }
      );
      return res.json({ success: true, report });
    } catch (err) {
      return sendYoutubeError(res, err);
    }
  });

  router.get('/analytics/videos', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const accountId = typeof req.query.accountId === 'string' ? req.query.accountId : '';
      const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : '';
      const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : '';
      if (!accountId) {
        return res.status(400).json({
          success: false,
          errorCode: 'YOUTUBE_ACCOUNT_REQUIRED',
          error: 'accountId is required.',
        });
      }
      let videoIds: string[] = [];
      if (typeof req.query.videoIds === 'string' && req.query.videoIds.trim()) {
        videoIds = req.query.videoIds.split(',').map((s) => s.trim()).filter(Boolean);
      } else {
        // Default: the workspace's most recent YouTube videos for this channel.
        const uploads = await listYoutubeUploads(req.workspace!.id, { limit: 50 }, db);
        videoIds = uploads
          .filter((u) => u.youtube_account_id === accountId && u.youtube_video_id)
          .map((u) => u.youtube_video_id as string);
      }
      if (videoIds.length === 0) {
        return res.status(400).json({
          success: false,
          errorCode: 'YOUTUBE_ANALYTICS_NO_VIDEOS',
          error: 'No YouTube videos found for analytics yet.',
        });
      }
      const access = await resolveYoutubeAccountAccess(req.workspace!.id, accountId, { db, fetchImpl });
      const report = await getVideoReport(
        req.workspace!.id,
        access.accountId,
        access.accessToken,
        videoIds,
        startDate,
        endDate,
        { db, fetchImpl }
      );
      return res.json({ success: true, report, videoIds: videoIds.slice(0, 50) });
    } catch (err) {
      return sendYoutubeError(res, err);
    }
  });

  // Consistent JSON 404 inside the YouTube namespace (mirrors /api behavior).
  router.use((_req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      errorCode: 'YOUTUBE_ROUTE_NOT_FOUND',
      error: 'YouTube endpoint not found.',
    });
  });

  return router;
}

/** Default router with live fetch + live pool (used by youtubeMount/youtubeApp). */
export const youtubeRouter = createYoutubeRouter();

export { YOUTUBE_CHUNK_SIZE_BYTES };
export function getYoutubeNotConfiguredError(): YoutubeError {
  return youtubeNotConfiguredError();
}
