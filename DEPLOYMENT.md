# Creator's Maker (CM Studio) — Production Deployment Guide

This guide covers deploying the existing **Creator's Maker (CM Studio)** application cleanly to:
- **Database**: Neon PostgreSQL
- **Media Storage**: Cloudinary
- **Backend API & Scheduler**: Render Web Service
- **Frontend SPA**: Vercel
- **Social Integrations**: Official Meta Graph API & OAuth 2.0

---

## 1. Architecture Decision: Vercel + Render vs. Vercel-Only

**Recommendation: Deploy Frontend on Vercel + Backend API & Scheduler on Render (Recommended).**

| Capability | Vercel (Frontend) + Render (Backend) | Vercel-Only (Serverless Functions) |
|---|---|---|
| Existing Express + background `setInterval` scheduler | Supported natively via `server.ts` (`RUN_MODE=all` or `web` + `worker`) | **Unsuitable** — Serverless functions freeze/terminate after response; in-process `setInterval` does not survive |
| 3-step Instagram video container polling & Facebook video uploads | Supports long-lived HTTP calls (up to 60s timeout) and scheduled retries | Risk of 10s–60s serverless timeout truncation and cold-start latency |
| Cookie/CSRF + Meta OAuth callbacks | Single stable backend origin (`https://api.yourdomain.com/api/oauth/meta/callback`) | Requires rewriting Express routes to serverless handlers + adding external QStash/Cron orchestration |
| Horizontal scaling path | `RUN_MODE=web` on Web Service + `RUN_MODE=worker` on Render Background Worker | Requires third-party queue infrastructure |

---

## 2. Step 1 — Provision Neon PostgreSQL

1. Create a Neon project and database (e.g., `neondb`).
2. Copy the **Pooled** connection string (contains `-pooler` and `?sslmode=require`).
3. Run the safe idempotent migration locally against your Neon database before first launch:
   ```bash
   DATABASE_URL="postgresql://<user>:<pass>@<host>-pooler.<region>.aws.neon.tech/neondb?sslmode=require" npm run db:migrate:dry-run
   DATABASE_URL="postgresql://<user>:<pass>@<host>-pooler.<region>.aws.neon.tech/neondb?sslmode=require" npm run db:migrate
   ```
4. Verify tables exist (`users`, `sessions`, `workspaces`, `workspace_preferences`, `drafts`, `media_storage_records`, `social_accounts`, `oauth_states`, `publishing_jobs`, `caption_templates`, `workspace_notifications`, `workspace_activities`, `schema_migrations`).

---

## 3. Step 2 — Configure Cloudinary

1. Create a Cloudinary account and obtain:
   - `CLOUDINARY_CLOUD_NAME`
   - `CLOUDINARY_API_KEY`
   - `CLOUDINARY_API_SECRET`
2. **Never** put `CLOUDINARY_API_SECRET` in Vercel or any `VITE_*` variable.
3. CM Studio uses **server-signed direct uploads**:
   - Browser calls `POST /api/media/cloudinary-signature` -> receives short-lived SHA-1 signature scoped to `cm_studio_media/<workspaceId>`.
   - Browser uploads binary directly to `https://api.cloudinary.com/v1_1/<cloud>/video|image/upload` (supports videos > 8 MB without buffering through Render).
   - Browser registers verified HTTPS URL via `POST /api/media/register`.

---

## 4. Step 3 — Deploy Backend on Render

1. Push your repository to GitHub (ensure `package-lock.json` is generated locally via `npm install --package-lock-only` and committed for deterministic builds).
2. In Render, choose **New -> Blueprint** and point to `render.yaml` (or create a Node Web Service manually):
   - **Runtime**: Node (>= 22)
   - **Build Command**: `npm ci || npm install`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/api/ready`
3. Set Render environment variables (Secret / non-synced):
   - `NODE_ENV=production`
   - `RUN_MODE=all` (switch to `web` + separate `worker` service if scaling > 1 web replica)
   - `ENABLE_PUBLISHING_SCHEDULER=true`
   - `TRUST_PROXY_HOPS=1`
   - `APP_URL=https://<your-render-service>.onrender.com` (or `https://api.yourdomain.com`)
   - `FRONTEND_URL=https://<your-vercel-app>.vercel.app` (or `https://app.yourdomain.com`)
   - `ALLOWED_ORIGINS=https://<your-vercel-app>.vercel.app` (comma-separated exact origins if using custom domain too; **never** `*`)
   - `DATABASE_URL=<Neon pooled connection string with sslmode=require>`
   - `PGSSLREJECTUNAUTHORIZED=true`
   - `SESSION_SECRET=<64-char random hex>`
   - `TOKEN_ENCRYPTION_KEY=<64-char random hex>`
   - `CLOUDINARY_CLOUD_NAME=<cloud_name>`
   - `CLOUDINARY_API_KEY=<api_key>`
   - `CLOUDINARY_API_SECRET=<api_secret>`
   - `ALLOW_LOCAL_MEDIA_FALLBACK=false`
   - `META_APP_ID=<meta_app_id>`
   - `META_APP_SECRET=<meta_app_secret>`
   - `META_GRAPH_API_VERSION=v21.0`
   - `META_REDIRECT_URI=https://<your-render-service>.onrender.com/api/oauth/meta/callback`
   - `META_FACEBOOK_CONFIG_ID=<optional Login for Business config_id>`
   - `META_INSTAGRAM_CONFIG_ID=<optional Login for Business config_id>`
   - `META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN=<SUAT generated for this Meta app; backend secret only>`
   - `META_INSTAGRAM_ACCOUNT_ID=<numeric Instagram Professional account ID assigned to the system user>`
   - `META_INSTAGRAM_OWNER_EMAIL=<email used by the one authorized CM Studio account>`

Generate strong secrets with:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

> **Note on Render Free Tier**: Free Render Web Services spin down after 15 minutes of inactivity, which pauses the in-process publishing scheduler until the next HTTP request. Use **Render Starter (Always-On)** for reliable scheduled publishing.

---

## 5. Step 4 — Deploy Frontend on Vercel

1. Import the same GitHub repository in Vercel.
2. Vercel detects `vercel.json` automatically:
   - **Framework Preset**: Vite
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
3. Configure **ONLY** public frontend environment variables in Vercel:
   - `VITE_API_BASE_URL=https://<your-render-service>.onrender.com` (no trailing slash)
4. Deploy and copy the exact production URL (e.g., `https://creators-maker.vercel.app`).
5. Ensure that exact URL is set in Render's `FRONTEND_URL` and `ALLOWED_ORIGINS`.

> **Cross-Domain Cookie Recommendation**: CM Studio sets `Secure; HttpOnly; SameSite=None; Partitioned` on HTTPS cross-site sessions so `vercel.app` -> `onrender.com` works across modern browsers. For maximum Safari/ITP compatibility in production, attach custom subdomains under the same root domain (e.g., `https://app.yourdomain.com` on Vercel and `https://api.yourdomain.com` on Render).

---

## 6. Step 5 — Meta Developer Dashboard Checklist

Before testing live Facebook Page & Instagram Creator OAuth:

1. **App Settings -> Basic**:
   - **App Domains**: Add `<your-render-service>.onrender.com` (or `api.yourdomain.com`) and `<your-vercel-app>.vercel.app` (or `app.yourdomain.com`).
   - **Privacy Policy URL** & **Data Deletion Instructions URL**: Required for Live Mode.
2. **Use Cases & Permissions**:
   - **Manage everything on your Page**: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `business_management`.
   - **Manage messaging and content on Instagram**: `instagram_basic`, `instagram_content_publish`.
3. **Facebook Login for Business -> Settings**:
   - **Client OAuth Login**: Enabled
   - **Web OAuth Login**: Enabled
   - **Enforce HTTPS**: Enabled
   - **Valid OAuth Redirect URIs**: Add **exact** match:
     `https://<your-render-service>.onrender.com/api/oauth/meta/callback`
4. **Facebook Login for Business / Instagram API with Unified Login**:
   - Create the Instagram Unified Login configuration with `System-user access token (SUAT)` and the Instagram Professional account asset.
   - Include `instagram_basic` and `instagram_content_publish` for publishing.
   - Store the generated SUAT only in Render as `META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN`; never place it in Vercel variables, browser code, Git, or chat.
   - Set `META_INSTAGRAM_ACCOUNT_ID` to the numeric Instagram Professional account ID assigned to that system user.
   - Set `META_INSTAGRAM_OWNER_EMAIL` to the email used to sign in to the one CM Studio workspace allowed to use this single-account connection.
   - The Instagram connection button uses the server-side SUAT path; Facebook continues to use its separate OAuth flow.
5. **App Roles / Live Mode**:
   - In Development Mode, only App Admins, Developers, and Testers can authorize.
   - To allow external SaaS users, complete Meta App Review for `pages_manage_posts`, `pages_read_engagement`, `pages_show_list`, `instagram_basic`, `instagram_content_publish` and switch the app to Live Mode.
6. **Instagram Eligibility**:
   - The Instagram account must be a **Professional (Creator or Business)** account and assigned as a business asset to the system user used to generate the SUAT.

---

## 7. Post-Deployment Smoke Tests

Run these checks immediately after deploying:

1. **Backend Readiness & Health**:
   ```bash
   curl -i https://<your-render-service>.onrender.com/api/ready
   curl -i https://<your-render-service>.onrender.com/api/health
   ```
   Confirm HTTP `200`, `databaseMode: "postgresql"`, `storage.cloudinaryConfigured: true`, `metaOAuth.isConfigured: true`, and `X-Request-Id` header.
2. **Authentication & CSRF**:
   - Open the Vercel frontend URL in an incognito browser.
   - Create an account, reload the page (verify session persists via cookie), sign out, and sign back in.
3. **Cloudinary Direct Upload**:
   - Upload an image and a > 10 MB MP4 video in Create Post or Media Library.
   - Verify the stored URL is `https://res.cloudinary.com/...` and persists across reload.
4. **Meta Connection Flow**:
   - Open **Connected Platforms** and click **Connect Instagram**. The backend validates the SUAT with Meta, checks the Instagram publishing scopes and account asset, and stores the token encrypted.
   - Click **Connect Facebook** separately. Its existing popup OAuth flow should continue to use `facebook.com/v21.0/dialog/oauth`, return to Render `/api/oauth/meta/callback`, and update status to **Connected** (or prompt Page Selection).
5. **Publish & Schedule**:
   - Publish an immediate test post to your test Page/Creator account and confirm permalink appears in Upload History.
   - Schedule a post 2 minutes in the future, close the browser tab, and verify the Render scheduler publishes it automatically.
