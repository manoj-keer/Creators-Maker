/**
 * Mount helper for the isolated YouTube router (standalone dev/test server).
 *
 * Production is owned by server/youtubePreload.ts (node --import), which
 * appends the same branch + callback alias to the apiRouter singleton;
 * mountYoutube() refuses to run when the preload flag is set, so a double
 * mount is impossible. Used only by server/youtubeApp.ts.
 *
 * Adds /api/youtube/* plus the /api/oauth/youtube/callback alias and
 * self-ensures the isolated youtube_* tables. Never touches Meta routes, the
 * scheduler, or existing middleware. Schema failures never abort boot:
 * endpoints report YOUTUBE_DB_UNAVAILABLE honestly instead.
 */
import type { Express } from 'express';
import { createRateLimiter } from './middleware/rateLimit.ts';
import { ensureYoutubeSchema } from './db/youtubeRepository.ts';
import {
  youtubeOAuthCallbackHandler,
  youtubeRouter,
} from './routes/youtubeRouter.ts';

const standaloneAliasLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 25,
  keyPrefix: 'youtube-oauth',
});

export function mountYoutube(app: Express): void {
  if ((globalThis as Record<string, unknown>).__CM_YOUTUBE_PRELOADED__) {
    console.warn(
      '[YouTube] preload already mounted /api/youtube; skipping duplicate mountYoutube().'
    );
    return;
  }
  app.use('/api/youtube', youtubeRouter);
  app.get(
    '/api/oauth/youtube/callback',
    standaloneAliasLimiter,
    youtubeOAuthCallbackHandler
  );
  ensureYoutubeSchema().catch((err: unknown) => {
    console.warn(
      '[YouTube] schema self-ensure failed; endpoints will report YOUTUBE_DB_UNAVAILABLE:',
      err instanceof Error ? err.message : String(err)
    );
  });
}
