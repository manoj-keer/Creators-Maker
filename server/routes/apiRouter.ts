import express, { type Request, type Response } from 'express';
import { getConfig, parseExactOrigin } from '../config/env.ts';
import {
  type AuthenticatedRequest,
  clearSessionCookie,
  ensureCsrfCookieForRequest,
  issueUserSession,
  requireAuth,
  requireCsrfProtection,
  resolveRequestSession,
} from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import {
  dbRepository,
  type PlatformId,
  type TemplatePlatformScope,
  toPublicSocialAccountDTO,
} from '../db/repository.ts';
import {
  hashPassword,
  probeTokenEncryption,
  verifyPasswordConstantTime,
} from '../services/cryptoService.ts';
import {
  MediaDeletionLockedError,
  storageService,
} from '../services/storageService.ts';
import { metaOAuthService } from '../services/metaOAuthService.ts';
import {
  getLastSweepSummaryForHealth,
  metaTokenLifecycleService,
} from '../services/metaTokenLifecycleService.ts';
import {
  parseScheduledDateTimeInTimezone,
  PublishingError,
  publishingService,
} from '../services/publishingService.ts';

export const apiRouter = express.Router();

// Enforce signed double-submit CSRF token validation on ALL state-changing API requests
// (including /api/auth/register, /api/auth/login, and /api/auth/logout).
apiRouter.use(requireCsrfProtection);

const STRICT_EMAIL_REGEX =
  /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

export function isValidEmailFormat(rawEmail: unknown): rawEmail is string {
  if (typeof rawEmail !== 'string') return false;
  const trimmed = rawEmail.trim();
  if (trimmed.length < 5 || trimmed.length > 254) return false;
  if (trimmed.includes('..')) return false;
  const [localPart, domainPart, ...rest] = trimmed.split('@');
  if (!localPart || !domainPart || rest.length > 0) return false;
  if (
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    domainPart.startsWith('.') ||
    domainPart.endsWith('.') ||
    domainPart.startsWith('-') ||
    domainPart.endsWith('-')
  ) {
    return false;
  }
  return STRICT_EMAIL_REGEX.test(trimmed);
}

const authRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 40,
  keyPrefix: 'auth',
});

const oauthRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 25,
  keyPrefix: 'oauth',
});

const uploadRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'upload',
});

const publishRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 25,
  keyPrefix: 'publish',
});

function parsePaginationParams(req: Request): {
  limit?: number;
  offset?: number;
} {
  const rawLimit =
    typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
  const rawOffset =
    typeof req.query.offset === 'string' ? Number(req.query.offset) : undefined;
  const limit =
    rawLimit !== undefined && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(200, Math.floor(rawLimit))
      : undefined;
  const offset =
    rawOffset !== undefined && Number.isFinite(rawOffset) && rawOffset >= 0
      ? Math.floor(rawOffset)
      : undefined;
  return { limit, offset };
}

function isValidIanaTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// ============================================================================
// 1. Health & Readiness Probe Endpoints
// ============================================================================
apiRouter.get('/health', async (_req: Request, res: Response) => {
  const dbHealth = await dbRepository.checkDatabaseHealth();
  const config = getConfig();
  res.status(dbHealth.healthy ? 200 : 503).json({
    success: dbHealth.healthy,
    status: dbHealth.healthy ? 'ok' : 'degraded',
    databaseMode: dbRepository.isPostgresConfigured()
      ? 'postgresql'
      : 'local_postgres_compatible',
    databaseHealth: dbHealth,
    storage: storageService.getStorageStatus(),
    tokenEncryption: {
      configured: !config.isUsingFallbackEncryptionKey,
      usingFallback: config.isUsingFallbackEncryptionKey,
      probeOk: probeTokenEncryption(),
      previousKeyConfigured: Boolean(config.tokenEncryptionKeyPrevious),
    },
    metaOAuth: metaOAuthService.getMetaIntegrationConfigStatus(),
    publishingEngine: {
      schedulerActive: config.schedulerEnabled && config.runMode !== 'web',
      runMode: config.runMode,
      supportedPlatforms: ['instagram', 'facebook'],
    },
    tokenLifecycle: {
      enabled: config.tokenLifecycle.enabled && config.runMode !== 'web',
      intervalMs: config.tokenLifecycle.intervalMs,
      expiryThresholdDays: config.tokenLifecycle.expiryThresholdDays,
      validationStaleHours: config.tokenLifecycle.validationStaleHours,
      lastSweep: getLastSweepSummaryForHealth(),
    },
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

apiRouter.get('/ready', async (_req: Request, res: Response) => {
  const readiness = await dbRepository.checkDatabaseReadiness();
  res.status(readiness.ready ? 200 : 503).json({
    success: readiness.ready,
    ready: readiness.ready,
    engine: readiness.engine,
    latencyMs: readiness.latencyMs,
    error: readiness.error,
    timestamp: new Date().toISOString(),
  });
});

// ============================================================================
// 2. Authentication, CSRF & Session Endpoints
// ============================================================================
apiRouter.get('/auth/csrf', (req: Request, res: Response) => {
  const csrfToken = ensureCsrfCookieForRequest(req, res);
  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    success: true,
    csrfToken,
  });
});

apiRouter.post(
  '/auth/bootstrap',
  authRateLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      void dbRepository.pruneExpiredRecords().catch(() => {
        // Non-blocking background cleanup of expired sessions/states
      });
      const hasValid = await resolveRequestSession(req);
      if (hasValid && req.user) {
        return res.json({
          success: true,
          authenticated: true,
          user: {
            id: req.user.id,
            email: req.user.email,
            displayName: req.user.displayName,
          },
        });
      }

      clearSessionCookie(res, req);
      return res.status(401).json({
        success: false,
        authenticated: false,
        errorCode: 'UNAUTHENTICATED',
        error: 'Authentication required. Please sign in to access CM Studio.',
      });
    } catch (err) {
      console.error('Bootstrap auth check failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to verify studio session.',
      });
    }
  }
);

apiRouter.post(
  '/auth/register',
  authRateLimiter,
  async (req: Request, res: Response) => {
    try {
      const { email, password, displayName, workspaceName } = req.body || {};
      if (!isValidEmailFormat(email)) {
        return res.status(400).json({
          success: false,
          errorCode: 'INVALID_EMAIL',
          error: 'A valid email address is required.',
        });
      }
      if (
        typeof password !== 'string' ||
        password.trim().length < 8 ||
        password.length > 128
      ) {
        return res.status(400).json({
          success: false,
          errorCode: 'WEAK_PASSWORD',
          error: 'Password must be between 8 and 128 characters long.',
        });
      }

      const normalizedEmail = email.trim().toLowerCase();
      const existing = await dbRepository.findUserByEmail(normalizedEmail);
      if (existing) {
        return res.status(409).json({
          success: false,
          errorCode: 'EMAIL_ALREADY_REGISTERED',
          error: 'An account with this email address already exists.',
        });
      }

      const passwordHash = hashPassword(password);
      const bundle = await dbRepository.createUserWithWorkspace({
        email: normalizedEmail,
        passwordHash,
        displayName:
          typeof displayName === 'string' && displayName.trim()
            ? displayName.trim()
            : normalizedEmail.split('@')[0],
        workspaceName:
          typeof workspaceName === 'string' && workspaceName.trim()
            ? workspaceName.trim()
            : 'CM Studio',
      });

      await issueUserSession(res, bundle.user.id, req);
      await dbRepository.appendActivity(
        bundle.workspace.id,
        'Created studio account',
        bundle.user.email,
        'auth_register'
      );

      return res.status(201).json({
        success: true,
        user: {
          id: bundle.user.id,
          email: bundle.user.email,
          displayName: bundle.user.displayName,
        },
      });
    } catch (err) {
      console.error('Registration error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to register user account.',
      });
    }
  }
);

apiRouter.post(
  '/auth/login',
  authRateLimiter,
  async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body || {};
      if (
        typeof email !== 'string' ||
        typeof password !== 'string' ||
        !email.trim() ||
        !password
      ) {
        clearSessionCookie(res, req);
        return res.status(401).json({
          success: false,
          errorCode: 'INVALID_CREDENTIALS',
          error: 'Email and password are required.',
        });
      }

      const normalizedEmail = email.trim().toLowerCase();
      if (!isValidEmailFormat(normalizedEmail)) {
        verifyPasswordConstantTime(password, null);
        clearSessionCookie(res, req);
        return res.status(401).json({
          success: false,
          errorCode: 'INVALID_CREDENTIALS',
          error: 'Invalid email or password.',
        });
      }

      const user = await dbRepository.findUserByEmail(normalizedEmail);
      const isPasswordValid = verifyPasswordConstantTime(
        password,
        user?.passwordHash ?? null
      );

      if (!user || !isPasswordValid) {
        clearSessionCookie(res, req);
        return res.status(401).json({
          success: false,
          errorCode: 'INVALID_CREDENTIALS',
          error: 'Invalid email or password.',
        });
      }

      await issueUserSession(res, user.id, req);
      return res.json({
        success: true,
        user: {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
        },
      });
    } catch (err) {
      console.error('Login error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to sign in.',
      });
    }
  }
);

apiRouter.post(
  '/auth/logout',
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      await resolveRequestSession(req);
      if (req.sessionTokenHash) {
        await dbRepository.deleteSession(req.sessionTokenHash);
      }
      clearSessionCookie(res, req);
      return res.json({ success: true });
    } catch {
      clearSessionCookie(res, req);
      return res.json({ success: true });
    }
  }
);

apiRouter.get(
  '/auth/me',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    return res.json({
      success: true,
      user: {
        id: req.user!.id,
        email: req.user!.email,
        displayName: req.user!.displayName,
      },
    });
  }
);

// ============================================================================
// 3. Workspace & Preferences Endpoints (Protected)
// ============================================================================
apiRouter.get(
  '/workspace',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const prefs = req.preferences!;
      const publishingJobs = await dbRepository.listPublishingJobs(wks.id);
      const [
        drafts,
        socialAccounts,
        activities,
        mediaLibrary,
        captionTemplates,
        notifications,
      ] = await Promise.all([
        dbRepository.listDrafts(wks.id, { preloadedJobs: publishingJobs }),
        dbRepository.listSocialAccounts(wks.id),
        dbRepository.listActivities(wks.id),
        dbRepository.listMediaLibraryRecords(wks.id, publishingJobs),
        dbRepository.listCaptionTemplates(wks.id),
        dbRepository.listNotifications(wks.id),
      ]);

      return res.json({
        success: true,
        user: {
          id: req.user!.id,
          email: req.user!.email,
          displayName: req.user!.displayName,
        },
        settings: {
          theme: prefs.theme,
          compactLayout: prefs.compactLayout,
          reducedMotion: prefs.reducedMotion,
          workspaceName: wks.name,
          workspaceSubtitle: wks.subtitle,
          creatorHandle: wks.creatorHandle,
          timezone: wks.timezone,
          defaultPlatforms: prefs.defaultPlatforms,
          confirmBeforeReset: prefs.confirmBeforeReset,
          showHashtagCounter: prefs.showHashtagCounter,
          enforceStrictVideoCheck: prefs.enforceStrictVideoCheck,
          enableFirstCommentByDefault: prefs.enableFirstCommentByDefault,
        },
        drafts,
        publishingJobs,
        mediaLibrary,
        captionTemplates,
        notifications,
        connectedAccounts: socialAccounts.map(toPublicSocialAccountDTO),
        activities,
        storageStatus: storageService.getStorageStatus(),
        metaOAuthConfig: metaOAuthService.getMetaIntegrationConfigStatus(),
      });
    } catch (err) {
      console.error('Error loading workspace:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to load workspace data.',
      });
    }
  }
);

apiRouter.put(
  '/workspace/preferences',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const body = req.body || {};

      if (
        body.theme !== undefined &&
        body.theme !== 'dark' &&
        body.theme !== 'light' &&
        body.theme !== 'system'
      ) {
        return res.status(400).json({
          success: false,
          errorCode: 'INVALID_THEME',
          error: 'Theme must be "dark", "light", or "system".',
        });
      }

      if (
        body.workspaceName !== undefined &&
        (typeof body.workspaceName !== 'string' ||
          body.workspaceName.trim().length === 0 ||
          body.workspaceName.trim().length > 80)
      ) {
        return res.status(400).json({
          success: false,
          errorCode: 'INVALID_WORKSPACE_NAME',
          error: 'Workspace name must be between 1 and 80 characters.',
        });
      }

      if (
        body.creatorHandle !== undefined &&
        (typeof body.creatorHandle !== 'string' ||
          body.creatorHandle.trim().length > 40)
      ) {
        return res.status(400).json({
          success: false,
          errorCode: 'INVALID_CREATOR_HANDLE',
          error: 'Creator handle cannot exceed 40 characters.',
        });
      }

      if (
        body.timezone !== undefined &&
        (typeof body.timezone !== 'string' ||
          !isValidIanaTimezone(body.timezone.trim()))
      ) {
        return res.status(400).json({
          success: false,
          errorCode: 'INVALID_TIMEZONE',
          error: 'Invalid IANA timezone identifier.',
        });
      }

      const validatedDefaultPlatforms = Array.isArray(body.defaultPlatforms)
        ? body.defaultPlatforms.filter(
            (p: unknown): p is PlatformId =>
              p === 'instagram' || p === 'facebook'
          )
        : undefined;

      await dbRepository.updateWorkspaceAndPreferences(wks.id, {
        theme: body.theme,
        compactLayout:
          typeof body.compactLayout === 'boolean'
            ? body.compactLayout
            : undefined,
        reducedMotion:
          typeof body.reducedMotion === 'boolean'
            ? body.reducedMotion
            : undefined,
        workspaceName:
          typeof body.workspaceName === 'string'
            ? body.workspaceName.trim()
            : undefined,
        workspaceSubtitle:
          typeof body.workspaceSubtitle === 'string'
            ? body.workspaceSubtitle.trim().slice(0, 80)
            : undefined,
        creatorHandle:
          typeof body.creatorHandle === 'string'
            ? body.creatorHandle.trim()
            : undefined,
        timezone:
          typeof body.timezone === 'string' ? body.timezone.trim() : undefined,
        defaultPlatforms: validatedDefaultPlatforms,
        confirmBeforeReset:
          typeof body.confirmBeforeReset === 'boolean'
            ? body.confirmBeforeReset
            : undefined,
        showHashtagCounter:
          typeof body.showHashtagCounter === 'boolean'
            ? body.showHashtagCounter
            : undefined,
        enforceStrictVideoCheck:
          typeof body.enforceStrictVideoCheck === 'boolean'
            ? body.enforceStrictVideoCheck
            : undefined,
        enableFirstCommentByDefault:
          typeof body.enableFirstCommentByDefault === 'boolean'
            ? body.enableFirstCommentByDefault
            : undefined,
      });

      const activity = await dbRepository.appendActivity(
        wks.id,
        'Updated workspace preferences',
        `${body.workspaceName || wks.name} · Theme: ${body.theme || req.preferences?.theme}`,
        'settings_updated'
      );

      return res.json({
        success: true,
        activity,
      });
    } catch (err) {
      console.error('Failed to update preferences:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to save workspace preferences.',
      });
    }
  }
);

apiRouter.post(
  '/workspace/reset',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      await dbRepository.resetWorkspaceData(wks.id);
      return res.json({ success: true });
    } catch (err) {
      console.error('Workspace reset failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to reset workspace state.',
      });
    }
  }
);

// ============================================================================
// 4. Draft Management APIs (Protected)
// ============================================================================
apiRouter.get(
  '/drafts',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { limit, offset } = parsePaginationParams(req);
      const drafts = await dbRepository.listDrafts(req.workspace!.id, {
        limit,
        offset,
      });
      return res.json({ success: true, drafts });
    } catch (err) {
      console.error('List drafts failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to load drafts.',
      });
    }
  }
);

apiRouter.get(
  '/drafts/:id',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const draft = await dbRepository.getDraftById(
        req.params.id,
        req.workspace!.id
      );
      if (!draft) {
        return res
          .status(404)
          .json({ success: false, error: 'Draft not found.' });
      }
      return res.json({ success: true, draft });
    } catch (err) {
      console.error('Get single draft failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to retrieve draft.',
      });
    }
  }
);

async function handleSaveDraftRequest(
  req: AuthenticatedRequest,
  res: Response,
  explicitId?: string
) {
  try {
    const wks = req.workspace!;
    const body = req.body || {};

    const caption = typeof body.caption === 'string' ? body.caption : '';
    const firstComment =
      typeof body.firstComment === 'string' ? body.firstComment : '';
    const title = typeof body.title === 'string' ? body.title : '';
    const internalNotes =
      typeof body.internalNotes === 'string' ? body.internalNotes : '';

    if (caption.length > 2200) {
      return res.status(400).json({
        success: false,
        error: 'Caption exceeds the 2,200-character limit.',
      });
    }

    if (firstComment.length > 2200) {
      return res.status(400).json({
        success: false,
        error: 'First comment exceeds the 2,200-character limit.',
      });
    }

    const platforms: PlatformId[] = Array.isArray(body.platforms)
      ? body.platforms.filter(
          (p: unknown): p is PlatformId =>
            p === 'instagram' || p === 'facebook'
        )
      : [];

    const publishMode =
      body.publishMode === 'scheduled' ? 'scheduled' : 'immediate';

    const scheduledDate =
      typeof body.scheduledDate === 'string' ? body.scheduledDate : '';
    const scheduledTime =
      typeof body.scheduledTime === 'string' ? body.scheduledTime : '';

    if (explicitId) {
      const existingInWorkspace = await dbRepository.getDraftById(
        explicitId,
        wks.id
      );
      if (!existingInWorkspace) {
        return res.status(404).json({
          success: false,
          errorCode: 'DRAFT_NOT_FOUND',
          error: 'Draft not found in this workspace.',
        });
      }
    }

    const draft = await dbRepository.upsertDraft(wks.id, {
      id: explicitId || (typeof body.id === 'string' ? body.id : undefined),
      title,
      internalNotes,
      caption,
      firstComment,
      platforms,
      publishMode,
      scheduledDate,
      scheduledTime,
      mediaMeta: body.mediaMeta
        ? {
            mediaStorageId: body.mediaMeta.mediaStorageId || null,
            kind: body.mediaMeta.kind === 'image' ? 'image' : 'video',
            name: String(body.mediaMeta.name || 'media_file'),
            type: String(body.mediaMeta.type || 'video/mp4'),
            sizeBytes: Number(body.mediaMeta.sizeBytes || 0),
            storageUrl: String(body.mediaMeta.storageUrl || ''),
            publicId: String(body.mediaMeta.publicId || ''),
            provider:
              body.mediaMeta.provider === 'cloudinary'
                ? 'cloudinary'
                : 'local_dev_fallback',
            isPermanentCloud: Boolean(body.mediaMeta.isPermanentCloud),
            durationSeconds:
              typeof body.mediaMeta.durationSeconds === 'number'
                ? body.mediaMeta.durationSeconds
                : null,
            width:
              typeof body.mediaMeta.width === 'number'
                ? body.mediaMeta.width
                : null,
            height:
              typeof body.mediaMeta.height === 'number'
                ? body.mediaMeta.height
                : null,
          }
        : null,
    });

    // If this draft has active 'scheduled' jobs and hasn't started processing yet, sync the updated snapshot & schedule time
    const existingJobs = await dbRepository.listPublishingJobsForDraft(
      draft.id,
      wks.id
    );
    const activeScheduledJobs = existingJobs.filter(
      (j) => j.status === 'scheduled'
    );
    if (activeScheduledJobs.length > 0) {
      const nextScheduledFor =
        publishMode === 'scheduled' && scheduledDate && scheduledTime
          ? parseScheduledDateTimeInTimezone(
              scheduledDate,
              scheduledTime,
              wks.timezone || 'UTC'
            )?.toISOString() || null
          : null;

      for (const sJob of activeScheduledJobs) {
        if (!platforms.includes(sJob.platform) || publishMode !== 'scheduled') {
          await dbRepository.updatePublishingJob(sJob.id, wks.id, {
            status: 'cancelled',
          });
        } else if (draft.mediaMeta) {
          await dbRepository.updatePublishingJob(sJob.id, wks.id, {
            scheduledFor: nextScheduledFor ?? sJob.scheduledFor,
            timezone: wks.timezone || 'UTC',
            title: draft.title,
            caption: draft.caption,
            firstComment: draft.firstComment,
            mediaKind: draft.mediaMeta.kind,
            mediaName: draft.mediaMeta.name,
            mediaMimeType: draft.mediaMeta.type,
            mediaSizeBytes: draft.mediaMeta.sizeBytes,
            mediaStorageUrl: draft.mediaMeta.storageUrl,
            mediaProvider: draft.mediaMeta.provider,
            isPermanentCloud: draft.mediaMeta.isPermanentCloud,
          });
        }
      }
      await dbRepository.syncDraftStatusFromJobs(draft.id, wks.id);
    }

    const refreshedDraft =
      (await dbRepository.getDraftById(draft.id, wks.id)) || draft;

    const isAutosave = Boolean(body.isAutosave);
    let activity = undefined;

    if (!isAutosave) {
      const platformNames =
        platforms.length > 0
          ? platforms
              .map((p) => (p === 'instagram' ? 'Instagram' : 'Facebook'))
              .join(' + ')
          : 'No platform assigned';

      activity = await dbRepository.appendActivity(
        wks.id,
        explicitId || body.id ? 'Updated post draft' : 'Saved new post draft',
        `${title.trim() || refreshedDraft.mediaMeta?.name || 'Untitled post'} · ${platformNames}`,
        'draft_saved'
      );
    }

    return res.json({
      success: true,
      draft: refreshedDraft,
      activity,
      isAutosave,
    });
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.startsWith('CROSS_WORKSPACE_ACCESS_DENIED')
    ) {
      return res.status(403).json({
        success: false,
        errorCode: 'CROSS_WORKSPACE_ACCESS_DENIED',
        error:
          'You do not have permission to modify a draft belonging to another workspace.',
      });
    }
    console.error('Save draft failed:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to save draft to database.',
    });
  }
}

apiRouter.post(
  '/drafts',
  requireAuth,
  (req: AuthenticatedRequest, res: Response) => handleSaveDraftRequest(req, res)
);

apiRouter.put(
  '/drafts/:id',
  requireAuth,
  (req: AuthenticatedRequest, res: Response) =>
    handleSaveDraftRequest(req, res, req.params.id)
);

apiRouter.delete(
  '/drafts/:id',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const existing = await dbRepository.getDraftById(req.params.id, wks.id);
      // Cancel any scheduled jobs tied to this draft before deleting
      if (existing) {
        const jobs = await dbRepository.listPublishingJobsForDraft(
          existing.id,
          wks.id
        );
        for (const job of jobs) {
          if (job.status === 'scheduled' || job.status === 'pending') {
            await dbRepository.updatePublishingJob(job.id, wks.id, {
              status: 'cancelled',
            });
          }
        }
      }

      const deleted = await dbRepository.deleteDraft(req.params.id, wks.id);
      if (!deleted) {
        return res
          .status(404)
          .json({ success: false, error: 'Draft not found.' });
      }

      const activity = await dbRepository.appendActivity(
        wks.id,
        'Removed staged draft',
        existing?.title?.trim() ||
          existing?.mediaMeta?.name ||
          'Untitled draft',
        'draft_deleted'
      );

      return res.json({ success: true, activity });
    } catch (err) {
      console.error('Delete draft failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to delete draft.',
      });
    }
  }
);

// ============================================================================
// 5. Cloud Media Storage & Media Library Endpoints (Protected)
// ============================================================================
apiRouter.get(
  '/media',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const search =
        typeof req.query.search === 'string'
          ? req.query.search.trim().toLowerCase()
          : '';
      const kind =
        req.query.kind === 'video' || req.query.kind === 'image'
          ? req.query.kind
          : 'all';

      let media = await dbRepository.listMediaLibraryRecords(wks.id);
      if (kind !== 'all') {
        media = media.filter((m) => m.mediaKind === kind);
      }
      if (search) {
        media = media.filter((m) =>
          m.originalFilename.toLowerCase().includes(search)
        );
      }

      return res.json({
        success: true,
        media,
      });
    } catch (err) {
      console.error('List media library failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to load media library.',
      });
    }
  }
);

apiRouter.post(
  '/media/upload',
  requireAuth,
  uploadRateLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const {
        originalFilename,
        mimeType,
        fileSizeBytes,
        base64Data,
        durationSeconds,
        width,
        height,
      } = req.body || {};

      const record = await storageService.uploadMedia({
        workspaceId: wks.id,
        originalFilename: String(originalFilename || ''),
        mimeType: String(mimeType || ''),
        fileSizeBytes: Number(fileSizeBytes || 0),
        base64Data: typeof base64Data === 'string' ? base64Data : undefined,
        durationSeconds:
          typeof durationSeconds === 'number' ? durationSeconds : null,
        width: typeof width === 'number' ? width : null,
        height: typeof height === 'number' ? height : null,
      });

      const activity = await dbRepository.appendActivity(
        wks.id,
        record.isPermanentCloud
          ? 'Uploaded media to Cloudinary'
          : 'Validated & staged media (Local Dev Fallback)',
        `${record.originalFilename} (${record.mimeType})`,
        'media_uploaded'
      );

      const notification = await dbRepository.createNotification({
        workspaceId: wks.id,
        category: 'media_upload',
        severity: 'success',
        title: 'Media upload completed',
        message: `"${record.originalFilename}" (${record.mediaKind.toUpperCase()}) is ready in your Media Library.`,
        relatedMediaId: record.id,
      });

      const mediaLibrary = await dbRepository.listMediaLibraryRecords(wks.id);

      return res.status(201).json({
        success: true,
        media: record,
        mediaLibrary,
        activity,
        notification,
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'Media validation or upload failed.';
      return res.status(400).json({
        success: false,
        error: msg,
      });
    }
  }
);

apiRouter.post(
  '/media/cloudinary-signature',
  requireAuth,
  uploadRateLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const { originalFilename, mimeType, fileSizeBytes } = req.body || {};
      const uploadSignature = storageService.createCloudinaryUploadSignature({
        workspaceId: wks.id,
        originalFilename: String(originalFilename || ''),
        mimeType: String(mimeType || ''),
        fileSizeBytes: Number(fileSizeBytes || 0),
      });
      return res.json({
        success: true,
        ...uploadSignature,
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to create signed Cloudinary upload parameters.';
      return res.status(400).json({
        success: false,
        errorCode: 'CLOUDINARY_SIGNATURE_ERROR',
        error: msg,
      });
    }
  }
);

apiRouter.post(
  '/media/register',
  requireAuth,
  uploadRateLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const {
        originalFilename,
        mimeType,
        fileSizeBytes,
        publicId,
        storageUrl,
        durationSeconds,
        width,
        height,
      } = req.body || {};

      const record = await storageService.registerCloudinaryUploadedMedia({
        workspaceId: wks.id,
        originalFilename: String(originalFilename || ''),
        mimeType: String(mimeType || ''),
        fileSizeBytes: Number(fileSizeBytes || 0),
        publicId: String(publicId || ''),
        storageUrl: String(storageUrl || ''),
        durationSeconds:
          typeof durationSeconds === 'number' ? durationSeconds : null,
        width: typeof width === 'number' ? width : null,
        height: typeof height === 'number' ? height : null,
      });

      const activity = await dbRepository.appendActivity(
        wks.id,
        'Uploaded media to Cloudinary',
        `${record.originalFilename} (${record.mimeType})`,
        'media_uploaded'
      );

      const notification = await dbRepository.createNotification({
        workspaceId: wks.id,
        category: 'media_upload',
        severity: 'success',
        title: 'Media upload completed',
        message: `"${record.originalFilename}" (${record.mediaKind.toUpperCase()}) is ready in your Media Library.`,
        relatedMediaId: record.id,
      });

      const mediaLibrary = await dbRepository.listMediaLibraryRecords(wks.id);

      return res.status(201).json({
        success: true,
        media: record,
        mediaLibrary,
        activity,
        notification,
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to register uploaded Cloudinary media.';
      return res.status(400).json({
        success: false,
        errorCode: 'CLOUDINARY_REGISTER_ERROR',
        error: msg,
      });
    }
  }
);

apiRouter.delete(
  '/media/:id',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const deleted = await storageService.deleteMedia(
        req.params.id,
        wks.id
      );
      if (!deleted) {
        return res
          .status(404)
          .json({ success: false, error: 'Media record not found.' });
      }

      const activity = await dbRepository.appendActivity(
        wks.id,
        'Deleted media asset from library',
        deleted.originalFilename,
        'media_deleted'
      );

      const mediaLibrary = await dbRepository.listMediaLibraryRecords(wks.id);

      return res.json({
        success: true,
        deleted,
        mediaLibrary,
        activity,
      });
    } catch (err: unknown) {
      if (err instanceof MediaDeletionLockedError) {
        return res.status(409).json({
          success: false,
          errorCode: err.errorCode,
          activeJobIds: err.activeJobIds,
          error: err.message,
        });
      }
      console.error('Delete media failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to delete media asset.',
      });
    }
  }
);

apiRouter.get(
  '/media/raw/:filename',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const ownedMedia = await dbRepository.findMediaStorageRecordByLocalFilename(
        req.params.filename,
        req.workspace!.id
      );
      if (!ownedMedia) {
        return res.status(404).json({
          success: false,
          errorCode: 'MEDIA_NOT_FOUND',
          error: 'Media file not found',
        });
      }

      const filePath = storageService.resolveLocalFallbackFilePath(
        ownedMedia.publicId
      );
      if (!filePath) {
        return res.status(404).json({
          success: false,
          errorCode: 'MEDIA_NOT_FOUND',
          error: 'Media file not found',
        });
      }

      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.sendFile(filePath);
    } catch (err) {
      console.error('Serve local media failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to serve media file.',
      });
    }
  }
);

// ============================================================================
// 6. Official Meta OAuth Endpoints (Instagram Creator & Facebook Page)
// ============================================================================
apiRouter.get(
  '/oauth/meta/status',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const accounts = await dbRepository.listSocialAccounts(req.workspace!.id);
      return res.json({
        success: true,
        config: metaOAuthService.getMetaIntegrationConfigStatus(),
        accounts: accounts.map(toPublicSocialAccountDTO),
      });
    } catch (err) {
      console.error('Meta OAuth status error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to load connected platform status.',
      });
    }
  }
);

// Safe token-lifecycle diagnostics (metadata only; never tokens/secrets).
// ?live=true re-validates against Meta before reporting; default is stored state.
apiRouter.get(
  '/oauth/meta/diagnostics',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const live = req.query.live === 'true' || req.query.live === '1';
      const report = await metaTokenLifecycleService.getConnectionDiagnostics(
        req.workspace!.id,
        { live }
      );
      return res.json({ success: true, ...report });
    } catch (err) {
      console.error('Meta diagnostics error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to load Meta connection diagnostics.',
      });
    }
  }
);

// Manual validate + refresh for one platform. Uses only officially-supported
// refresh mechanisms and never overwrites a working token with a bad response.
apiRouter.post(
  '/oauth/meta/refresh',
  requireAuth,
  oauthRateLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const platform = req.body?.platform as string | undefined;
      if (platform !== 'instagram' && platform !== 'facebook') {
        return res.status(400).json({
          success: false,
          error: 'Platform must be either "instagram" or "facebook".',
        });
      }
      const validation =
        await metaTokenLifecycleService.validateConnection(
          req.workspace!.id,
          platform
        );
      let refresh: {
        refreshed: boolean;
        reason: string;
        message: string;
      } | null = null;
      if (
        validation.status === 'expiring_soon' ||
        validation.status === 'expired'
      ) {
        refresh = await metaTokenLifecycleService.refreshConnection(
          req.workspace!.id,
          platform
        );
      }
      const accounts = await dbRepository.listSocialAccounts(req.workspace!.id);
      const account = accounts.find((a) => a.platform === platform);
      return res.json({
        success: true,
        validation: {
          status: validation.status,
          detail: validation.detail,
          requiresReconnect: validation.requiresReconnect,
        },
        refresh,
        account: account ? toPublicSocialAccountDTO(account) : null,
      });
    } catch (err) {
      console.error('Meta refresh error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to validate/refresh the Meta connection.',
      });
    }
  }
);

// Connect the single Instagram account configured with a backend-only SUAT.
// This endpoint never accepts an access token from the browser.
apiRouter.post(
  '/oauth/meta/instagram/system-user/connect',
  requireAuth,
  oauthRateLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const account = await metaOAuthService.connectInstagramSystemUserAccount({
        workspaceId: req.workspace!.id,
        userEmail: req.user!.email,
      });
      return res.json({ success: true, account });
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : 'Failed to connect the configured Instagram account.';
      return res.status(400).json({
        success: false,
        errorCode: 'INSTAGRAM_SYSTEM_USER_CONNECT_FAILED',
        error: message,
      });
    }
  }
);

apiRouter.post(
  '/oauth/meta/init',
  requireAuth,
  oauthRateLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const platform = req.body?.platform as PlatformId;
      if (platform !== 'instagram' && platform !== 'facebook') {
        return res.status(400).json({
          success: false,
          error: 'Platform must be either "instagram" or "facebook".',
        });
      }

      const result = await metaOAuthService.initiateOAuth({
        workspaceId: req.workspace!.id,
        userId: req.user!.id,
        platform,
      });

      return res.json({
        success: true,
        ...result,
      });
    } catch (err) {
      console.error('Meta OAuth init error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to initialize Meta OAuth request.',
      });
    }
  }
);

function escapeHtmlEntities(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function handleMetaOAuthCallbackHttp(req: Request, res: Response) {
  const outcome = await metaOAuthService.handleCallback({
    code: req.query.code as string | undefined,
    state: req.query.state as string | undefined,
    error: req.query.error as string | undefined,
    error_reason: req.query.error_reason as string | undefined,
    error_description: req.query.error_description as string | undefined,
  });

  if (req.headers.accept?.includes('application/json')) {
    return res.status(outcome.success ? 200 : 400).json(outcome);
  }

  const safePayload = JSON.stringify({
    type: 'META_OAUTH_RESULT',
    ...outcome,
  })
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');

  const safeMessage = escapeHtmlEntities(
    outcome.errorMessage || 'OAuth authorization could not be completed.'
  );

  const config = getConfig();
  const targetOrigin =
    parseExactOrigin(config.frontendUrl) ||
    parseExactOrigin(config.appUrl) ||
    `http://localhost:${config.port}`;
  const redirectBase = config.frontendUrl.replace(/\/$/, '') || targetOrigin;
  const fallbackRedirectUrl = `${redirectBase}/?oauth=${
    outcome.success ? 'success' : 'error'
  }&platform=${encodeURIComponent(outcome.platform || '')}`;

  const safeTargetOriginJson = JSON.stringify(targetOrigin);
  const safeRedirectUrlJson = JSON.stringify(fallbackRedirectUrl);

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  return res.status(outcome.success ? 200 : 400).send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Creator's Maker — Meta OAuth</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #0B0C10; color: #F4F4F5; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
      .box { max-width: 420px; padding: 24px; border-radius: 12px; border: 1px solid #27272A; background: #11131A; text-align: center; }
      h1 { font-size: 16px; margin: 0 0 8px; }
      p { font-size: 13px; color: #A1A1AA; line-height: 1.5; margin: 0; }
    </style>
  </head>
  <body>
    <div class="box">
      <h1>${outcome.success ? 'Authorization Completed' : 'Authorization Notice'}</h1>
      <p>${
        outcome.success
          ? 'Your account authorization has been processed. This window will close automatically.'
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
}

apiRouter.get(
  ['/oauth/meta/callback', '/oauth/meta/callback/'],
  oauthRateLimiter,
  handleMetaOAuthCallbackHttp
);

apiRouter.post(
  '/oauth/meta/pages/select',
  requireAuth,
  oauthRateLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const pageId = req.body?.pageId;
      if (!pageId || typeof pageId !== 'string') {
        return res.status(400).json({
          success: false,
          error: 'A valid Facebook Page ID is required.',
        });
      }

      const account = await metaOAuthService.selectFacebookPage({
        workspaceId: req.workspace!.id,
        pageId,
      });

      return res.json({
        success: true,
        account,
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'Failed to select Facebook Page.';
      return res.status(400).json({
        success: false,
        error: msg,
      });
    }
  }
);

apiRouter.post(
  '/oauth/meta/disconnect',
  requireAuth,
  oauthRateLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const platform = req.body?.platform as PlatformId;
      if (platform !== 'instagram' && platform !== 'facebook') {
        return res.status(400).json({
          success: false,
          error: 'Platform must be either "instagram" or "facebook".',
        });
      }

      const account = await metaOAuthService.disconnectPlatform({
        workspaceId: req.workspace!.id,
        platform,
      });

      return res.json({
        success: true,
        account,
      });
    } catch (err) {
      console.error('Meta OAuth disconnect error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to disconnect account.',
      });
    }
  }
);

// ============================================================================
// 7. Phase 5: Publishing Engine & Scheduling Endpoints (Protected)
// ============================================================================
apiRouter.get(
  '/publishing/jobs',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { limit, offset } = parsePaginationParams(req);
      const jobs = await dbRepository.listPublishingJobs(req.workspace!.id, {
        limit,
        offset,
      });
      return res.json({
        success: true,
        jobs,
      });
    } catch (err) {
      console.error('List publishing jobs error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to retrieve publishing history.',
      });
    }
  }
);

apiRouter.get(
  '/publishing/jobs/:id',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const job = await dbRepository.getPublishingJobById(
        req.params.id,
        req.workspace!.id
      );
      if (!job) {
        return res.status(404).json({
          success: false,
          error: 'Publishing job not found.',
        });
      }
      return res.json({
        success: true,
        job,
      });
    } catch (err) {
      console.error('Get publishing job error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to retrieve publishing job.',
      });
    }
  }
);

apiRouter.post(
  '/publishing/publish',
  requireAuth,
  publishRateLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const body = req.body || {};
      let targetDraftId =
        typeof body.draftId === 'string' && body.draftId.trim()
          ? body.draftId.trim()
          : undefined;

      // If full composer payload is supplied alongside or without draftId, upsert the draft first
      if (body.draft && typeof body.draft === 'object') {
        const d = body.draft;
        const platforms: PlatformId[] = Array.isArray(d.platforms)
          ? d.platforms.filter(
              (p: unknown): p is PlatformId =>
                p === 'instagram' || p === 'facebook'
            )
          : [];
        const saved = await dbRepository.upsertDraft(wks.id, {
          id: targetDraftId || (typeof d.id === 'string' ? d.id : undefined),
          title: typeof d.title === 'string' ? d.title : '',
          internalNotes:
            typeof d.internalNotes === 'string' ? d.internalNotes : '',
          caption: typeof d.caption === 'string' ? d.caption : '',
          firstComment:
            typeof d.firstComment === 'string' ? d.firstComment : '',
          platforms,
          publishMode:
            d.publishMode === 'scheduled' ? 'scheduled' : 'immediate',
          scheduledDate:
            typeof d.scheduledDate === 'string' ? d.scheduledDate : '',
          scheduledTime:
            typeof d.scheduledTime === 'string' ? d.scheduledTime : '',
          mediaMeta: d.mediaMeta
            ? {
                mediaStorageId: d.mediaMeta.mediaStorageId || null,
                kind: d.mediaMeta.kind === 'image' ? 'image' : 'video',
                name: String(d.mediaMeta.name || 'media_file'),
                type: String(d.mediaMeta.type || 'video/mp4'),
                sizeBytes: Number(d.mediaMeta.sizeBytes || 0),
                storageUrl: String(d.mediaMeta.storageUrl || ''),
                publicId: String(d.mediaMeta.publicId || ''),
                provider:
                  d.mediaMeta.provider === 'cloudinary'
                    ? 'cloudinary'
                    : 'local_dev_fallback',
                isPermanentCloud: Boolean(d.mediaMeta.isPermanentCloud),
                durationSeconds:
                  typeof d.mediaMeta.durationSeconds === 'number'
                    ? d.mediaMeta.durationSeconds
                    : null,
                width:
                  typeof d.mediaMeta.width === 'number'
                    ? d.mediaMeta.width
                    : null,
                height:
                  typeof d.mediaMeta.height === 'number'
                    ? d.mediaMeta.height
                    : null,
              }
            : null,
        });
        targetDraftId = saved.id;
      }

      if (!targetDraftId) {
        return res.status(400).json({
          success: false,
          errorCode: 'MISSING_DRAFT_ID',
          error: 'A valid draftId or post payload is required to publish.',
        });
      }

      const result = await publishingService.submitPublishingRequest({
        workspaceId: wks.id,
        draftId: targetDraftId,
      });

      const [allDrafts, allJobs, activities, notifications] = await Promise.all([
        dbRepository.listDrafts(wks.id),
        dbRepository.listPublishingJobs(wks.id),
        dbRepository.listActivities(wks.id),
        dbRepository.listNotifications(wks.id),
      ]);

      return res.status(200).json({
        success: true,
        draft: result.draft,
        jobs: result.jobs,
        skippedPublishedPlatforms: result.skippedPublishedPlatforms,
        drafts: allDrafts,
        publishingJobs: allJobs,
        activities,
        notifications,
      });
    } catch (err: unknown) {
      if (
        err instanceof Error &&
        err.message.startsWith('CROSS_WORKSPACE_ACCESS_DENIED')
      ) {
        return res.status(403).json({
          success: false,
          errorCode: 'CROSS_WORKSPACE_ACCESS_DENIED',
          error:
            'You do not have permission to publish a draft belonging to another workspace.',
        });
      }
      if (err instanceof PublishingError) {
        const status =
          err.errorCode === 'DRAFT_NOT_FOUND'
            ? 404
            : err.errorCode === 'DUPLICATE_ACTIVE_JOB' ||
              err.errorCode === 'ALREADY_PUBLISHED'
            ? 409
            : 400;
        return res.status(status).json({
          success: false,
          errorCode: err.errorCode,
          error: err.message,
        });
      }
      console.error('Publish submission error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to submit publishing request.',
      });
    }
  }
);

apiRouter.post(
  '/publishing/jobs/:id/retry',
  requireAuth,
  publishRateLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const job = await publishingService.retryPublishingJob({
        workspaceId: wks.id,
        jobId: req.params.id,
      });

      const [drafts, publishingJobs, activities, notifications] =
        await Promise.all([
          dbRepository.listDrafts(wks.id),
          dbRepository.listPublishingJobs(wks.id),
          dbRepository.listActivities(wks.id),
          dbRepository.listNotifications(wks.id),
        ]);

      return res.json({
        success: true,
        job,
        drafts,
        publishingJobs,
        activities,
        notifications,
      });
    } catch (err: unknown) {
      if (err instanceof PublishingError) {
        const status =
          err.errorCode === 'JOB_NOT_FOUND'
            ? 404
            : err.errorCode === 'ALREADY_PUBLISHED' ||
              err.errorCode === 'JOB_IN_PROGRESS'
            ? 409
            : 400;
        return res.status(status).json({
          success: false,
          errorCode: err.errorCode,
          error: err.message,
        });
      }
      return res.status(500).json({
        success: false,
        error: 'Failed to retry publishing job.',
      });
    }
  }
);

apiRouter.post(
  '/publishing/drafts/:draftId/retry',
  requireAuth,
  publishRateLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const result = await publishingService.retryFailedPlatformsForDraft({
        workspaceId: wks.id,
        draftId: req.params.draftId,
      });

      const [drafts, publishingJobs, activities, notifications] =
        await Promise.all([
          dbRepository.listDrafts(wks.id),
          dbRepository.listPublishingJobs(wks.id),
          dbRepository.listActivities(wks.id),
          dbRepository.listNotifications(wks.id),
        ]);

      return res.json({
        success: true,
        draft: result.draft,
        retriedJobs: result.retriedJobs,
        drafts,
        publishingJobs,
        activities,
        notifications,
      });
    } catch (err: unknown) {
      if (err instanceof PublishingError) {
        return res.status(400).json({
          success: false,
          errorCode: err.errorCode,
          error: err.message,
        });
      }
      return res.status(500).json({
        success: false,
        error: 'Failed to retry failed platforms for draft.',
      });
    }
  }
);

apiRouter.post(
  '/publishing/drafts/:draftId/cancel',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const result = await publishingService.cancelScheduledForDraft({
        workspaceId: wks.id,
        draftId: req.params.draftId,
      });

      const [drafts, publishingJobs, activities, notifications] =
        await Promise.all([
          dbRepository.listDrafts(wks.id),
          dbRepository.listPublishingJobs(wks.id),
          dbRepository.listActivities(wks.id),
          dbRepository.listNotifications(wks.id),
        ]);

      return res.json({
        success: true,
        draft: result.draft,
        cancelledCount: result.cancelledCount,
        drafts,
        publishingJobs,
        activities,
        notifications,
      });
    } catch (err: unknown) {
      if (err instanceof PublishingError) {
        return res.status(400).json({
          success: false,
          errorCode: err.errorCode,
          error: err.message,
        });
      }
      return res.status(500).json({
        success: false,
        error: 'Failed to cancel scheduled post.',
      });
    }
  }
);

apiRouter.put(
  '/publishing/drafts/:draftId/schedule',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const { scheduledDate, scheduledTime } = req.body || {};
      const result = await publishingService.updateScheduledPostTiming({
        workspaceId: wks.id,
        draftId: req.params.draftId,
        scheduledDate: String(scheduledDate || ''),
        scheduledTime: String(scheduledTime || ''),
      });

      const [drafts, publishingJobs, activities, notifications] =
        await Promise.all([
          dbRepository.listDrafts(wks.id),
          dbRepository.listPublishingJobs(wks.id),
          dbRepository.listActivities(wks.id),
          dbRepository.listNotifications(wks.id),
        ]);

      return res.json({
        success: true,
        draft: result.draft,
        updatedJobs: result.updatedJobs,
        drafts,
        publishingJobs,
        activities,
        notifications,
      });
    } catch (err: unknown) {
      if (err instanceof PublishingError) {
        return res.status(400).json({
          success: false,
          errorCode: err.errorCode,
          error: err.message,
        });
      }
      return res.status(500).json({
        success: false,
        error: 'Failed to update scheduled publication time.',
      });
    }
  }
);

// ============================================================================
// 8. Caption Templates Endpoints (Protected)
// ============================================================================
apiRouter.get(
  '/templates',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const templates = await dbRepository.listCaptionTemplates(
        req.workspace!.id
      );
      return res.json({
        success: true,
        templates,
      });
    } catch (err) {
      console.error('List caption templates failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to load caption templates.',
      });
    }
  }
);

apiRouter.post(
  '/templates',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const body = req.body || {};
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const category =
        typeof body.category === 'string' && body.category.trim()
          ? body.category.trim()
          : 'General';
      const caption = typeof body.caption === 'string' ? body.caption : '';
      const firstComment =
        typeof body.firstComment === 'string' ? body.firstComment : '';
      const platformScope: TemplatePlatformScope =
        body.platformScope === 'instagram' || body.platformScope === 'facebook'
          ? body.platformScope
          : 'both';
      const instagramCaptionOverride =
        typeof body.instagramCaptionOverride === 'string'
          ? body.instagramCaptionOverride
          : '';
      const facebookCaptionOverride =
        typeof body.facebookCaptionOverride === 'string'
          ? body.facebookCaptionOverride
          : '';

      if (!title) {
        return res.status(400).json({
          success: false,
          error: 'Template title is required.',
        });
      }
      if (title.length > 80) {
        return res.status(400).json({
          success: false,
          error: 'Template title cannot exceed 80 characters.',
        });
      }
      if (!caption.trim() && !instagramCaptionOverride.trim() && !facebookCaptionOverride.trim()) {
        return res.status(400).json({
          success: false,
          error: 'Template caption content is required.',
        });
      }
      if (
        caption.length > 2200 ||
        instagramCaptionOverride.length > 2200 ||
        facebookCaptionOverride.length > 2200
      ) {
        return res.status(400).json({
          success: false,
          error: 'Template caption cannot exceed 2,200 characters.',
        });
      }
      if (firstComment.length > 2200) {
        return res.status(400).json({
          success: false,
          error: 'Template first comment cannot exceed 2,200 characters.',
        });
      }

      const template = await dbRepository.createCaptionTemplate(wks.id, {
        title,
        category,
        caption,
        firstComment,
        platformScope,
        instagramCaptionOverride,
        facebookCaptionOverride,
      });

      const activity = await dbRepository.appendActivity(
        wks.id,
        'Created caption template',
        `${template.title} · ${template.category}`,
        'template_created'
      );

      const captionTemplates = await dbRepository.listCaptionTemplates(wks.id);

      return res.status(201).json({
        success: true,
        template,
        captionTemplates,
        activity,
      });
    } catch (err) {
      console.error('Create caption template failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to create caption template.',
      });
    }
  }
);

apiRouter.put(
  '/templates/:id',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const body = req.body || {};
      const title =
        typeof body.title === 'string' ? body.title.trim() : undefined;
      const category =
        typeof body.category === 'string' ? body.category.trim() : undefined;
      const caption =
        typeof body.caption === 'string' ? body.caption : undefined;
      const firstComment =
        typeof body.firstComment === 'string' ? body.firstComment : undefined;
      const platformScope: TemplatePlatformScope | undefined =
        body.platformScope === 'instagram' ||
        body.platformScope === 'facebook' ||
        body.platformScope === 'both'
          ? body.platformScope
          : undefined;
      const instagramCaptionOverride =
        typeof body.instagramCaptionOverride === 'string'
          ? body.instagramCaptionOverride
          : undefined;
      const facebookCaptionOverride =
        typeof body.facebookCaptionOverride === 'string'
          ? body.facebookCaptionOverride
          : undefined;

      if (title !== undefined && (!title || title.length > 80)) {
        return res.status(400).json({
          success: false,
          error: 'Template title must be between 1 and 80 characters.',
        });
      }
      if (
        (caption !== undefined && caption.length > 2200) ||
        (instagramCaptionOverride !== undefined &&
          instagramCaptionOverride.length > 2200) ||
        (facebookCaptionOverride !== undefined &&
          facebookCaptionOverride.length > 2200)
      ) {
        return res.status(400).json({
          success: false,
          error: 'Template caption cannot exceed 2,200 characters.',
        });
      }
      if (firstComment !== undefined && firstComment.length > 2200) {
        return res.status(400).json({
          success: false,
          error: 'Template first comment cannot exceed 2,200 characters.',
        });
      }

      const updated = await dbRepository.updateCaptionTemplate(
        req.params.id,
        wks.id,
        {
          title,
          category,
          caption,
          firstComment,
          platformScope,
          instagramCaptionOverride,
          facebookCaptionOverride,
        }
      );

      if (!updated) {
        return res.status(404).json({
          success: false,
          error: 'Caption template not found.',
        });
      }

      const activity = await dbRepository.appendActivity(
        wks.id,
        'Updated caption template',
        `${updated.title} · ${updated.category}`,
        'template_updated'
      );

      const captionTemplates = await dbRepository.listCaptionTemplates(wks.id);

      return res.json({
        success: true,
        template: updated,
        captionTemplates,
        activity,
      });
    } catch (err) {
      console.error('Update caption template failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to update caption template.',
      });
    }
  }
);

apiRouter.delete(
  '/templates/:id',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const wks = req.workspace!;
      const existing = await dbRepository.getCaptionTemplateById(
        req.params.id,
        wks.id
      );
      const deleted = await dbRepository.deleteCaptionTemplate(
        req.params.id,
        wks.id
      );
      if (!deleted) {
        return res.status(404).json({
          success: false,
          error: 'Caption template not found.',
        });
      }

      const activity = await dbRepository.appendActivity(
        wks.id,
        'Deleted caption template',
        existing?.title || 'Template removed',
        'template_deleted'
      );

      const captionTemplates = await dbRepository.listCaptionTemplates(wks.id);

      return res.json({
        success: true,
        captionTemplates,
        activity,
      });
    } catch (err) {
      console.error('Delete caption template failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to delete caption template.',
      });
    }
  }
);

// ============================================================================
// 9. Persistent Workspace Notifications Endpoints (Protected)
// ============================================================================
apiRouter.get(
  '/notifications',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const notifications = await dbRepository.listNotifications(
        req.workspace!.id
      );
      const unreadCount = notifications.filter((n) => !n.isRead).length;
      return res.json({
        success: true,
        notifications,
        unreadCount,
      });
    } catch (err) {
      console.error('List notifications failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to load workspace notifications.',
      });
    }
  }
);

apiRouter.put(
  '/notifications/:id/read',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const updated = await dbRepository.markNotificationRead(
        req.params.id,
        req.workspace!.id
      );
      if (!updated) {
        return res.status(404).json({
          success: false,
          error: 'Notification not found.',
        });
      }
      const notifications = await dbRepository.listNotifications(
        req.workspace!.id
      );
      return res.json({ success: true, notifications });
    } catch (err) {
      console.error('Mark notification read failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to update notification.',
      });
    }
  }
);

apiRouter.post(
  '/notifications/read-all',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      await dbRepository.markAllNotificationsRead(req.workspace!.id);
      const notifications = await dbRepository.listNotifications(
        req.workspace!.id
      );
      return res.json({ success: true, notifications });
    } catch (err) {
      console.error('Mark all notifications read failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to mark notifications as read.',
      });
    }
  }
);

apiRouter.delete(
  '/notifications/:id',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const deleted = await dbRepository.deleteNotification(
        req.params.id,
        req.workspace!.id
      );
      if (!deleted) {
        return res.status(404).json({
          success: false,
          error: 'Notification not found.',
        });
      }
      const notifications = await dbRepository.listNotifications(
        req.workspace!.id
      );
      return res.json({ success: true, notifications });
    } catch (err) {
      console.error('Delete notification failed:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to delete notification.',
      });
    }
  }
);
