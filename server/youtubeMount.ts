/**
 * Production mount helper for the isolated YouTube router.
 *
 * server.ts is freeze-protected and intentionally NOT modified by this
 * feature. When the owner authorizes production wiring, the entire change
 * is (see docs/youtube/SETUP.md for the exact diff):
 *
 *   import { mountYoutube } from './server/youtubeMount.ts';
 *   ...
 *   mountYoutube(app); // <-- before the '/api' JSON 404 handler
 *
 * mountYoutube() only adds the /api/youtube/* namespace and self-ensures
 * the isolated youtube_* tables. It never touches Meta routes, the
 * scheduler, or existing middleware. Schema failures never abort boot:
 * endpoints report YOUTUBE_DB_UNAVAILABLE honestly instead.
 */
import type { Express } from 'express';
import { youtubeRouter } from './routes/youtubeRouter.ts';
import { ensureYoutubeSchema } from './db/youtubeRepository.ts';

export function mountYoutube(app: Express): void {
  if ((globalThis as Record<string, unknown>).__CM_YOUTUBE_PRELOADED__) {
    console.warn(
      '[YouTube] preload already mounted /api/youtube; skipping duplicate mountYoutube().'
    );
    return;
  }
  app.use('/api/youtube', youtubeRouter);
  ensureYoutubeSchema().catch((err: unknown) => {
    console.warn(
      '[YouTube] schema self-ensure failed; endpoints will report YOUTUBE_DB_UNAVAILABLE:',
      err instanceof Error ? err.message : String(err)
    );
  });
}
