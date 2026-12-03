/**
 * Fakes for the Unified Publisher suites (NOT a test itself).
 *
 * createFakeUnifiedDb: in-memory UnifiedDbClient implementing the exact SQL
 * contracts of unifiedRepository (workspace-scoped reads/writes, unique
 * violation codes, group-FK emulation, BEGIN/COMMIT/ROLLBACK snapshots).
 * No PostgreSQL, no network.
 *
 * What this fake PROVES: repository logic — workspace scoping, override
 * round-trips, idempotent create-or-return flows, transaction sequencing
 * (BEGIN/COMMIT/ROLLBACK calls in the right order), and PG error-code
 * mapping. What it does NOT prove: real Neon/PostgreSQL behavior — actual
 * FK/CHECK enforcement, concurrent-transaction isolation, ON CONFLICT
 * atomicity under true parallelism, and timestamptz/array type coercion.
 * Those are covered by DDL review + `db:migrate:unified -- --dry-run` and
 * must be verified against staging Neon before production reliance.
 */
import type { UnifiedDbClient } from '../db/unifiedRepository.ts';

type Row = Record<string, unknown>;

export interface RecordedQuery {
  text: string;
  params: unknown[];
}

export interface FakeUnifiedDb extends UnifiedDbClient {
  queries: RecordedQuery[];
  groups: Map<string, Row>;
  content: Map<string, Row>;
  legs: Map<string, Row>;
}

function norm(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function pgError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function applySetClause(row: Row, text: string, params: unknown[]): void {
  const setPart = text.split(' WHERE ')[0].split(' SET ')[1] || '';
  const assignments: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of setPart) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      assignments.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) assignments.push(current);
  for (const assignment of assignments) {
    const m = /^\s*([a-z_]+)\s*=\s*(.+?)\s*$/.exec(assignment);
    if (!m) continue;
    const col = m[1];
    const rhs = m[2];
    const direct = /^\$(\d+)$/.exec(rhs);
    if (direct) {
      row[col] = params[Number(direct[1]) - 1];
      continue;
    }
    const literal = /^'(.*)'$/.exec(rhs);
    if (literal) {
      row[col] = literal[1];
      continue;
    }
    if (rhs === 'NULL') {
      row[col] = null;
      continue;
    }
    if (rhs === 'NOW()') {
      row[col] = new Date().toISOString();
      continue;
    }
    throw new Error(`FakeUnifiedDb: unsupported assignment: ${assignment.trim()}`);
  }
  row.updated_at = new Date().toISOString();
}

/** Match `col = $N AND ...` WHERE clauses against a row. */
function matchWhere(row: Row, text: string, params: unknown[]): boolean {
  const wherePart = text.split(' WHERE ')[1] || '';
  const condPart = wherePart.split(' ORDER BY ')[0].split(' LIMIT ')[0].split(' RETURNING ')[0];
  const conds = condPart.split(' AND ').map((s) => s.trim()).filter(Boolean);
  for (const cond of conds) {
    const param = /^([a-z_]+)\s*=\s*\$(\d+)$/.exec(cond);
    if (param) {
      if (row[param[1]] !== params[Number(param[2]) - 1]) return false;
      continue;
    }
    const literal = /^([a-z_]+)\s*=\s*'(.*)'$/.exec(cond);
    if (literal) {
      if (row[literal[1]] !== literal[2]) return false;
      continue;
    }
    const boolean = /^([a-z_]+)\s*=\s*(TRUE|FALSE)$/.exec(cond);
    if (boolean) {
      if ((row[boolean[1]] === true) !== (boolean[2] === 'TRUE')) return false;
      continue;
    }
    throw new Error(`FakeUnifiedDb: unsupported WHERE: ${cond}`);
  }
  return true;
}

function cloneMaps(snap: {
  groups: Map<string, Row>;
  content: Map<string, Row>;
  legs: Map<string, Row>;
}): { groups: Map<string, Row>; content: Map<string, Row>; legs: Map<string, Row> } {
  const cloneMap = (m: Map<string, Row>) =>
    new Map([...m.entries()].map(([k, v]) => [k, { ...v }]));
  return { groups: cloneMap(snap.groups), content: cloneMap(snap.content), legs: cloneMap(snap.legs) };
}

export function createFakeUnifiedDb(): FakeUnifiedDb {
  const queries: RecordedQuery[] = [];
  const state = {
    groups: new Map<string, Row>(),
    content: new Map<string, Row>(),
    legs: new Map<string, Row>(),
  };
  let snapshot: ReturnType<typeof cloneMaps> | null = null;

  async function query(
    text: string,
    params: unknown[] = []
  ): Promise<{ rows: Row[]; rowCount?: number | null }> {
    queries.push({ text, params });
    const t = norm(text);
    const now = new Date().toISOString();

    if (t === 'BEGIN') {
      snapshot = cloneMaps(state);
      return { rows: [], rowCount: 0 };
    }
    if (t === 'COMMIT') {
      snapshot = null;
      return { rows: [], rowCount: 0 };
    }
    if (t === 'ROLLBACK') {
      if (snapshot) {
        state.groups = snapshot.groups;
        state.content = snapshot.content;
        state.legs = snapshot.legs;
        snapshot = null;
      }
      return { rows: [], rowCount: 0 };
    }

    // Schema ensure: accept the whole DDL script.
    if (t.includes('CREATE TABLE IF NOT EXISTS unified_publish_groups')) {
      return { rows: [], rowCount: 0 };
    }

    // -- groups -----------------------------------------------------------
    if (t.startsWith('INSERT INTO unified_publish_groups')) {
      const hasIdempotencyConflict = t.includes('ON CONFLICT (idempotency_key)');
      const [
        id, workspaceId, masterTitle, masterDescription, masterHashtags,
        masterFirstComment, mediaStorageId, masterThumbnailStorageId,
        timezoneOrKey, maybeKey,
      ] = params as unknown[];
      const key = hasIdempotencyConflict ? (maybeKey as string | null) : null;
      const timezone = hasIdempotencyConflict ? (timezoneOrKey as string) : (timezoneOrKey as string);
      if (key) {
        const dup = [...state.groups.values()].find(
          (r) => r.idempotency_key !== null && r.idempotency_key === key
        );
        if (dup) return { rows: [], rowCount: 0 }; // ON CONFLICT DO NOTHING
      }
      const row: Row = {
        id, workspace_id: workspaceId, master_title: masterTitle,
        master_description: masterDescription, master_hashtags: masterHashtags,
        master_first_comment: masterFirstComment, media_storage_id: mediaStorageId,
        master_thumbnail_storage_id: masterThumbnailStorageId, status: 'draft',
        scheduled_for: null, timezone, idempotency_key: key,
        created_at: now, updated_at: now,
      };
      state.groups.set(id as string, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (t.startsWith('SELECT COUNT(*) AS total FROM unified_publish_groups')) {
      const n = [...state.groups.values()].filter((r) => matchWhere(r, t, params)).length;
      return { rows: [{ total: n }], rowCount: 1 };
    }

    if (t.startsWith('SELECT * FROM unified_publish_groups')) {
      let rows = [...state.groups.values()].filter((r) => matchWhere(r, t, params));
      rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      const limitM = /LIMIT \$(\d+) OFFSET \$(\d+)/.exec(t);
      if (limitM) {
        const limit = Number(params[Number(limitM[1]) - 1]);
        const offset = Number(params[Number(limitM[2]) - 1]);
        rows = rows.slice(offset, offset + limit);
      } else if (t.includes('LIMIT 1')) {
        rows = rows.slice(0, 1);
      }
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }

    if (t.startsWith('UPDATE unified_publish_groups SET')) {
      const row = [...state.groups.values()].find((r) => matchWhere(r, t, params));
      if (!row) return { rows: [], rowCount: 0 };
      applySetClause(row, t, params);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    // -- content ----------------------------------------------------------
    if (t.startsWith('INSERT INTO unified_platform_content')) {
      const [
        id, groupId, workspaceId, platform, caption, firstComment,
        ytTitle, ytDescription, ytTags, ytCategoryId, ytPrivacyStatus, overridden,
      ] = params as unknown[];
      if (!state.groups.has(groupId as string)) {
        throw pgError('23503', 'insert violates foreign key "group_id"');
      }
      const dup = [...state.content.values()].find(
        (r) => r.group_id === groupId && r.platform === platform
      );
      if (dup) throw pgError('23505', 'duplicate key (group_id, platform)');
      const row: Row = {
        id, group_id: groupId, workspace_id: workspaceId, platform,
        caption, first_comment: firstComment, yt_title: ytTitle,
        yt_description: ytDescription, yt_tags: ytTags, yt_category_id: ytCategoryId,
        yt_privacy_status: ytPrivacyStatus, thumbnail_storage_id: null,
        overridden_fields: overridden, created_at: now, updated_at: now,
      };
      state.content.set(id as string, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (t.startsWith('SELECT * FROM unified_platform_content')) {
      const rows = [...state.content.values()]
        .filter((r) => matchWhere(r, t, params))
        .sort((a, b) => String(a.platform).localeCompare(String(b.platform)));
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }

    if (t.startsWith('UPDATE unified_platform_content SET')) {
      const row = [...state.content.values()].find((r) => matchWhere(r, t, params));
      if (!row) return { rows: [], rowCount: 0 };
      applySetClause(row, t, params);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    // -- legs -------------------------------------------------------------
    if (t.startsWith('INSERT INTO unified_publish_legs')) {
      const [id, groupId, workspaceId, platform, status, mode, scheduledFor, key] =
        params as unknown[];
      if (!state.groups.has(groupId as string)) {
        throw pgError('23503', 'insert violates foreign key "group_id"');
      }
      const dup = [...state.legs.values()].find(
        (r) => r.group_id === groupId && r.platform === platform
      );
      if (dup) return { rows: [], rowCount: 0 }; // ON CONFLICT DO NOTHING
      const row: Row = {
        id, group_id: groupId, workspace_id: workspaceId, platform, status,
        publish_mode: mode, scheduled_for: scheduledFor,
        meta_draft_id: null, meta_job_id: null,
        youtube_account_id: null, youtube_upload_id: null,
        external_post_id: null, published_url: null,
        thumbnail_status: 'none', thumbnail_external_id: null,
        comment_status: 'none', comment_external_id: null,
        error_code: null, error_message: null, retry_eligible: true,
        attempt_count: 0, max_attempts: 3, next_retry_at: null, locked_at: null,
        idempotency_key: key, published_at: null,
        created_at: now, updated_at: now,
      };
      state.legs.set(id as string, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (t === 'SELECT * FROM unified_publish_legs WHERE workspace_id = $1 AND group_id = ANY($2) ORDER BY group_id, platform') {
      const [workspaceId, groupIds] = params as [string, string[]];
      const rows = [...state.legs.values()]
        .filter((r) => r.workspace_id === workspaceId && (groupIds as string[]).includes(r.group_id as string))
        .sort(
          (a, b) =>
            String(a.group_id).localeCompare(String(b.group_id)) ||
            String(a.platform).localeCompare(String(b.platform))
        );
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }

    if (t.startsWith('SELECT * FROM unified_publish_legs')) {
      let rows = [...state.legs.values()].filter((r) => matchWhere(r, t, params));
      if (t.includes('ORDER BY platform')) {
        rows.sort((a, b) => String(a.platform).localeCompare(String(b.platform)));
      }
      if (t.includes('LIMIT 1')) rows = rows.slice(0, 1);
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }

    if (t.startsWith('UPDATE unified_publish_legs SET')) {
      const row = [...state.legs.values()].find((r) => matchWhere(r, t, params));
      if (!row) return { rows: [], rowCount: 0 };
      applySetClause(row, t, params);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    throw new Error(`FakeUnifiedDb: unsupported query: ${t.slice(0, 120)}`);
  }

  return {
    query,
    queries,
    get groups() {
      return state.groups;
    },
    get content() {
      return state.content;
    },
    get legs() {
      return state.legs;
    },
  };
}
