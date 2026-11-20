# Creator's Maker (CM Studio) — Security Architecture & Hardening

## 1. Authentication & Session Security
- **Password Hashing**: `crypto.scryptSync` with per-user 16-byte random salt (`scrypt$<saltHex>$<hashHex>`).
- **Constant-Time Verification**: `crypto.timingSafeEqual` runs even when the email does not exist (against a dummy hash) to mitigate account-enumeration timing side-channels.
- **Session Storage**: Opaque 32-byte random tokens stored in PostgreSQL as SHA-256 hashes (`sessions.token_hash`). Raw tokens are never written to the database or logs.
- **Cookie Flags**:
  - `HttpOnly: true` (prevents XSS JavaScript cookie exfiltration)
  - `Secure: true` on HTTPS requests
  - `SameSite: 'none'` + `Partitioned: true` (CHIPS) on HTTPS cross-site deployments (`Vercel` <-> `Render`); `SameSite: 'lax'` on local HTTP dev
  - `Max-Age`: 7 days, invalidated server-side on `/api/auth/logout`

## 2. CSRF & CORS Protection
- **Signed Double-Submit CSRF Token**: `cm_studio_csrf` cookie signed with HMAC-SHA256 using `SESSION_SECRET`, matched in constant time against `X-CSRF-Token` header on every state-changing `/api/*` request (`POST`, `PUT`, `PATCH`, `DELETE`), including `/api/auth/register`, `/api/auth/login`, and `/api/auth/logout`.
- **Exact Trusted Origin Validation**: No wildcard `*` origins. Requests with `Origin` or `Referer` must match an exact configured origin (`APP_URL`, `FRONTEND_URL`, `ALLOWED_ORIGINS`, or request host).
- **OAuth State CSRF Protection**: `oauth_states` stores one-time 24-byte random tokens with 10-minute expiration, atomically consumed on callback.
- **OAuth Popup `postMessage` Origin Locking**: Callback HTML sends `window.opener.postMessage(payload, exactFrontendOrigin)` (never `'*'`), and `ConnectedPlatformsView.tsx` verifies `event.origin` against the exact frontend and backend origins.

## 3. Token Encryption at Rest & Secret Isolation
- **AES-256-GCM Encryption**: All Meta User Access Tokens and Page Access Tokens are encrypted with AES-256-GCM (random 12-byte IV + 16-byte auth tag) derived via SHA-256 from `TOKEN_ENCRYPTION_KEY`.
- **No Frontend Secret Exposure**: `META_APP_SECRET`, `CLOUDINARY_API_SECRET`, `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY`, and `DATABASE_URL` exist strictly on the backend. Frontend build only embeds `VITE_API_BASE_URL`.
- **Production Fail-Fast**: In `NODE_ENV=production`, `validateProductionConfig()` refuses to start the server if `DATABASE_URL`, strong `SESSION_SECRET` (>= 32 chars), strong `TOKEN_ENCRYPTION_KEY` (>= 32 chars), or valid `APP_URL` are missing.
- **Log Redaction**: `redactSensitiveText()` strips `access_token`, `fb_exchange_token`, `client_secret`, `api_secret`, `session_token`, `cookie`, and `Bearer` headers before logging.

## 4. Multi-Tenant Workspace Isolation & IDOR Prevention
- Every workspace query scopes strictly by `workspace_id = req.workspace.id` derived from the authenticated session (`req.user.id`).
- `getWorkspaceBundleForUser(userId)` returns `null` if the user/workspace is missing (never falls back to another user's workspace).
- `GET /api/media/raw/:filename` enforces `requireAuth` + workspace ownership lookup in `media_storage_records` and returns `404` for assets belonging to other workspaces.
- Direct Cloudinary uploads enforce workspace-scoped folders (`cm_studio_media/<workspaceId>/...`), and `POST /api/media/register` verifies both the exact Cloudinary cloud host (`https://res.cloudinary.com/<cloudName>/...`) and the caller's workspace folder prefix.

## 5. Transport, Proxy & Rate Limiting Controls
- **Bounded Proxy Trust**: `app.set('trust proxy', TRUST_PROXY_HOPS)` (default `1`) prevents `X-Forwarded-For` IP spoofing.
- **Rate Limiting**: Dedicated sliding-window rate limiters on auth (`/api/auth/*`), OAuth (`/api/oauth/meta/*`), media upload/signing (`/api/media/*`), and publishing (`/api/publishing/*`) keyed by `req.ip`.
- **Security Headers**: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` (on Vercel), `Referrer-Policy: strict-origin-when-cross-origin`, and `Strict-Transport-Security: max-age=31536000; includeSubDomains` over HTTPS.
- **TLS Verification**: PostgreSQL TLS verifies certificates by default (`PGSSLREJECTUNAUTHORIZED !== 'false'`).

## 6. Secret Rotation Guidance
- **Rotating `SESSION_SECRET`**: Invalidates existing CSRF cookies immediately; users refresh cleanly.
- **Rotating `TOKEN_ENCRYPTION_KEY`**: Existing encrypted Meta tokens in `social_accounts` will fail decryption with `TOKEN_DECRYPTION_FAILED` and prompt users to reconnect via Meta OAuth unless re-encrypted in a maintenance script first.
- **Rotating `META_APP_SECRET` / `CLOUDINARY_API_SECRET`**: Update in Render and redeploy; no database migration required.
