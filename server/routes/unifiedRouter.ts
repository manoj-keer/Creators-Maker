/**
 * Unified Publisher HTTP router (Phase 3).
 *
 * Thin authenticated JSON surface over the unified orchestration service:
 * every endpoint resolves the workspace from the server session context
 * (never from client input) and delegates to the orchestration layer.
 * Mounted at /api/unified by server/unifiedMount.ts (standalone dev/test)
 * and server/youtubePreload.ts (production preload). No live-API logic
 * here — transports stay behind the orchestration dependency seam.
 */
import express, { type RequestHandler, type Response, type Router } from 'express';
import { requireAuth, type AuthenticatedRequest } from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import type { UnifiedPlatform } from '../../shared/unifiedContentModel.ts';
import {
  getUnifiedGroupFull,
  type UnifiedDbClient,
  type UnifiedGroupStatus,
} from '../db/unifiedRepository.ts';
import {
  cancelGroup,
  createAndDispatch,
  dryRunValidation,
  getHistoryPage,
  retryGroupLegs,
  retryLegSidecars,
  UnifiedOrchestrationError,
  type UnifiedCreateInput,
  type UnifiedOrchestrationDeps,
} from '../services/unifiedOrchestrationService.ts';

export interface UnifiedRouterDeps {
  udb?: UnifiedDbClient;
  orchestration?: UnifiedOrchestrationDeps;
  /**
   * Test seam only. Production always uses requireAuth; tests inject a
   * stub that sets req.workspace so handler logic is exercised without
   * a live session store.
   */
  authMiddleware?: RequestHandler;
}

const GROUP_STATUSES: UnifiedGroupStatus[] = [
  'draft',
  'publishing',
  'published',
  'partially_published',
  'scheduled',
  'failed',
  'cancelled',
];

function sendUnifiedError(res: Response, err: unknown): Response {
  if (err instanceof UnifiedOrchestrationError) {
    return res.status(err.status).json({
      success: false,
      errorCode: err.code,
      error: err.message,
      ...(err.issues ? { issues: err.issues } : {}),
      ...(err.detail !== undefined ? { detail: err.detail } : {}),
    });
  }
  console.error('Unified Publisher request failed:', err);
  return res.status(500).json({
    success: false,
    errorCode: 'UNIFIED_INTERNAL_ERROR',
    error: 'Unified Publisher request failed. Please try again.',
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function parseCreateInput(body: unknown): UnifiedCreateInput {
  const b = asRecord(body);
  const master = asRecord(b.master);
  return {
    mediaStorageId: asString(b.mediaStorageId) || '',
    master: {
      title: asString(master.title) || '',
      description: asString(master.description) || '',
      hashtags: asString(master.hashtags) || '',
      firstComment: asString(master.firstComment) || '',
    },
    platforms: Array.isArray(b.platforms) ? (b.platforms as UnifiedPlatform[]) : [],
    overrides: (b.overrides as UnifiedCreateInput['overrides']) ?? undefined,
    youtubeAccountId: asString(b.youtubeAccountId),
    thumbnailStorageId: (b.thumbnailStorageId as string | null) ?? undefined,
    publishMode: b.publishMode === 'scheduled' ? 'scheduled' : 'immediate',
    scheduledForIso: asString(b.scheduledForIso) ?? null,
    timezone: asString(b.timezone),
    idempotencyKey: asString(b.idempotencyKey),
  };
}

export function createUnifiedRouter(deps?: UnifiedRouterDeps): Router {
  const router = express.Router();
  const auth: RequestHandler = deps?.authMiddleware || requireAuth;
  const orch: UnifiedOrchestrationDeps = {
    ...deps?.orchestration,
    udb: deps?.udb || deps?.orchestration?.udb,
  };

  const unifiedApiLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 60,
    keyPrefix: 'unified-api',
  });

  function workspaceOf(req: AuthenticatedRequest): { id: string; timezone?: string } {
    const workspace = req.workspace;
    if (!workspace || !workspace.id) {
      throw new UnifiedOrchestrationError('UNIFIED_INVALID_REQUEST', 'Workspace context is required.', 401);
    }
    return { id: workspace.id, timezone: workspace.timezone };
  }

  router.get('/status', auth, (_req: AuthenticatedRequest, res: Response) => {
    return res.json({ success: true, service: 'unified-publisher' });
  });

  // Dry-run validation for the UI review step: read-only, no records.
  router.post('/validate', auth, unifiedApiLimiter, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id, timezone } = workspaceOf(req);
      const input = parseCreateInput(req.body);
      if (!input.timezone) input.timezone = timezone;
      const result = await dryRunValidation(id, input, orch);
      return res.json({ success: true, ...result });
    } catch (err) {
      return sendUnifiedError(res, err);
    }
  });

  // Create + dispatch (immediate legs publish now; scheduled legs persist).
  router.post('/', auth, unifiedApiLimiter, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id, timezone } = workspaceOf(req);
      const input = parseCreateInput(req.body);
      if (!input.timezone) input.timezone = timezone;
      const headerKey = asString(req.headers['idempotency-key']);
      if (headerKey && !input.idempotencyKey) input.idempotencyKey = headerKey;
      const result = await createAndDispatch(id, input, orch);
      return res.status(result.deduped ? 200 : 201).json({ success: true, ...result });
    } catch (err) {
      return sendUnifiedError(res, err);
    }
  });

  // Workspace-scoped history.
  router.get('/', auth, unifiedApiLimiter, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = workspaceOf(req);
      const rawStatus = asString(req.query.status);
      const status =
        rawStatus && (GROUP_STATUSES as string[]).includes(rawStatus)
          ? (rawStatus as UnifiedGroupStatus)
          : undefined;
      const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
      const offset = Math.max(Number(req.query.offset) || 0, 0);
      const result = await getHistoryPage(id, { status, limit, offset }, orch);
      return res.json({ success: true, ...result });
    } catch (err) {
      return sendUnifiedError(res, err);
    }
  });

  // Group detail (group + per-platform content + legs).
  router.get('/:groupId', auth, unifiedApiLimiter, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = workspaceOf(req);
      const full = await getUnifiedGroupFull(id, req.params.groupId as string, orch.udb);
      if (!full) {
        return res.status(404).json({
          success: false,
          errorCode: 'UNIFIED_NOT_FOUND',
          error: 'Publishing group not found.',
        });
      }
      return res.json({ success: true, ...full });
    } catch (err) {
      return sendUnifiedError(res, err);
    }
  });

  // Retry failed legs only (successful legs are never re-run).
  router.post('/:groupId/retry', auth, unifiedApiLimiter, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = workspaceOf(req);
      const b = asRecord(req.body);
      const result = await retryGroupLegs(
        id,
        req.params.groupId as string,
        {
          platforms: Array.isArray(b.platforms) ? (b.platforms as UnifiedPlatform[]) : undefined,
          youtubeAccountId: asString(b.youtubeAccountId),
        },
        orch
      );
      return res.json({ success: true, ...result });
    } catch (err) {
      return sendUnifiedError(res, err);
    }
  });

  // Sidecar-only retry (thumbnail/comment; video bytes are never touched).
  router.post('/:groupId/sidecars', auth, unifiedApiLimiter, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = workspaceOf(req);
      const b = asRecord(req.body);
      const result = await retryLegSidecars(
        id,
        req.params.groupId as string,
        {
          platform: b.platform as UnifiedPlatform,
          wantThumbnail: b.wantThumbnail === true,
          wantComment: b.wantComment === true,
          firstComment: asString(b.firstComment),
          youtubeAccountId: asString(b.youtubeAccountId),
        },
        orch
      );
      return res.json({ success: true, ...result });
    } catch (err) {
      return sendUnifiedError(res, err);
    }
  });

  // Cancel genuinely cancellable legs only.
  router.post('/:groupId/cancel', auth, unifiedApiLimiter, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = workspaceOf(req);
      const result = await cancelGroup(id, req.params.groupId as string, orch);
      return res.json({ success: true, ...result });
    } catch (err) {
      return sendUnifiedError(res, err);
    }
  });

  // Consistent JSON 404 inside the Unified namespace (mirrors /api behavior).
  router.use((_req, res: Response) => {
    res.status(404).json({
      success: false,
      errorCode: 'UNIFIED_ROUTE_NOT_FOUND',
      error: 'Unified Publisher endpoint not found.',
    });
  });

  return router;
}

/** Default live-pool instance for the preload + standalone mounts. */
export const unifiedRouter = createUnifiedRouter();
