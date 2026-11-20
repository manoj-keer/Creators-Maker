# Creator's Maker (CM Studio) — REST API Reference

Base URL:
- Local development: `http://localhost:3000/api`
- Production (Render): `https://<your-render-service>.onrender.com/api`

## Global Conventions
- **Correlation ID**: Every response includes `X-Request-Id` (echoes valid incoming `X-Request-Id` or generates a UUID).
- **Content-Type**: JSON (`application/json`), max request body size `15mb`.
- **Error Format**:
  ```json
  {
    "success": false,
    "errorCode": "MACHINE_READABLE_CODE",
    "error": "Human-readable explanation."
  }
  ```
- **CSRF Protection**: All state-changing methods (`POST`, `PUT`, `PATCH`, `DELETE`) require:
  1. Trusted `Origin` (or `Referer`) matching exact configured origins.
  2. Valid `cm_studio_csrf` cookie (fetched via `GET /api/auth/csrf`).
  3. Matching `X-CSRF-Token` request header.
- **Authentication**: Protected endpoints require a valid HTTP-only `cm_studio_session` cookie and automatically scope all reads/writes to the caller's workspace.

---

## 1. Health & Readiness
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` | Public | Detailed service health: DB status, storage provider, Meta OAuth config status, scheduler mode, uptime. |
| `GET` | `/api/ready` | Public | Lightweight readiness probe (`SELECT 1` on PostgreSQL) for Render health checks (`200` / `503`). |

---

## 2. Authentication & Session
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/api/auth/csrf` | Public | Issues/refreshes signed `cm_studio_csrf` cookie and returns `{ success, csrfToken }`. |
| `POST` | `/api/auth/bootstrap` | Public (CSRF) | Verifies existing session cookie (`200` with user or `401 UNAUTHENTICATED`). |
| `POST` | `/api/auth/register` | Public (CSRF) | Creates user + isolated workspace + default preferences in a DB transaction and sets session cookie (`201`). |
| `POST` | `/api/auth/login` | Public (CSRF) | Verifies email/password in constant time and sets HTTP-only session cookie (`200` or `401`). |
| `POST` | `/api/auth/logout` | Optional (CSRF) | Revokes session hash in DB and clears `cm_studio_session` cookie. |
| `GET` | `/api/auth/me` | Required | Returns authenticated user profile. |

---

## 3. Workspace & Preferences
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/api/workspace` | Required | Hydrates workspace settings, drafts, publishing jobs, media library, caption templates, notifications, connected accounts, and recent activities. |
| `PUT` | `/api/workspace/preferences` | Required (CSRF) | Validates and updates theme (`dark`/`light`/`system`), workspace identity, IANA timezone, default platforms, and UI toggles. |
| `POST` | `/api/workspace/reset` | Required (CSRF) | Transactionally clears workspace drafts, jobs, templates, notifications, and activities while preserving uploaded media assets. |

---

## 4. Drafts
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/api/drafts` | Required | Lists workspace drafts with attached platform jobs. Supports optional `?limit=50&offset=0`. |
| `GET` | `/api/drafts/:id` | Required | Fetches a single workspace-owned draft (`404` if missing or owned by another workspace). |
| `POST` | `/api/drafts` | Required (CSRF) | Creates or upserts a draft (validates caption & first comment <= 2,200 chars). |
| `PUT` | `/api/drafts/:id` | Required (CSRF) | Updates an existing workspace-owned draft and syncs active `scheduled` jobs. |
| `DELETE` | `/api/drafts/:id` | Required (CSRF) | Cancels pending/scheduled jobs for the draft and deletes the draft. |

---

## 5. Media Library & Cloudinary Storage
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/api/media` | Required | Lists workspace media with usage counts. Supports `?search=...&kind=video|image`. |
| `POST` | `/api/media/cloudinary-signature` | Required (CSRF) | Validates file metadata and returns a short-lived signed Cloudinary upload payload scoped to `cm_studio_media/<workspaceId>`. Never returns `apiSecret`. |
| `POST` | `/api/media/register` | Required (CSRF) | Verifies `https://res.cloudinary.com/<cloudName>/...` URL and workspace folder ownership, then records media in PostgreSQL (`201`). |
| `POST` | `/api/media/upload` | Required (CSRF) | Direct backend upload for small files (<= 8 MB) or local dev fallback. Rejects missing binary when Cloudinary/production is active. |
| `DELETE` | `/api/media/:id` | Required (CSRF) | Deletes media from Cloudinary/local storage and DB. Returns `409 MEDIA_IN_ACTIVE_PUBLISHING_JOB` if referenced by active/scheduled jobs. |
| `GET` | `/api/media/raw/:filename` | Required | Serves local dev fallback media strictly to the authenticated owning workspace (`401` unauthenticated, `404` non-owner). |

---

## 6. Official Meta OAuth (Instagram & Facebook)
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/api/oauth/meta/status` | Required | Returns Meta OAuth configuration status and public connected account DTOs (no tokens). |
| `POST` | `/api/oauth/meta/instagram/system-user/connect` | Required (CSRF) | Verifies the single Instagram Professional account using backend-only SUAT + account ID, checks token validity and publishing scopes, encrypts the token at rest, and connects the account. The browser never submits or receives the token. |
| `POST` | `/api/oauth/meta/init` | Required (CSRF) | Generates one-time OAuth state (10-min TTL) and returns the official Facebook Login for Business dialog URL (`config_id` or legacy `scope` mode); used by Facebook connection. |
| `GET` | `/api/oauth/meta/callback` | Public (OAuth State) | Validates & consumes Facebook OAuth state, exchanges code -> long-lived token, validates Page publishing scopes, discovers Pages, encrypts tokens, and responds via exact-origin `postMessage` or frontend redirect. |
| `POST` | `/api/oauth/meta/pages/select` | Required (CSRF) | Binds a selected authorized Facebook Page (requiring a valid encrypted Page access token). |
| `POST` | `/api/oauth/meta/disconnect` | Required (CSRF) | Disconnects platform and clears encrypted tokens in DB. |

---

## 7. Publishing Engine & Scheduling
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/api/publishing/jobs` | Required | Lists publishing jobs. Supports optional `?limit=50&offset=0`. |
| `GET` | `/api/publishing/jobs/:id` | Required | Returns single workspace-owned publishing job. |
| `POST` | `/api/publishing/publish` | Required (CSRF) | Validates draft/media/schedule, prevents duplicate active or already-published platform jobs, queues scheduled jobs or immediately executes jobs. |
| `POST` | `/api/publishing/jobs/:id/retry` | Required (CSRF) | Retries a single failed platform job (`409` if already published or processing). |
| `POST` | `/api/publishing/drafts/:draftId/retry` | Required (CSRF) | Retries only failed platform jobs for a draft without duplicating succeeded platforms. |
| `POST` | `/api/publishing/drafts/:draftId/cancel` | Required (CSRF) | Cancels scheduled/pending jobs and reverts draft status to `draft`. |
| `PUT` | `/api/publishing/drafts/:draftId/schedule` | Required (CSRF) | Updates scheduled date/time in workspace timezone on pending scheduled jobs. |

---

## 8. Caption Templates & Notifications
- `GET /api/templates`, `POST /api/templates`, `PUT /api/templates/:id`, `DELETE /api/templates/:id`
- `GET /api/notifications`, `PUT /api/notifications/:id/read`, `POST /api/notifications/read-all`, `DELETE /api/notifications/:id`
