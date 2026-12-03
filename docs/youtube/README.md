# YouTube Shorts Integration

End-to-end Shorts workflow for Creator's Maker Studio: Google OAuth channel
connect, resumable Shorts uploads with pause/resume/retry/cancel, publishing
history, manual processing-status checks, metadata + thumbnail management, and
real YouTube Analytics reports — all isolated from Meta and existing uploads.

## Freeze guarantee (absolute)

`freeze-baseline.txt` pins the SHA-256 of 27 protected files (Meta OAuth,
token lifecycle, publishing, storage, scheduler wiring, auth/CSRF, schema,
env contracts, ConnectedPlatforms UI) at `f87bb98` (origin/main). The final
diff contains **zero changes** to those paths. The YouTube backend ships as
new files only; production wiring is a documented one-line owner mount
(`SETUP.md`) because `server.ts` itself is frozen.

## File map

| Area | Files |
|---|---|
| Config | `server/config/youtubeEnv.ts` (YOUTUBE_* only, fail-closed) |
| Schema | `server/db/youtubeSchema.ts`, `server/db/youtubeRepository.ts`, `server/db/migrateYoutube.ts` |
| OAuth | `server/services/youtubeOAuthService.ts`, `server/services/youtubeAccountAccess.ts` |
| Uploads | `server/services/youtubeUploadService.ts` (resumable protocol) |
| Analytics | `server/services/youtubeAnalyticsService.ts` (cached reports) |
| Routes | `server/routes/youtubeRouter.ts` (factory-injectable for tests) |
| Mount | `server/youtubePreload.ts` (production `--import` integration), `server/youtubeMount.ts`, `server/youtubeApp.ts` (standalone dev/test server) |
| Shared spec | `shared/youtubeShorts.ts` (validation used by server + client) |
| Frontend | `src/types/youtube.ts`, `src/utils/youtubeUploadClient.ts`, `src/components/YoutubeShortsView.tsx`, `ShortsComposer.tsx`, `YoutubeUploadsPanel.tsx`, `YoutubeAnalyticsPanel.tsx` |
| Tests | `server/tests/youtube{Shorts,OAuth,UploadProtocol,Accounts,Analytics,Repository,Router,Production}.test.ts` + `youtubeTestUtils.ts` |
| Shell wiring (additive) | `src/App.tsx`, `src/components/Sidebar.tsx`, `TopBar.tsx`, `src/hooks/useHashRoute.ts`, `vite.config.ts` (dev proxy), `package.json` (scripts) |

## Docs

- `PHASE1-discovery.md` — repo + API discovery, freeze baseline record.
- `PHASE2-architecture.md` — decisions, data flow, threat model.
- `SETUP.md` — Google Cloud + env + migration + production mount + rollback.
- `REPORT.md` — final evidence report (sections A–K) with one classification.
- `freeze-baseline.txt` — protected-file SHA-256 baseline.

## Quick commands

```bash
npm run dev:youtube            # standalone YouTube API on :3002
npm run db:migrate:youtube     # apply isolated youtube_* schema
npm run test:youtube           # 7 YouTube suites (mocked, no network/DB)
npm test                       # all 14 suites (7 pre-existing + 7 YouTube)
```
