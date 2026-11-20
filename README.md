# Creator's Maker (CM Studio)

Creator's Maker (**CM Studio**) is a full-stack creator publishing studio built with **React + Vite + Tailwind CSS**, **Node.js + Express + TypeScript**, **Neon PostgreSQL**, **Cloudinary**, and the **Official Meta Graph API & OAuth 2.0** for publishing and scheduling videos and images to **Instagram Creator/Business Accounts** and **Facebook Pages**.

---

## Target Production Architecture

| Layer | Recommended Service | Role |
|---|---|---|
| **Frontend SPA** | **Vercel** | Serves the compiled React + Vite static bundle with CDN caching and SPA routing (`vercel.json`). |
| **Backend API & Scheduler** | **Render Web Service** (optional Background Worker) | Long-running Express API, cookie/CSRF auth, Meta OAuth callbacks, Cloudinary signature minting, and persistent background publishing scheduler (`render.yaml`). |
| **Database** | **Neon PostgreSQL** | Persistent relational database for users, sessions, workspaces, drafts, publishing jobs, media metadata, templates, notifications, and AES-256-GCM encrypted Meta tokens. |
| **Media Storage** | **Cloudinary** | Direct signed browser uploads (`POST /api/media/cloudinary-signature` -> Cloudinary -> `POST /api/media/register`) supplying public HTTPS media URLs required by Meta Graph API. |
| **Social Integrations** | **Official Meta Graph API (`v21.0`)** | Official OAuth 2.0 + Instagram 3-step container workflow + Facebook Page `/photos` & `/videos` publishing. |

---

## Local Development Setup

### Prerequisites
- **Node.js >= 22.0.0** (Node 22 natively supports `.ts` execution via `npm start` and `AbortSignal.timeout`)
- **npm >= 10**
- Optional for local dev (required for production): Neon PostgreSQL `DATABASE_URL`, Cloudinary credentials, and Meta App credentials.

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment Variables
```bash
cp .env.example .env
```
Fill in `.env` as needed. When `DATABASE_URL` is omitted in `NODE_ENV=development`, CM Studio runs with a local file-backed PostgreSQL-compatible development store (`.data/`). In `NODE_ENV=production`, the server fails fast unless `DATABASE_URL`, `SESSION_SECRET` (>= 32 chars), `TOKEN_ENCRYPTION_KEY` (>= 32 chars), and `APP_URL` are explicitly configured.

### 3. Run Database Migrations (PostgreSQL / Neon)
```bash
# Dry-run validation (no DB writes)
npm run db:migrate:dry-run

# Apply idempotent migrations to DATABASE_URL
npm run db:migrate
```

### 4. Start Development Server
```bash
npm run dev
```
Runs Express + Vite middleware together on `http://localhost:3000`.

---

## Quality Gates & Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Local full-stack development server (`http://localhost:3000`) |
| `npm run lint` | Strict TypeScript type-check (`tsc --noEmit`) |
| `npm test` | Runs full automated test suites (`phase4.test.ts` + `productionAudit.test.ts`) |
| `npm run build` | Builds production frontend bundle (`dist/`) |
| `npm start` | Starts production Node.js server (`node server.ts`) |
| `npm run db:migrate:dry-run` | Validates `server/db/schema.sql` migration statements without writing |
| `npm run db:migrate` | Applies idempotent migrations inside a PostgreSQL transaction + advisory lock |

---

## VS Code -> GitHub -> Production Workflow

1. Open the project folder in **VS Code** (`code .`).
2. Create a local `.env` from `.env.example` (never commit `.env`).
3. Verify locally before every commit:
   ```bash
   npm run lint && npm test && npm run build
   ```
4. Commit and push to GitHub:
   ```bash
   git status
   git add .
   git commit -m "feat: <clear summary>"
   git push origin main
   ```
5. **Vercel** automatically deploys the frontend from `main`, and **Render** automatically deploys the backend API using `render.yaml` and checks `/api/ready`.
6. Run post-deploy smoke tests against `/api/health`, `/api/ready`, authentication, Cloudinary upload, and Meta OAuth (see `DEPLOYMENT.md`).

---

## Additional Documentation

- [`DEPLOYMENT.md`](./DEPLOYMENT.md) — Step-by-step Neon, Cloudinary, Render, Vercel, and Meta Developer Dashboard setup + smoke tests.
- [`SECURITY.md`](./SECURITY.md) — Authentication, CSRF, Partitioned cookies, encryption at rest, workspace isolation, and secret management.
- [`DATABASE_MIGRATIONS.md`](./DATABASE_MIGRATIONS.md) — Safe non-destructive migration strategy, advisory locks, and rollback practices.
- [`API_DOCS.md`](./API_DOCS.md) — Complete REST API reference, authentication rules, pagination, and error codes.
- [`AUDIT_REPORT.md`](./AUDIT_REPORT.md) — Complete production readiness audit findings, architecture comparison, resolved bugs, and launch blockers.
