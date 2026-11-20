# Creator's Maker (CM Studio) — Complete Production Readiness & Security Audit Report

**Audit Verdict:** `READY WITH DOCUMENTED BLOCKERS`
*(All reproducible code, security, data-integrity, publishing, media, and frontend defects have been resolved and verified by automated regression tests and production builds. Final go-live requires external infrastructure provisioning and live credential verification on Vercel, Render, Neon, Cloudinary, and Meta Developer Dashboard, which cannot be executed inside this sandbox.)*

---

## 1. Architecture Evaluation: Vercel + Render vs. Vercel-Only

### Recommended Production Architecture: **Vercel (Frontend) + Render (Backend API + Scheduler) + Neon PostgreSQL + Cloudinary**
- **Why Vercel-Only is NOT suitable for the existing codebase**:
  1. `server.ts` runs an Express application with a persistent background publishing scheduler (`setInterval` polling due scheduled posts and Instagram video container transcoding retries). Vercel Serverless Functions terminate after each HTTP response and cannot host long-running background loops.
  2. Multi-step Meta Graph API publishing (Instagram Reels container creation -> status polling -> `/media_publish`, and Facebook Page `/videos` ingestion) requires predictable execution windows (up to 60s) and stateful recovery without cold-start truncation.
  3. Splitting cleanly into **Vercel (static Vite SPA)** + **Render Web Service (`npm start` via Node 22)** preserves 100% of the existing Express architecture, cookie/CSRF model, and Meta OAuth callback handling with zero serverless rewrite risk.
  4. When scaling past 1 backend replica, `RUN_MODE=web` (Web Service) + `RUN_MODE=worker` (single Render Background Worker) separates HTTP traffic from background publishing cleanly via `render.yaml`.

---

## 2. Root-Cause Explanation of Previously Observed Meta OAuth Failures

### A. 403 Error After Final Authorization (`aistudio.google.com/applet-auth-bridge`)
- **Cause**: Inside the Google AI Studio preview environment, an infrastructure proxy sits in front of the Cloud Run container and intercepts browser redirects coming back from `facebook.com` to `/api/oauth/meta/callback`, redirecting them through `aistudio.google.com/applet-auth-bridge` which returns `403`.
- **Production Resolution**: On **Render**, Express receives `GET /api/oauth/meta/callback` directly over HTTPS with no AI Studio auth bridge proxy. Ensure `META_REDIRECT_URI` matches `https://<render-domain>/api/oauth/meta/callback` verbatim in both Render env vars and Meta Developer Dashboard.

### B. `"Account Not Connected: Connect and authorize a Facebook Page in Connected Platforms before publishing."`
- **Cause**: Because the callback failed before persisting tokens (or because multiple Facebook Pages left the account in `pending_page_selection` without selecting a Page, or because a Page lacked a Page access token), `publishingService.verifyAndExtractAccountCredentials()` rightly blocked publishing with `ACCOUNT_NOT_CONNECTED` / `PAGE_SELECTION_REQUIRED`.
- **Hardening Applied**: `metaOAuthService` now explicitly validates required publishing scopes (`pages_show_list`, `pages_manage_posts` / `instagram_basic`, `instagram_content_publish`) and strictly requires a real Page access token (never substituting a User access token), surfacing clear actionable error codes (`MISSING_REQUIRED_SCOPES`, `MISSING_PAGE_ACCESS_TOKEN`).

---

## 3. Categorized Audit Findings & Resolutions (1–10)

| # | Category | Severity | File / Function | Confirmed Problem | Fix Applied & Verification |
|---|---|---|---|---|---|
| 1 | **Security / IDOR** | **CRITICAL** | `server/routes/apiRouter.ts` (`GET /api/media/raw/:filename`) | Endpoint had no `requireAuth` and no workspace ownership check — any unauthenticated caller could read local media files by filename. | Added `requireAuth` + `dbRepository.findMediaStorageRecordByLocalFilename(filename, workspaceId)` ownership check + `X-Content-Type-Options: nosniff`. Verified in `productionAudit.test.ts` Test 5 (`401` unauth, `404` other workspace, `200` owner). |
| 2 | **Security / Multi-Tenancy** | **CRITICAL** | `server/db/repository.ts` (`getWorkspaceBundleForUser`) | Missing user/workspace/preferences silently fell back to `ensureDefaultStudioAccount()` — risking cross-tenant workspace leakage if a session referenced a deleted user. | Changed to return `null` on missing records; `resolveRequestSession()` rejects the session. Verified in Test 3. |
| 3 | **Security / Config** | **HIGH** | `server/config/env.ts`, `server.ts` | Hardcoded AI Studio preview URL fallback (`ais-dev-...`); allowed `NODE_ENV=production` to boot with default weak `SESSION_SECRET`, default `TOKEN_ENCRYPTION_KEY`, and no `DATABASE_URL`. | Removed AI Studio URL fallback; added `validateProductionConfig()` fail-fast boot guard in production; added `session_token` & `cookie` to `redactSensitiveText()`. Verified in Test 1. |
| 4 | **Security / OAuth XSS & Origin** | **HIGH** | `server/routes/apiRouter.ts` (`handleMetaOAuthCallbackHttp`), `src/components/ConnectedPlatformsView.tsx` | Callback HTML used `window.opener.postMessage(payload, '*')` and fallback `window.location.href = '/'` (wrong origin on Render+Vercel). Frontend listener ignored `event.origin` and hung if popup was closed manually. | Locked `postMessage` to exact `FRONTEND_URL` origin and redirected fallback to `${FRONTEND_URL}/?oauth=...`. Added exact `event.origin` allowlist + `popup.closed` watcher + `?oauth=` query handling in frontend. Verified in Test 8. |
| 5 | **Meta OAuth Correctness** | **HIGH** | `server/services/metaOAuthService.ts` | Substituted `encryptedUserToken` when Page `access_token` was missing; fetched `/me/permissions` without enforcing required publishing scopes; no timeouts on Meta `fetch()` calls. | Enforced `REQUIRED_FACEBOOK_PUBLISHING_SCOPES` / `REQUIRED_INSTAGRAM_PUBLISHING_SCOPES`; rejected missing Page tokens (`MISSING_PAGE_ACCESS_TOKEN`); added `AbortSignal.timeout(15000)` to all Meta fetches. Verified in Test 8. |
| 6 | **Cloudinary Large Video Bug** | **HIGH** | `server/services/storageService.ts`, `server/routes/apiRouter.ts`, `CreatePostView.tsx`, `MediaLibraryView.tsx`, `App.tsx`, `apiClient.ts` | Files > 8 MB sent `base64Data: undefined`, causing backend to upload a fake text header `CM_STUDIO_MEDIA_HEADER:...` to Cloudinary (breaking Meta video ingestion). | Implemented server-signed direct browser-to-Cloudinary uploads (`POST /api/media/cloudinary-signature` -> direct `FormData` upload -> `POST /api/media/register`) scoped to `cm_studio_media/<workspaceId>`, rejected fake placeholder buffers when Cloudinary/production is active, and added `AbortSignal.timeout(30000)`. Verified in Test 6. |
| 7 | **Publishing Concurrency & Idempotency** | **HIGH** | `server/services/publishingService.ts`, `server/db/repository.ts` | `processPublishingJob()` did non-atomic read-then-write (concurrent publish/scheduler calls could double-post); Instagram `PUBLISHED` status still called `/media_publish`; `META_PERMISSION_OR_TOKEN_ERROR` marked `retryEligible: true`; no fetch timeouts. | Added atomic `claimPublishingJobForProcessing()` (`UPDATE ... WHERE status IN (...) RETURNING *`); skipped `/media_publish` when container is already `PUBLISHED`; set `META_PERMISSION_OR_TOKEN_ERROR` `retryEligible: false`; added 25s/60s `AbortSignal.timeout`. Verified in Test 9. |
| 8 | **Database Integrity & Migrations** | **HIGH** | `server/db/schema.sql`, `server/db/migrate.ts`, `server/db/repository.ts` | Destructive `DROP CONSTRAINT ... ADD CONSTRAINT` ran on every boot; concurrent `ensurePgSchema()` race; `rejectUnauthorized: false` disabled PostgreSQL TLS verification; `createUserWithWorkspace()` and `resetWorkspaceData()` lacked transactions; `getDraftById()` loaded entire workspace drafts. | Created idempotent `DO $$ IF NOT EXISTS $$` constraints, `schema_migrations`, `idx_users_email_lower`, partial job indexes, `server/db/migrate.ts` with advisory lock + `--dry-run`, singleton `pgSchemaInitPromise`, default TLS cert verification, DB transactions, and single-record queries. Verified in Test 2. |
| 9 | **API Resilience & Rate Limiting** | **MEDIUM** | `server.ts`, `server/middleware/rateLimit.ts`, `server/routes/apiRouter.ts` | `trust proxy` set to unbounded `true` and rate limiter trusted raw spoofable `X-Forwarded-For`; no `/api/ready`, no `X-Request-Id`, no HSTS, no JSON 404/400 handlers; triple `publishing_jobs` query in `/api/workspace`; missing validation on preferences/templates. | Bounded `trust proxy` to `TRUST_PROXY_HOPS` (1) and keyed rate limiter on `req.ip`; added `/api/ready`, `X-Request-Id`, HSTS on HTTPS, JSON 404/400/413 handlers, `preloadedJobs` N+1 elimination, pagination (`limit`/`offset`), and strict input validation. Verified in Tests 4 & 7. |
| 10 | **Frontend UX & Session Recovery** | **MEDIUM** | `src/utils/apiClient.ts`, `src/App.tsx`, `src/components/AuthScreen.tsx`, `src/components/SettingsView.tsx` | Mid-session `401` left user stuck in authenticated UI; `handleResetWorkspaceData` falsely cleared `mediaLibrary` UI state; `SettingsView` inputs went stale on account switch; unused dead code in `App.tsx`. | Added `SESSION_EXPIRED_EVENT` listener + `AuthScreen` banner; fixed workspace reset sync; synced `SettingsView` inputs with `useEffect`; removed dead code. Verified by `tsc --noEmit` and `vite build`. |

---

## 4. Known Non-Blocking Observations & Dependencies
- **Unused packages in `package.json`**: `@google/genai` and `motion` are currently listed in `package.json` dependencies though unused in `src/` and `server/`. They are left untouched to avoid breaking platform tooling dependencies, and Vite tree-shaking excludes them from the production frontend bundle.
- **No `package-lock.json` in workspace**: `npm audit --omit=dev` requires a lockfile (`ENOLOCK`). Before your first GitHub push, run `npm install --package-lock-only && npm audit --omit=dev` locally in VS Code and commit `package-lock.json`.
- **Scaling Note**: In-memory rate limiting (`server/middleware/rateLimit.ts`) is suitable for a single Render instance. When scaling to multiple Render web replicas, move rate-limit counters to managed Redis (e.g., Upstash/Render Key Value) and separate the scheduler onto a single `RUN_MODE=worker` service.

---

## 5. Remaining Go-Live Blockers (External Infrastructure Only)
1. Provision Neon PostgreSQL database and run `npm run db:migrate` against production `DATABASE_URL`.
2. Provision Cloudinary credentials and configure them on Render.
3. Deploy Backend on Render (`render.yaml`) and Frontend on Vercel (`vercel.json`) with exact `FRONTEND_URL`, `ALLOWED_ORIGINS`, `APP_URL`, and `VITE_API_BASE_URL`.
4. Update Meta Developer Dashboard (`App Domains`, `Valid OAuth Redirect URIs`, `Facebook Login for Business` config IDs if used) and complete Meta App Review before switching to Live Mode for external users.
5. Run the post-deploy smoke tests in `DEPLOYMENT.md` against the live production URLs.
