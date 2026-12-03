/**
 * Shared fakes for the YouTube Shorts suites (NOT a test itself).
 *
 * - createFakeYoutubeDb: in-memory YoutubeDbClient implementing the exact
 *   SQL contracts of youtubeRepository (workspace-scoped, upsert, generic
 *   UPDATE patch parsing). No PostgreSQL, no network.
 * - createMockFetch: records requests and dispatches scripted Responses.
 */
import type { YoutubeDbClient } from '../db/youtubeRepository.ts';

type Row = Record<string, unknown>;

export interface RecordedQuery {
  text: string;
  params: unknown[];
}

export interface FakeYoutubeDb extends YoutubeDbClient {
  queries: RecordedQuery[];
  accounts: Map<string, Row>;
  uploads: Map<string, Row>;
  cache: Map<string, Row>;
}

function norm(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function applySetClause(row: Row, text: string, params: unknown[]): void {
  // Generic SET-clause applier for UPDATE patches. Handles `col = $N`,
  // `col = COALESCE($N, col)` (rotation self-preservation), `col =
  // 'literal'`, `col = NULL`, and `col = NOW()`.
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
    const coalesce = /^COALESCE\(\$(\d+),\s*[a-z_]+\)$/.exec(rhs);
    if (coalesce) {
      const value = params[Number(coalesce[1]) - 1];
      if (value !== null && value !== undefined) row[col] = value;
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
    throw new Error(`FakeYoutubeDb: unsupported assignment: ${assignment.trim()}`);
  }
  row.updated_at = new Date().toISOString();
}

export function createFakeYoutubeDb(): FakeYoutubeDb {
  const queries: RecordedQuery[] = [];
  const accounts = new Map<string, Row>();
  const uploads = new Map<string, Row>();
  const cache = new Map<string, Row>();

  async function query(
    text: string,
    params: unknown[] = []
  ): Promise<{ rows: Row[]; rowCount?: number | null }> {
    queries.push({ text, params });
    const t = norm(text);

    // Schema ensure: accept the whole DDL script.
    if (t.includes('CREATE TABLE IF NOT EXISTS youtube_accounts')) {
      return { rows: [], rowCount: 0 };
    }

    // -- accounts ---------------------------------------------------------
    if (t.includes('INSERT INTO youtube_accounts')) {
      const [id, workspaceId, channelId, channelTitle, channelThumbnail, encA, encR, exp, scopes] =
        params as string[];
      let row = [...accounts.values()].find(
        (r) => r.workspace_id === workspaceId && r.channel_id === channelId
      );
      if (row) {
        Object.assign(row, {
          channel_title: channelTitle,
          channel_thumbnail: channelThumbnail,
          encrypted_access_token: encA,
          encrypted_refresh_token: encR,
          token_expires_at: exp,
          scopes,
          connection_status: 'connected',
          last_error: null,
          connected_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
      } else {
        row = {
          id,
          workspace_id: workspaceId,
          channel_id: channelId,
          channel_title: channelTitle,
          channel_thumbnail: channelThumbnail,
          encrypted_access_token: encA,
          encrypted_refresh_token: encR,
          token_expires_at: exp,
          scopes,
          connection_status: 'connected',
          last_error: null,
          connected_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        accounts.set(id as string, row);
      }
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (t === 'SELECT * FROM youtube_accounts WHERE workspace_id = $1 AND id = $2 LIMIT 1') {
      const row = [...accounts.values()].find(
        (r) => r.workspace_id === params[0] && r.id === params[1]
      );
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }
    if (t === 'SELECT * FROM youtube_accounts WHERE workspace_id = $1 ORDER BY connected_at DESC') {
      const rows = [...accounts.values()]
        .filter((r) => r.workspace_id === params[0])
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }
    if (t.startsWith('UPDATE youtube_accounts SET')) {
      const row = [...accounts.values()].find(
        (r) => r.workspace_id === params[0] && r.id === params[1]
      );
      if (!row) return { rows: [], rowCount: 0 };
      applySetClause(row, t, params);
      return { rows: [], rowCount: 1 };
    }
    if (t === 'DELETE FROM youtube_accounts WHERE workspace_id = $1 AND id = $2') {
      const row = [...accounts.values()].find(
        (r) => r.workspace_id === params[0] && r.id === params[1]
      );
      if (row) {
        accounts.delete(row.id as string);
        // Emulate ON DELETE SET NULL for uploads.
        for (const u of uploads.values()) {
          if (u.youtube_account_id === row.id) u.youtube_account_id = null;
        }
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    // -- uploads ----------------------------------------------------------
    if (t.includes('INSERT INTO youtube_uploads')) {
      const [
        id, workspaceId, accountId, channelId, channelTitle, title, description,
        tagsJson, categoryId, privacyStatus, publishAt, fileName, mimeType,
        fileSizeBytes, durationSeconds, width, height,
      ] = params as unknown[];
      const row: Row = {
        id, workspace_id: workspaceId, youtube_account_id: accountId,
        channel_id: channelId, channel_title: channelTitle, title, description,
        tags_json: tagsJson, category_id: categoryId, privacy_status: privacyStatus,
        publish_at: publishAt, file_name: fileName, mime_type: mimeType,
        file_size_bytes: fileSizeBytes, duration_seconds: durationSeconds,
        width, height, session_uri_encrypted: null, bytes_received: 0,
        youtube_video_id: null, youtube_url: null, thumbnail_url: null,
        upload_status: 'queued', processing_status: null, attempt_count: 0,
        next_retry_at: null, error_code: null, error_message: null,
        published_at: null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      };
      uploads.set(id as string, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (t.includes('FROM youtube_uploads WHERE workspace_id = $1 AND upload_status = $2')) {
      const rows = [...uploads.values()]
        .filter((r) => r.workspace_id === params[0] && r.upload_status === params[1])
        .slice(params[3] as number, (params[3] as number) + (params[2] as number))
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }
    if (t.includes('FROM youtube_uploads WHERE workspace_id = $1') && t.includes('ORDER BY created_at DESC LIMIT')) {
      const rows = [...uploads.values()]
        .filter((r) => r.workspace_id === params[0])
        .slice(params[2] as number, (params[2] as number) + (params[1] as number))
        .map((r) => ({ ...r }));
      return { rows, rowCount: rows.length };
    }
    if (t === 'SELECT * FROM youtube_uploads WHERE workspace_id = $1 AND id = $2 LIMIT 1') {
      const row = [...uploads.values()].find(
        (r) => r.workspace_id === params[0] && r.id === params[1]
      );
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }
    if (t.startsWith('UPDATE youtube_uploads SET')) {
      const row = [...uploads.values()].find(
        (r) => r.workspace_id === params[0] && r.id === params[1]
      );
      if (!row) return { rows: [], rowCount: 0 };
      applySetClause(row, t, params);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    // -- analytics cache ---------------------------------------------------
    if (t.includes('FROM youtube_analytics_cache')) {
      const row = [...cache.values()].find(
        (r) =>
          r.workspace_id === params[0] &&
          (params[1] === null ? r.youtube_account_id === null : r.youtube_account_id === params[1]) &&
          r.cache_key === params[2]
      );
      // Fake honors TTL via expires_at comparison (tests seed future dates).
      if (row && Date.parse(row.expires_at as string) > Date.now()) {
        return { rows: [{ ...row }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (t.includes('INSERT INTO youtube_analytics_cache')) {
      const [id, workspaceId, accountId, reportType, cacheKey, payloadJson] = params as string[];
      const ttlSeconds = Number(params[6]);
      const existing = [...cache.values()].find(
        (r) =>
          r.workspace_id === workspaceId &&
          (accountId === null ? r.youtube_account_id === null : r.youtube_account_id === accountId) &&
          r.cache_key === cacheKey
      );
      const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
      if (existing) {
        existing.payload_json = payloadJson;
        existing.fetched_at = new Date().toISOString();
        existing.expires_at = expiresAt;
      } else {
        cache.set(id as string, {
          id, workspace_id: workspaceId, youtube_account_id: accountId,
          report_type: reportType, cache_key: cacheKey, payload_json: payloadJson,
          fetched_at: new Date().toISOString(), expires_at: expiresAt,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    throw new Error(`FakeYoutubeDb: unhandled query: ${t.slice(0, 140)}`);
  }

  return { query, queries, accounts, uploads, cache };
}

export interface RecordedFetchCall {
  url: string;
  init?: RequestInit;
}

export function createMockFetch(
  responder: (url: string, init?: RequestInit) => Response | Promise<Response>
): ((url: string, init?: RequestInit) => Promise<Response>) & { calls: RecordedFetchCall[] } {
  const calls: RecordedFetchCall[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return responder(url, init);
  }) as ((url: string, init?: RequestInit) => Promise<Response>) & {
    calls: RecordedFetchCall[];
  };
  fn.calls = calls;
  return fn;
}

export function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(headers || {}) },
  });
}

export function googleErrorResponse(
  status: number,
  reason: string,
  message: string
): Response {
  return jsonResponse({
    error: { code: status, message, errors: [{ reason, message }] },
  }, status);
}
