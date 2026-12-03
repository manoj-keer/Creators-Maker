/**
 * Standalone YouTube API server for local dev, previews, and tests.
 *
 * Exists because server.ts is freeze-protected: production mounts the same
 * router via mountYoutube() (docs/youtube/SETUP.md), while dev/test run
 * this process on YOUTUBE_PORT (default 3002) with zero protected edits.
 *
 * Auth is shared with the main server (DB-backed sessions + HMAC CSRF via
 * the same DATABASE_URL / SESSION_SECRET env), so the Vite dev proxy can
 * route /api/youtube/* here and everything else to the main server.
 *
 * Usage: npm run dev:youtube
 */
import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { mountUnified } from './unifiedMount.ts';
import { mountYoutube } from './youtubeMount.ts';

export function createYoutubeApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(express.json({ limit: '35mb' }));
  app.use(express.urlencoded({ extended: true, limit: '35mb' }));

  app.get('/api/youtube-health', (_req: Request, res: Response) => {
    res.json({ success: true, service: 'youtube-shorts' });
  });

  mountYoutube(app);
  mountUnified(app);

  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      errorCode: 'API_ROUTE_NOT_FOUND',
      error: `API endpoint not found: ${req.method} ${req.originalUrl}`,
    });
  });

  app.use(
    '/api',
    (
      err: Error & { status?: number; statusCode?: number; type?: string },
      _req: Request,
      res: Response,
      _next: NextFunction
    ) => {
      if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) {
        return res.status(400).json({
          success: false,
          errorCode: 'INVALID_JSON',
          error: 'Malformed JSON body.',
        });
      }
      if (err.type === 'entity.too.large') {
        return res.status(413).json({
          success: false,
          errorCode: 'PAYLOAD_TOO_LARGE',
          error: 'Request body exceeds the size limit.',
        });
      }
      console.error('YouTube standalone API error:', err);
      return res.status(500).json({
        success: false,
        errorCode: 'YOUTUBE_INTERNAL_ERROR',
        error: 'YouTube request failed. Please try again.',
      });
    }
  );

  return app;
}

const invokedDirectly =
  process.argv[1] &&
  (process.argv[1].endsWith('youtubeApp.ts') ||
    process.argv[1].endsWith('youtubeApp.js'));

if (invokedDirectly) {
  const port = Number(process.env.YOUTUBE_PORT || 3002);
  createYoutubeApp().listen(port, '0.0.0.0', () => {
    console.log(`[YouTube] standalone API listening on 0.0.0.0:${port}`);
  });
}
