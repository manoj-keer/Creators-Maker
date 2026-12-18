import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  getConfig,
  parseExactOrigin,
  validateProductionConfig,
} from './server/config/env.ts';
import { dbRepository } from './server/db/repository.ts';
import { isHttpsRequest } from './server/middleware/auth.ts';
import {
  apiRouter,
  handleMetaOAuthCallbackHttp,
} from './server/routes/apiRouter.ts';
import {
  probeTokenEncryption,
  redactSensitiveLogText,
} from './server/services/cryptoService.ts';
import { publishingService } from './server/services/publishingService.ts';
import {
  startTokenLifecycleScheduler,
  stopTokenLifecycleScheduler,
} from './server/services/metaTokenLifecycleService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SAFE_REQUEST_ID_REGEX = /^[a-zA-Z0-9._-]{4,64}$/;

function resolveRequestId(req: Request): string {
  const incoming = req.headers['x-request-id'];
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
  if (candidate && SAFE_REQUEST_ID_REGEX.test(candidate.trim())) {
    return candidate.trim();
  }
  return crypto.randomUUID();
}

function getRequestOrigin(req: Request): string | null {
  const xfHostRaw = req.headers['x-forwarded-host'];
  const xfHost = Array.isArray(xfHostRaw) ? xfHostRaw[0] : xfHostRaw;
  const hostHeader = (xfHost || req.headers.host || '').split(',')[0].trim();
  if (!hostHeader) return null;

  if (isHttpsRequest(req)) {
    return `https://${hostHeader.toLowerCase()}`;
  }

  const xfProtoRaw = req.headers['x-forwarded-proto'];
  const xfProto = Array.isArray(xfProtoRaw) ? xfProtoRaw[0] : xfProtoRaw;
  const proto = (xfProto || req.protocol || 'http').split(',')[0].trim().toLowerCase();
  if (proto !== 'http' && proto !== 'https') return null;

  return `${proto}://${hostHeader.toLowerCase()}`;
}

function isAllowedOrigin(origin: string, req: Request): {
  allowed: boolean;
  reason: string;
} {
  const exactOrigin = parseExactOrigin(origin);
  if (!exactOrigin) {
    return { allowed: false, reason: 'invalid_origin_format' };
  }

  // 1. Exact same-origin match against the incoming deployed/proxy request host & proto
  const requestOrigin = getRequestOrigin(req);
  if (requestOrigin && exactOrigin === requestOrigin) {
    return { allowed: true, reason: 'same_origin' };
  }

  // 2. Exact configured trusted origins (APP_URL, FRONTEND_URL, ALLOWED_ORIGINS)
  const config = getConfig();
  if (config.allowedOrigins.includes(exactOrigin)) {
    return { allowed: true, reason: 'configured_allowed_origin' };
  }

  // 3. Local development loopback origins in non-production environments
  if (config.nodeEnv !== 'production') {
    try {
      const parsed = new URL(exactOrigin);
      const host = parsed.hostname.toLowerCase();
      if (host === 'localhost' || host === '127.0.0.1') {
        return { allowed: true, reason: 'local_dev_loopback' };
      }
    } catch {
      return { allowed: false, reason: 'invalid_origin_url' };
    }
  }

  return { allowed: false, reason: 'untrusted_origin' };
}

export function createExpressApp() {
  const app = express();
  const initialConfig = getConfig();

  app.disable('x-powered-by');
  app.set('trust proxy', initialConfig.trustProxyHops);

  // Request correlation ID, structured timing logs, security headers, and strict CORS/Origin policy
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = resolveRequestId(req);
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const https = isHttpsRequest(req);
    res.locals.isHttps = https;

    if (req.path.startsWith('/api')) {
      const startedAt = Date.now();
      res.on('finish', () => {
        if (
          process.env.NODE_ENV !== 'test' &&
          req.path !== '/api/health' &&
          req.path !== '/api/ready'
        ) {
          const durationMs = Date.now() - startedAt;
          if (res.statusCode >= 400 || req.method === 'OPTIONS') {
            console.warn(
              JSON.stringify({
                level:
                  res.statusCode >= 500
                    ? 'error'
                    : res.statusCode >= 400
                      ? 'warn'
                      : 'info',
                event: 'api_request',
                requestId,
                method: req.method,
                path: req.path,
                origin: req.headers.origin || null,
                preflight: req.method === 'OPTIONS',
                status: res.statusCode,
                durationMs,
              })
            );
          }
        }
      });
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=()'
    );
    if (https) {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains'
      );
    }

    const isStateChangingApi =
      req.path.startsWith('/api') &&
      (req.method === 'POST' ||
        req.method === 'PUT' ||
        req.method === 'PATCH' ||
        req.method === 'DELETE');

    const origin = req.headers.origin;
    if (origin) {
      const originCheck = isAllowedOrigin(origin, req);
      if (originCheck.allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
      } else if (isStateChangingApi) {
        console.warn(
          '[CSRF] Blocked state-changing request due to untrusted Origin',
          {
            requestId,
            method: req.method,
            path: req.path,
            origin,
            requestOrigin: getRequestOrigin(req),
            reason: originCheck.reason,
          }
        );
        res.status(403).json({
          success: false,
          requestId,
          errorCode: 'CSRF_ORIGIN_MISMATCH',
          error: 'Cross-origin state-changing request blocked by CSRF policy.',
        });
        return;
      }
    } else if (isStateChangingApi && req.headers.referer) {
      try {
        const refererOrigin = new URL(req.headers.referer).origin;
        const refererCheck = isAllowedOrigin(refererOrigin, req);
        if (!refererCheck.allowed) {
          console.warn(
            '[CSRF] Blocked state-changing request due to untrusted Referer',
            {
              requestId,
              method: req.method,
              path: req.path,
              refererOrigin,
              requestOrigin: getRequestOrigin(req),
              reason: refererCheck.reason,
            }
          );
          res.status(403).json({
            success: false,
            requestId,
            errorCode: 'CSRF_ORIGIN_MISMATCH',
            error: 'Cross-origin state-changing request blocked by CSRF policy.',
          });
          return;
        }
      } catch {
        res.status(403).json({
          success: false,
          requestId,
          errorCode: 'CSRF_ORIGIN_MISMATCH',
          error: 'Cross-origin state-changing request blocked by CSRF policy.',
        });
        return;
      }
    }

    res.setHeader(
      'Access-Control-Allow-Methods',
      'GET,POST,PUT,PATCH,DELETE,OPTIONS'
    );
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Studio-Session, X-CSRF-Token, X-Requested-With, X-Request-Id'
    );
    res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '35mb' }));
  app.use(express.urlencoded({ extended: true, limit: '35mb' }));

  // Mount API routes
  app.use('/api', apiRouter);

  // Support both /api/oauth/meta/callback and /auth/callback variations
  app.get(['/auth/callback', '/auth/callback/'], handleMetaOAuthCallbackHttp);

  // Consistent JSON 404 for unknown API endpoints
  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      requestId: res.locals.requestId,
      errorCode: 'API_ROUTE_NOT_FOUND',
      error: `API endpoint not found: ${req.method} ${req.originalUrl}`,
    });
  });

  // Centralized API Error Handler (handles malformed JSON, payload limits, and redacts sensitive text)
  app.use(
    '/api',
    (
      err: Error & { status?: number; statusCode?: number; type?: string },
      _req: Request,
      res: Response,
      _next: NextFunction
    ) => {
      const requestId = res.locals.requestId;

      if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) {
        res.status(400).json({
          success: false,
          requestId,
          errorCode: 'INVALID_JSON',
          error: 'Request body contains malformed JSON.',
        });
        return;
      }

      if (err.type === 'entity.too.large' || err.status === 413) {
        res.status(413).json({
          success: false,
          requestId,
          errorCode: 'PAYLOAD_TOO_LARGE',
          error:
            'Request payload exceeds the server limit. Use signed direct Cloudinary upload for large videos.',
        });
        return;
      }

      console.error(
        JSON.stringify({
          level: 'error',
          event: 'unhandled_api_error',
          requestId,
          message: redactSensitiveLogText(err.message || 'Unknown error'),
        })
      );
      res.status(500).json({
        success: false,
        requestId,
        errorCode: 'INTERNAL_SERVER_ERROR',
        error: 'Internal server error.',
      });
    }
  );

  return app;
}

async function startServer() {
  const config = getConfig();
  const validation = validateProductionConfig(config);
  for (const warning of validation.warnings) {
    console.warn(`[Config Warning] ${warning}`);
  }
  if (!validation.valid) {
    for (const errMsg of validation.errors) {
      console.error(`[Config Error] ${errMsg}`);
    }
    throw new Error(
      `Production startup aborted due to ${validation.errors.length} invalid configuration setting(s).`
    );
  }

  // Verify the configured TOKEN_ENCRYPTION_KEY can actually encrypt/decrypt.
  // This catches a missing/invalid key at startup instead of at publish time.
  // Never logs key material.
  if (!probeTokenEncryption()) {
    console.error(
      '[Config Error] TOKEN_ENCRYPTION_KEY failed the startup encryption probe. Set a stable TOKEN_ENCRYPTION_KEY (at least 32 characters) in the backend environment and restart.'
    );
    throw new Error(
      'Startup aborted: TOKEN_ENCRYPTION_KEY failed the encryption probe. Set a stable TOKEN_ENCRYPTION_KEY in the backend environment.'
    );
  }

  // Worker-only mode (for dedicated Render Background Worker service)
  if (config.runMode === 'worker') {
    console.log(
      `Creator's Maker (CM Studio) running in worker-only mode (interval ${config.schedulerIntervalMs}ms)`
    );
    publishingService.startPublishingScheduler(config.schedulerIntervalMs);
    startTokenLifecycleScheduler();

    const shutdownWorker = async (signal: string) => {
      console.log(`Received ${signal}. Stopping publishing worker...`);
      publishingService.stopPublishingScheduler();
      stopTokenLifecycleScheduler();
      try {
        await dbRepository.closePool();
      } catch {
        // Ignore pool shutdown errors
      }
      process.exit(0);
    };
    process.on('SIGTERM', () => void shutdownWorker('SIGTERM'));
    process.on('SIGINT', () => void shutdownWorker('SIGINT'));
    return;
  }

  const app = createExpressApp();
  const httpServer = http.createServer(app);

  // Start background publishing & scheduling engine when enabled (default in 'all' mode)
  if (config.schedulerEnabled) {
    publishingService.startPublishingScheduler(config.schedulerIntervalMs);
    startTokenLifecycleScheduler();
  }

  if (config.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrDisabled ? false : { server: httpServer },
        ...(hmrDisabled ? { ws: false } : {}),
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    const indexPath = path.join(distPath, 'index.html');
    if (fs.existsSync(indexPath)) {
      app.use(
        express.static(distPath, {
          maxAge: '1d',
          index: false,
        })
      );
      app.get('*', (_req, res) => {
        res.sendFile(indexPath);
      });
    } else {
      // Dedicated API-only backend deployment (e.g., Render Web Service paired with Vercel frontend)
      app.get('/', (_req, res) => {
        res.json({
          success: true,
          service: "Creator's Maker (CM Studio) API",
          status: 'online',
          health: '/api/health',
          ready: '/api/ready',
        });
      });
    }
  }

  httpServer.listen(config.port, '0.0.0.0', () => {
    console.log(
      `Creator's Maker (CM Studio) server listening on http://0.0.0.0:${config.port} (mode=${config.runMode}, scheduler=${config.schedulerEnabled})`
    );
  });

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}. Starting graceful shutdown...`);
    publishingService.stopPublishingScheduler();
    stopTokenLifecycleScheduler();

    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });

    try {
      await dbRepository.closePool();
    } catch {
      // Ignore pool shutdown errors
    }
    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void gracefulShutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void gracefulShutdown('SIGINT');
  });
}

// Only start listening when executed directly as main entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
