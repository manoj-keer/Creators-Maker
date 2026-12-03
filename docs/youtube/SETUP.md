# YouTube Shorts — Setup, Mount, Rollback

## 1. Google Cloud Console (owner, ~15 min)

1. Create/select a project at `console.cloud.google.com` → enable **YouTube
   Data API v3** and **YouTube Analytics API**.
2. **OAuth consent screen** → External (or Internal for Workspace):
   add scopes `…/auth/youtube.upload`, `…/auth/youtube.readonly`,
   `…/auth/yt-analytics.readonly`. Note: Google shows these as sensitive/
   restricted — upload scope requires verification for public users; for
   staging, add test users instead.
3. **Credentials** → Create OAuth client ID → **Web application**:
   - Authorized redirect URI (staging): `https://<staging-host>/api/youtube/auth/callback`
   - Authorized redirect URI (prod): `https://<prod-host>/api/youtube/auth/callback`
   - Local dev (standalone): `http://localhost:3002/api/youtube/auth/callback`
     (each redirect URI must be registered exactly).
4. Copy the client ID + secret into server env (never into the repo or the
   frontend).

## 2. Server environment (names only — values stay in the host)

```
YOUTUBE_CLIENT_ID=....apps.googleusercontent.com
YOUTUBE_CLIENT_SECRET=............
YOUTUBE_REDIRECT_URI=https://<host>/api/youtube/auth/callback
```

- Render: service → Environment → add the three vars → redeploy (no
  `render.yaml` change needed; it is frozen and passes env through).
- Missing vars never crash boot: `/api/youtube/status` reports
  `configured:false` + missing names, and the UI shows a setup notice.

## 3. Database migration (idempotent, isolated)

```bash
npm run db:migrate:dry-run   # validates Meta schema.sql, then YouTube DDL (no DB writes)
npm run db:migrate           # applies Meta migrations FIRST, then YouTube (same command)
```

- `db:migrate` is chained in `package.json` (Meta first, YouTube second);
  the Meta step and its file are untouched — ordering is proven by the dry-run
  output and by the chain stopping at the Meta step when `DATABASE_URL` is unset.
- YouTube uses its own advisory lock `428190442`; never touches `schema.sql`.
- Requires the existing `DATABASE_URL` (+ `TOKEN_ENCRYPTION_KEY`, already
  used for Meta tokens — same rotation semantics apply).
- Belt-and-braces: the production boot also self-ensures the `youtube_*`
  tables (warn-only, never blocks boot).

## 4. Production mount (integrated — no manual step)

`server.ts` is freeze-protected and intentionally unedited. Integration rides
the existing production entrypoint instead:

- `npm start` = `node --import ./server/youtubePreload.ts server.ts`
  (Render's `startCommand` is `npm start`, so deploys pick this up with no
  dashboard or blueprint change).
- The preload runs before `server.ts`, validates the integration surface
  (fail-LOUD on drift), and appends the isolated `/youtube` branch to the
  exported `apiRouter` singleton — after all 46 pre-existing layers, so Meta
  route order and precedence are byte-identical.
- Boot log proves it on every deploy:
  `[YouTube preload] mounted /api/youtube branch (apiRouter layers 46 -> 47)`.
- Do NOT also call `mountYoutube(app)` in `server.ts` — the preload owns the
  production mount (`mountYoutube` now refuses a duplicate with a warning and
  exists only for the standalone dev server).

Why not a wrapper entrypoint or a `server.ts` edit: the `/api` JSON 404 is
baked into `createExpressApp`, so post-factory mounting can never work; a
wrapper would duplicate ~140 lines of Meta-critical boot logic (validation,
encryption probe, worker mode, schedulers, shutdown) — a drift risk. The
preload duplicates nothing and changes no protected bytes (see REPORT.md).

## 5. Local dev

```bash
npm run dev            # main API :3000 (tsx; YouTube via standalone below)
npm run dev:youtube    # YouTube API :3002 (standalone; shares DB sessions/CSRF)
npx vite --port 5173 --host 0.0.0.0   # frontend; proxies /api/youtube→:3002, /api→:3000
```

Notes:
- `tsx` runs `--import` modules in a separate registry, so the preload
  mechanism is production-`node`-only; `npm run dev` intentionally keeps the
  pre-existing command, and dev YouTube traffic flows through the standalone
  server + Vite proxy (verified).
- To boot the exact production composition locally:
  `node --import ./server/youtubePreload.ts server.ts --port 3999`.
- Auth is shared (DB/file sessions + HMAC CSRF via the same env), so login on
  the main app authorizes YouTube calls in every layout.

## 6. Staging verification (owner — must pass before prod)

1. Boot log shows `[YouTube preload] mounted /api/youtube branch`.
2. `GET /api/youtube/status` → `configured:true`, `dbOk:true`.
3. Connect a channel via popup → account row appears, tokens encrypted
   (ciphertext ≠ plaintext in DB).
4. Upload a ≤3 min vertical MP4 → chunks 200 → `uploaded` → Check status →
   `published`/`scheduled`; video visible on YouTube.
5. Pause/resume/cancel/retry each exercised once.
6. Analytics channel + Shorts reports load with totals.
7. Meta regression: login, drafts, Meta connect screen, publishing queue
   unchanged; `npm test` 14/14 green; freeze re-verify (§8).

## 7. Rollback (no Meta impact)

1. Standard Render rollback to the previous release (restores the old `start`
   command). Unconfigured endpoints fail closed and cost nothing, so even a
   forward-fix deploy is safe.
2. Optional DB cleanup (destroys YouTube history only):
   ```sql
   DROP TABLE IF EXISTS youtube_analytics_cache, youtube_uploads, youtube_accounts;
   ```
3. Revoke Google tokens: disconnect each channel in the UI (best-effort
   server revocation) or at `myaccount.google.com/permissions`.

## 8. Freeze re-verification (anytime)

```bash
sha256sum -c docs/youtube/freeze-baseline.txt   # must print 27 × ": OK", zero warnings
git diff f87bb98 -- <protected paths>           # must be empty (see REPORT.md §B)
```

## 9. Quota operations

- Defaults: 100 `videos.insert`/day, 10,000 other units/day, reset midnight
  PT. This integration makes **zero** background calls: uploads cost 1
  insert + 1 status lookup; metadata/thumbnail edits cost 50 each and only
  run on explicit save; analytics reports are cached (6h/1h).
- On `YOUTUBE_QUOTA_EXCEEDED` (429): wait for reset, then retry — nothing is
  lost (upload rows keep state; analytics re-fetch on demand).
- Monitor at Google Cloud Console → APIs → Quotas; request increases there
  if staging proves the need.
