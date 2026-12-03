# Phase 2 — Architecture

## 1. Module boundaries

```
Browser ── /api/youtube/* ──► youtubeRouter ─┬─ youtubeOAuthService ──► Google OAuth2
 (relative URLs)              (auth+CSRF+      ├─ youtubeAccountAccess ─► refresh + persist
  Vite proxy (dev):            rate-limit)     ├─ youtubeUploadService ─► Data API v3 / upload
  :5173 → :3002 (yt)           │               └─ youtubeAnalyticsService ► Analytics API v2
        → :3000 (main)         ▼
                    youtubeRepository ──► youtube_* tables (own pg pool)
```

- **Zero shared writes**: Meta services, `apiRouter`, scheduler, storage,
  and `schema.sql` are never imported for mutation (crypto/auth/rate-limit
  imported read-only, exactly as designed).
- **Mount**: production = `mountYoutube(app)` before the `/api` 404
  (owner-applied, see SETUP.md); dev/test/preview = standalone
  `youtubeApp.ts` on `:3002` sharing DB-backed sessions + HMAC CSRF.

## 2. Data model (isolated, idempotent DDL)

- `youtube_accounts` — one row per (workspace, channel); AES-GCM tokens,
  expiry, scopes, `connection_status`, `UNIQUE(workspace_id, channel_id)`.
- `youtube_uploads` — Shorts job + resumable state (`session_uri_encrypted`,
  `bytes_received`), metadata snapshot, `youtube_video_id`, status enum
  (`queued→uploading→uploaded→processing→scheduled/published`, plus
  `paused/failed/cancelled`); `youtube_account_id ON DELETE SET NULL` so
  disconnect preserves history; unique video index.
- `youtube_analytics_cache` — `(workspace, account, cache_key)` reports with
  `expires_at`; TTL enforced at read (channel 6h, video 1h).

## 3. Key flows

- **OAuth**: `GET /auth/url` (authed) → Google consent (offline + consent) →
  public `GET /auth/callback?code&state` → state decrypt/validate → code
  exchange → `channels.list mine=true` → encrypted upsert → popup
  `postMessage(YOUTUBE_OAUTH_RESULT)` + `#/youtube-shorts?youtube=…`
  fallback. No tokens leave the backend.
- **Upload**: `POST /uploads` validates (shared spec) → `initResumableSession`
  → row `uploading`; browser pumps 8 MiB `application/octet-stream` chunks
  with `?offset=`; server PUTs to the session URI (bounded in-request
  retries), persists `bytes_received`, handles `308/201/404`; completion
  does one quota-1 status lookup. Pause = client stops; cancel = state flag;
  retry = re-queue + byte-resume when the file is still selected.
- **Refresh/metadata/thumbnail**: explicit user actions only
  (`videos.list` cost 1, `videos.update`/`thumbnails.set` cost 50).
- **Analytics**: explicit loads only, served from cache until TTL.

## 4. Failure semantics

| Failure | Behavior |
|---|---|
| Missing `YOUTUBE_*`/DB | Fail-closed: `YOUTUBE_NOT_CONFIGURED` / `YOUTUBE_DB_UNAVAILABLE`, UI shows setup/storage notice |
| 401/invalid_grant | `YOUTUBE_AUTH_INVALID`, account marked `expired`, reconnect prompt; never retried |
| 403 quota | `YOUTUBE_QUOTA_EXCEEDED` (429), no retry; reset at midnight PT |
| 5xx/network (Google) | Retriable with backoff (chunk: 3 in-request + client resume) |
| 404 session | Fresh session minted; client restarts at byte 0 |
| Offset skew | 409 `YOUTUBE_OFFSET_MISMATCH` with authoritative `receivedBytes` |

## 5. Threat model

- Tokens + session URIs encrypted at rest (AES-GCM, rotated keys); never in
  logs, responses, URLs, or frontend bundles (verified by scan + R5 + D9).
- OAuth state is encrypted, workspace-bound, 10-min TTL, single-use code.
- All reads/writes workspace-scoped (IDOR-tested, SQL-audited in D9).
- CSRF double-submit on all mutating routes; per-family rate limits;
  8–12 MB body caps; thumbnail MIME + 2 MB cap; analytics input allowlists.
- No scheduler, no polling, no background Google calls — quota-safe by design.
