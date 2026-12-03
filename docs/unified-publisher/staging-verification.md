# Unified Publisher — Staging Neon Verification Checklist (Phase 1 schema)

The automated suites (P1–P11) run against an in-memory fake. They prove
repository logic but NOT real PostgreSQL behavior. Before any production
reliance, an operator must run this checklist against a **staging Neon
branch** (never production). All steps are non-destructive to existing
data: the migration only `CREATE`s new tables/indexes.

## 0. Preconditions

- Staging Neon branch database URL (copy of production schema).
- `DATABASE_URL` points at staging. Never at production for this checklist.
- Working tree at the Phase 1 commit or later.

## 1. Apply migration (idempotent, repeatable)

```bash
DATABASE_URL="<staging-url>" npm run db:migrate:unified:dry-run
DATABASE_URL="<staging-url>" npm run db:migrate:unified
DATABASE_URL="<staging-url>" npm run db:migrate:unified   # run twice: must succeed with no changes
```

Expected: dry-run validates version `2026_12_unified_publisher_v1`; both
applies succeed; second apply changes nothing.

## 2. Table definitions and indexes

```sql
\dt unified_*
\di idx_unified_*
\d unified_publish_groups
\d unified_platform_content
\d unified_publish_legs
```

Expected: 3 tables; indexes `idx_unified_groups_workspace`,
`idx_unified_groups_idempotency` (unique, partial `WHERE idempotency_key
IS NOT NULL`), `idx_unified_content_group`,
`idx_unified_content_workspace`, `idx_unified_legs_group`,
`idx_unified_legs_workspace`, `idx_unified_legs_due`,
`idx_unified_legs_idempotency` (unique, partial).

## 3. Foreign keys and CHECK constraints

```sql
SELECT conname, contype FROM pg_constraint
WHERE conrelid IN ('unified_publish_groups','unified_platform_content','unified_publish_legs');
-- Negative probes (each must FAIL with 23503 / 23514):
INSERT INTO unified_platform_content (id, group_id, workspace_id, platform) VALUES ('x','nope','ws','instagram');
INSERT INTO unified_publish_legs (id, group_id, workspace_id, platform, status) VALUES ('x','nope','ws','youtube','bogus');
INSERT INTO unified_publish_groups (id, workspace_id, status) VALUES ('x','ws','bogus');
```

Expected: FKs to `workspaces` / groups / `media_storage_records` present;
all three probes rejected; **no rows inserted** (verify with COUNT).

## 4. Concurrent idempotency behavior

From two `psql` sessions, simultaneously run the same group INSERT with an
identical `idempotency_key` (use the exact statement from
`createUnifiedGroup`, including `ON CONFLICT (idempotency_key) WHERE
idempotency_key IS NOT NULL DO NOTHING RETURNING *`).

Expected: exactly one session gets a row; the other gets zero rows; table
holds exactly one group. Then confirm the application-level flow returns
the existing group (`created=false`) — covered logically by P6; this step
proves the PG atomicity the fake cannot.

## 5. Transaction rollback

```sql
BEGIN;
INSERT INTO unified_publish_groups (...) ...;  -- same columns as repo
INSERT INTO unified_platform_content (id, group_id, ...) VALUES ('dup','<new-id>',...);
ROLLBACK;
SELECT COUNT(*) FROM unified_publish_groups WHERE id = '<new-id>';
```

Expected: count is 0 — no partial group survives. (Application-level
sequencing is covered by P9; this proves real PG rollback.)

## 6. Workspace isolation

Insert one group as `ws-a` (via the repo or SQL), then as `ws-b` run the
exact `SELECT ... WHERE workspace_id = $1 AND id = $2` statements from
`getUnifiedGroup` / `getUnifiedGroupFull` / leg update.

Expected: zero rows returned/updated for `ws-b`. Clean up the probe rows
afterwards (`DELETE FROM unified_publish_groups WHERE workspace_id IN
('ws-a','ws-b')` cascades to content + legs — also verifies ON DELETE
CASCADE).

## 7. Cleanup + sign-off

- Delete all probe rows; confirm counts are 0.
- Record: staging branch name, migration version, operator, date, and any
  deviation from expected results.
- Do NOT point staging-tested SQL at production; production apply happens
  only via the reviewed deploy runbook.

---

# Phase 3 addendum — orchestration + routes (staging, mocked transports)

All Phase 3 suites run with stubbed platform transports; staging proves
wiring only, never live Meta/Google behavior.

## P3-0. Preconditions

- Branch deployed with Phase 3 commit; `npm test`, `tsc`, `vite build`
  green; Meta freeze 13/13 OK.
- Staging session cookie + CSRF token for an authed workspace `ws-a`;
  a second workspace `ws-b` for isolation probes.

## P3-1. Branch is live behind factory gates (no session)

- `GET /api/unified/status` → 401 (auth-first).
- `POST /api/unified` with no CSRF/session → 403 `CSRF_TOKEN_MISSING`
  (CSRF-first on mutating methods, Meta parity).
- `GET /api/unified/a/b/c` (authed) → 404 `UNIFIED_ROUTE_NOT_FOUND`.

## P3-2. Validate → create → history → detail (authed, ws-a)

- `POST /api/unified/validate` with a real `mediaStorageId` from the
  ws-a library → 200 `{ valid, issues }`, and `unified_publish_groups`
  count unchanged (read-only).
- `POST /api/unified` (immediate, IG-only to avoid YT quota) →
  201; `GET /api/unified/<id>` shows the leg; `GET /api/unified`
  lists it. Expected: leg reaches Meta; group rolls up honestly.
- As `ws-b`: `GET /api/unified` omits the group and
  `GET /api/unified/<id>` → 404 (IDOR prevention).

## P3-3. Idempotent replay

- Repeat the create with the same `Idempotency-Key` header →
  200 `{ deduped: true }`, same group id, no second Meta submission
  (compare `meta_draft_id` / Meta-side post count).
- Same key with a changed title → 409 `UNIFIED_CONFLICTING_KEY`.

## P3-4. Retry / sidecars / cancel boundaries

- Retry a fully-published group → 409 `UNIFIED_NOTHING_RETRYABLE`.
- Cancel a published group → 409 `UNIFIED_NOTHING_CANCELLABLE`.
- Create a scheduled group → legs `scheduled`, no immediate publish;
  cancel it → `cancelled`. (YouTube scheduled legs intentionally wait
  for the Phase 4 worker — verify `youtube_upload_id IS NULL`.)

## P3-5. Cleanup + sign-off

- Cancel/delete probe groups; confirm Meta test posts removed if the
  staging Meta app points at a test Page.
- Record operator, date, and any deviation. Live-publish behavior
  remains staging-gated; mocked suites prove orchestration only.
