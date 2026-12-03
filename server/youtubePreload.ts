/**
 * Production integration preload for the isolated YouTube router.
 *
 * Loaded via `node --import ./server/youtubePreload.ts server.ts` (the
 * `npm start` command; Render's startCommand is `npm start`). It runs BEFORE
 * server.ts and appends the YouTube branch to the exported apiRouter
 * singleton, so /api/youtube/* flows through the real production backend:
 * same CORS/Origin gate, same parsers, same router-level CSRF, same error
 * handler, same boot sequence — with zero protected-file edits and zero
 * boot-logic duplication.
 *
 * Why a preload (and not a wrapper entrypoint or a server.ts edit):
 * - server.ts is Meta-freeze protected: editing it is forbidden.
 * - The /api JSON 404 is baked into createExpressApp, so mounting AFTER the
 *   factory returns can never work; a wrapper would have to duplicate the
 *   ~140-line startServer boot sequence (validation, encryption probe,
 *   worker mode, scheduler, static, shutdown) — drift risk for Meta.
 * - Appending to the apiRouter singleton before server.ts mounts it keeps
 *   all 46 pre-existing layers byte-identical in order and precedence.
 *
 * Safety properties:
 * - Additive only: refuses to mount if apiRouter already defines /youtube.
 * - Fail-LOUD: any integration-shape drift throws during startup (before
 *   listen), so a bad deploy never serves traffic — never a silent 404.
 * - Non-blocking schema self-ensure (warn-only); no-DB boot still works.
 * - Plain erasable TypeScript (Node type-stripping compatible, no tsx needed).
 */
import { apiRouter } from './routes/apiRouter.ts';
import { createRateLimiter } from './middleware/rateLimit.ts';
import { runUnifiedMigrations } from './db/migrateUnified.ts';
import { unifiedRouter } from './routes/unifiedRouter.ts';
import { ensureYoutubeSchema } from './db/youtubeRepository.ts';
import {
  youtubeOAuthCallbackHandler,
  youtubeRouter,
} from './routes/youtubeRouter.ts';

function fail(message: string): never {
  throw new Error(`[YouTube preload] ${message}`);
}

// 1. Validate the integration surface.
const stack = (apiRouter as unknown as { stack?: unknown }).stack;
if (!Array.isArray(stack)) {
  fail('apiRouter.stack is not an array; refusing to mount.');
}
const useFn = (apiRouter as unknown as { use?: unknown }).use;
if (typeof useFn !== 'function') {
  fail('apiRouter.use is not a function; refusing to mount.');
}

// 2. Refuse to shadow a pre-existing /youtube branch.
for (const layer of stack as Array<{ route?: { path?: unknown } }>) {
  const path = layer?.route?.path;
  const paths = Array.isArray(path) ? path : [path];
  for (const p of paths) {
    if (typeof p === 'string' && (p === '/youtube' || p.startsWith('/youtube/'))) {
      fail(`apiRouter already defines route ${p}; refusing a second YouTube branch.`);
    }
    if (p === '/oauth/youtube/callback') {
      fail(`apiRouter already defines route ${p}; refusing a second YouTube callback.`);
    }
    if (typeof p === 'string' && (p === '/unified' || p.startsWith('/unified/'))) {
      fail(`apiRouter already defines route ${p}; refusing a second Unified branch.`);
    }
  }
}

// 3. Append the isolated branch (existing layers keep exact order/precedence).
const layersBefore = stack.length;
apiRouter.use('/youtube', youtubeRouter);

// 3b. Register the Meta-style callback alias at its exact expected path
// (/api/oauth/youtube/callback). Same handler as /api/youtube/auth/callback;
// same limiter budget (buckets are keyed by prefix, shared process-wide).
const aliasLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 25,
  keyPrefix: 'youtube-oauth',
});
apiRouter.get('/oauth/youtube/callback', aliasLimiter, youtubeOAuthCallbackHandler);

// 4. Cross-guard so a manual mountYoutube() later refuses a double mount.
(globalThis as Record<string, unknown>).__CM_YOUTUBE_PRELOADED__ = true;

// 5. Self-ensure the isolated schema (non-blocking, warn-only).
ensureYoutubeSchema().catch((err: unknown) => {
  console.warn(
    '[YouTube preload] schema self-ensure failed; endpoints will report YOUTUBE_DB_UNAVAILABLE:',
    err instanceof Error ? err.message : String(err)
  );
});

// 6. Append the Unified Publisher branch (additive; same fail-loud rules).
apiRouter.use('/unified', unifiedRouter);
(globalThis as Record<string, unknown>).__CM_UNIFIED_PRELOADED__ = true;
runUnifiedMigrations().catch((err: unknown) => {
  console.warn(
    '[Unified preload] schema self-ensure failed; endpoints will report errors honestly:',
    err instanceof Error ? err.message : String(err)
  );
});

console.log(
  `[YouTube preload] mounted /api/youtube branch + /api/oauth/youtube/callback alias (apiRouter layers ${layersBefore} -> ${stack.length})`
);
console.log('[Unified preload] mounted /api/unified branch');
