# Phase 1 — Discovery + Freeze Baseline

## 1. Repository inventory (read-only)

| Subsystem | Finding | YouTube implication |
|---|---|---|
| `server.ts` (449 lines) | `createExpressApp()`; CORS/Origin CSRF gate; `express.json 35mb`; `app.use('/api', apiRouter)` at line 242; JSON 404 + error handler after | Production mount point documented (insert before the `/api` 404); file untouched |
| `server/routes/apiRouter.ts` | `requireAuth` + `requireCsrfProtection` on mutating routes; `createRateLimiter` families; Meta popup-postMessage callback convention; consistent `{success, errorCode, error}` JSON | Mirrored exactly by `youtubeRouter` |
| `server/middleware/auth.ts` | DB-backed sessions (`findValidSessionUser` + workspace bundle); HMAC double-submit CSRF (`cm_studio_csrf`); early-401 without cookie (no DB hit) | Standalone `youtubeApp` shares auth via same `DATABASE_URL`/`SESSION_SECRET`; no session changes |
| `server/services/cryptoService.ts` | AES-GCM token encryption + previous-key rotation | Reused read-only for Google tokens + session URIs + OAuth state |
| `server/db/*` | `schema.sql` 16 tables; advisory-lock migrations (`428190441`); `getPgPool`/`dbRepository` | YouTube gets own pool + own lock (`428190442`) + own tables; zero Meta DDL |
| `server/services/publishingService.ts`, `storageService.ts` | Meta upload/publish path; signed Cloudinary flow | Not imported, not modified, not wrapped |
| `src/utils/apiClient.ts` | `apiFetch` with CSRF auto-attach + retry, relative URLs by default | Used as-is by YouTube UI (chunk uploads pass `Blob` bodies through) |
| `src/types/workspace.ts` | Closed `NavSection` union (protected) | YouTube adds `AppSection = NavSection \| 'youtube-shorts'` in a new file |
| `render.yaml`, `.env.example`, `index.html` | Frozen deploy/env/shell contracts | Documented in SETUP.md instead of edited |
| `package.json` | 7-suite `npm test`, `tsx` runner, `tsc --noEmit` lint | Extended additively (scripts only) |

## 2. Official YouTube API surface (verified from Google docs)

- **Uploads**: `videos.insert` via resumable protocol; scope `youtube.upload`;
  POST `.../upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`
  with `X-Upload-Content-Length/Type` → `200 + Location` → chunked PUTs with
  `Content-Range` → `308 + Range` (incomplete) / `201` (video resource);
  status probe `Content-Range: bytes */total`; `404` = expired session;
  retry 5xx + network with exponential backoff (sample: max 10).
- **Shorts eligibility**: square/vertical video ≤ 3 min (rule since
  2024-10-15). Videos > 1 min with an active claim can be globally blocked.
- **Metadata limits**: title ≤ 100 chars, description ≤ 5000, tags total ≤
  500; `publishAt` only on never-published private videos.
- **Status/processing**: `videos.list?part=status,processingDetails,snippet`
  (cost 1); `videos.update` cost 50; `thumbnails.set` cost 50 (403 =
  channel ineligible).
- **Quota**: default 100 `videos.insert`/day + 100 `search.list`/day + 10,000
  units/day others; reset midnight Pacific. Design: no polling, cached
  analytics, metadata sync only on explicit save.
- **Analytics**: `youtubeanalytics.googleapis.com/v2/reports` with
  `ids=channel==MINE`, `dimensions=day|video`, `filters=video==…`,
  `sort=-views`; scope `yt-analytics.readonly`.

## 3. Freeze baseline record

- Commit: `f87bb98` (= `origin/main` at capture; PR #4 `a57a12b` is ancestor).
- Method: `sha256sum` over 27 protected files → `freeze-baseline.txt`.
- Verification (repeated pre-delivery): `sha256sum -c` 27/27 OK +
  `git diff` on protected paths = 0 lines.
- Rule applied throughout: any feature requiring a protected edit would
  stop + report (none did — the one-line production mount is an owner step).
