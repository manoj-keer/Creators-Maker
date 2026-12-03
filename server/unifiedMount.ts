/**
 * Mount helper for the Unified Publisher router (standalone dev/test server).
 *
 * Production is owned by server/youtubePreload.ts (node --import), which
 * appends the same branch to the apiRouter singleton; mountUnified()
 * refuses to run when the preload flag is set, so a double mount is
 * impossible. Used only by server/youtubeApp.ts.
 *
 * Adds /api/unified/* and self-ensures the isolated unified_* tables.
 * Never touches Meta routes, the scheduler, or existing middleware.
 * Schema failures never abort boot: endpoints report honest 500s instead.
 */
import type { Express } from 'express';
import { runUnifiedMigrations } from './db/migrateUnified.ts';
import { unifiedRouter } from './routes/unifiedRouter.ts';

export function mountUnified(app: Express): void {
  if ((globalThis as Record<string, unknown>).__CM_UNIFIED_PRELOADED__) {
    console.warn(
      '[Unified] preload already mounted /api/unified; skipping duplicate mountUnified().'
    );
    return;
  }
  app.use('/api/unified', unifiedRouter);
  runUnifiedMigrations().catch((err: unknown) => {
    console.warn(
      '[Unified] schema self-ensure failed; endpoints will report errors honestly:',
      err instanceof Error ? err.message : String(err)
    );
  });
}
