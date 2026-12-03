/**
 * YouTube repository suite (Phase 10).
 *
 * Covers the isolated youtube_* persistence contracts against the in-memory
 * fake: schema DDL, account upsert/rotation/status/delete, upload CRUD +
 * patch mapping, analytics cache TTL, migration dry-run, and a SQL-level
 * workspace-scoping audit. No PostgreSQL, no network. Deterministic.
 */
import assert from 'node:assert/strict';
import { runYoutubeMigrations } from '../db/migrateYoutube.ts';
import {
  createYoutubeUpload,
  deleteYoutubeAccount,
  ensureYoutubeSchema,
  generateYoutubeId,
  getYoutubeAccountById,
  getYoutubeAnalyticsCache,
  getYoutubeUploadById,
  listYoutubeAccounts,
  listYoutubeUploads,
  markYoutubeAccountStatus,
  setYoutubeAnalyticsCache,
  updateYoutubeAccountTokens,
  updateYoutubeUpload,
  upsertYoutubeAccount,
} from '../db/youtubeRepository.ts';
import { YOUTUBE_SCHEMA_SQL } from '../db/youtubeSchema.ts';
import { createFakeYoutubeDb } from './youtubeTestUtils.ts';

async function runYoutubeRepositoryTests(): Promise<void> {
  // D1: schema DDL creates exactly the three isolated tables (no Meta DDL).
  {
    assert.ok(YOUTUBE_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS youtube_accounts'));
    assert.ok(YOUTUBE_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS youtube_uploads'));
    assert.ok(YOUTUBE_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS youtube_analytics_cache'));
    assert.ok(!YOUTUBE_SCHEMA_SQL.includes('connected_social_accounts'));
    assert.ok(!YOUTUBE_SCHEMA_SQL.includes('ALTER TABLE'));
    const db = createFakeYoutubeDb();
    await ensureYoutubeSchema(db);
    assert.equal(db.queries.length, 1);
    const dry = await runYoutubeMigrations({ dryRun: true });
    assert.equal(dry.applied, false);
    assert.ok(dry.version.length > 0);
    console.log('✓ D1 passed: isolated DDL + migration dry-run');
  }

  // D2: account upsert inserts then conflict-updates (reconnect refresh).
  {
    const db = createFakeYoutubeDb();
    const first = await upsertYoutubeAccount(
      {
        workspaceId: 'ws-1', channelId: 'UC1', channelTitle: 'Old Name',
        channelThumbnail: '', encryptedAccessToken: 'a1', encryptedRefreshToken: 'r1',
        tokenExpiresAt: null, scopes: 's1',
      },
      db
    );
    assert.equal(first.connection_status, 'connected');
    const second = await upsertYoutubeAccount(
      {
        workspaceId: 'ws-1', channelId: 'UC1', channelTitle: 'New Name',
        channelThumbnail: 't', encryptedAccessToken: 'a2', encryptedRefreshToken: 'r2',
        tokenExpiresAt: new Date('2026-12-04T00:00:00Z'), scopes: 's2',
      },
      db
    );
    assert.equal(second.id, first.id);
    assert.equal(second.channel_title, 'New Name');
    assert.equal(second.encrypted_access_token, 'a2');
    assert.equal(db.accounts.size, 1);
    console.log('✓ D2 passed: account upsert + reconnect update');
  }

  // D3: account reads are workspace-scoped.
  {
    const db = createFakeYoutubeDb();
    const acc = await upsertYoutubeAccount(
      {
        workspaceId: 'ws-1', channelId: 'UC9', channelTitle: 'C',
        channelThumbnail: '', encryptedAccessToken: 'a', encryptedRefreshToken: 'r',
        tokenExpiresAt: null, scopes: '',
      },
      db
    );
    assert.ok(await getYoutubeAccountById('ws-1', acc.id, db));
    assert.equal(await getYoutubeAccountById('ws-2', acc.id, db), null);
    assert.equal((await listYoutubeAccounts('ws-1', db)).length, 1);
    assert.equal((await listYoutubeAccounts('ws-2', db)).length, 0);
    console.log('✓ D3 passed: account scoping');
  }

  // D4: token rotation persists; omitted refresh/scopes preserve old values.
  {
    const db = createFakeYoutubeDb();
    const acc = await upsertYoutubeAccount(
      {
        workspaceId: 'ws-1', channelId: 'UC4', channelTitle: 'C',
        channelThumbnail: '', encryptedAccessToken: 'a', encryptedRefreshToken: 'keep-me',
        tokenExpiresAt: null, scopes: 'keep-scopes',
      },
      db
    );
    await markYoutubeAccountStatus('ws-1', acc.id, 'expired', 'stale', db);
    assert.equal((await getYoutubeAccountById('ws-1', acc.id, db))!.connection_status, 'expired');
    await updateYoutubeAccountTokens(
      'ws-1', acc.id,
      { encryptedAccessToken: 'a-new', tokenExpiresAt: new Date('2026-12-05T00:00:00Z') },
      db
    );
    const stored = (await getYoutubeAccountById('ws-1', acc.id, db))!;
    assert.equal(stored.encrypted_access_token, 'a-new');
    assert.equal(stored.encrypted_refresh_token, 'keep-me');
    assert.equal(stored.scopes, 'keep-scopes');
    assert.equal(stored.connection_status, 'connected');
    assert.equal(stored.last_error, null);
    console.log('✓ D4 passed: token rotation + status lifecycle');
  }

  // D5: delete is workspace-scoped and nulls upload references (history kept).
  {
    const db = createFakeYoutubeDb();
    const acc = await upsertYoutubeAccount(
      {
        workspaceId: 'ws-1', channelId: 'UC5', channelTitle: 'C',
        channelThumbnail: '', encryptedAccessToken: 'a', encryptedRefreshToken: 'r',
        tokenExpiresAt: null, scopes: '',
      },
      db
    );
    const upload = await createYoutubeUpload(
      {
        workspaceId: 'ws-1', youtubeAccountId: acc.id, channelId: 'UC5', channelTitle: 'C',
        title: 'T', description: '', tags: [], categoryId: '22', privacyStatus: 'unlisted',
        publishAt: null, fileName: 'f.mp4', mimeType: 'video/mp4', fileSizeBytes: 10,
        durationSeconds: 5, width: 720, height: 1280,
      },
      db
    );
    assert.equal(await deleteYoutubeAccount('ws-2', acc.id, db), false);
    assert.equal(await deleteYoutubeAccount('ws-1', acc.id, db), true);
    const kept = (await getYoutubeUploadById('ws-1', upload.id, db))!;
    assert.equal(kept.youtube_account_id, null);
    assert.equal(kept.channel_title, 'C');
    console.log('✓ D5 passed: disconnect preserves history');
  }

  // D6: upload create defaults + list pagination/clamping/filtering.
  {
    const db = createFakeYoutubeDb();
    const created = await createYoutubeUpload(
      {
        workspaceId: 'ws-1', youtubeAccountId: 'yta_x', channelId: 'UC', channelTitle: 'C',
        title: 'T', description: 'D', tags: ['a', 'b'], categoryId: '24', privacyStatus: 'private',
        publishAt: new Date('2026-12-10T10:00:00Z'), fileName: 'f.mp4', mimeType: 'video/mp4',
        fileSizeBytes: 100, durationSeconds: 30, width: 720, height: 1280,
      },
      db
    );
    assert.equal(created.upload_status, 'queued');
    assert.equal(created.tags_json, '["a","b"]');
    await listYoutubeUploads('ws-1', { limit: 500, offset: -5 }, db);
    const lastParams = db.queries[db.queries.length - 1].params as number[];
    assert.equal(lastParams[1], 100);
    assert.equal(lastParams[2], 0);
    assert.equal((await listYoutubeUploads('ws-1', { status: 'queued' }, db)).length, 1);
    assert.equal((await listYoutubeUploads('ws-1', { status: 'published' }, db)).length, 0);
    assert.equal(await getYoutubeUploadById('ws-2', created.id, db), null);
    assert.ok(generateYoutubeId('ytu').startsWith('ytu_'));
    console.log('✓ D6 passed: upload create/list/pagination');
  }

  // D7: upload patch mapping (fields, tags, dates) + empty-patch read.
  {
    const db = createFakeYoutubeDb();
    const created = await createYoutubeUpload(
      {
        workspaceId: 'ws-1', youtubeAccountId: 'yta_x', channelId: 'UC', channelTitle: 'C',
        title: 'T', description: '', tags: [], categoryId: '22', privacyStatus: 'unlisted',
        publishAt: null, fileName: 'f.mp4', mimeType: 'video/mp4', fileSizeBytes: 100,
        durationSeconds: null, width: null, height: null,
      },
      db
    );
    const updated = (await updateYoutubeUpload(
      'ws-1', created.id,
      {
        uploadStatus: 'uploading', bytesReceived: 50, attemptCount: 1,
        tags: ['x'], title: 'T2', publishAt: new Date('2026-12-11T00:00:00Z'),
        errorCode: null, youtubeVideoId: 'vid12345678',
      },
      db
    ))!;
    assert.equal(updated.upload_status, 'uploading');
    assert.equal(updated.bytes_received, 50);
    assert.equal(updated.tags_json, '["x"]');
    assert.equal(updated.youtube_video_id, 'vid12345678');
    const reread = await updateYoutubeUpload('ws-1', created.id, {}, db);
    assert.equal(reread!.title, 'T2');
    assert.equal(await updateYoutubeUpload('ws-2', created.id, { title: 'hijack' }, db), null);
    console.log('✓ D7 passed: upload patch mapping');
  }

  // D8: analytics cache set/get with TTL honoring.
  {
    const db = createFakeYoutubeDb();
    assert.equal(await getYoutubeAnalyticsCache('ws-1', 'yta_1', 'k1', db), null);
    await setYoutubeAnalyticsCache('ws-1', 'yta_1', 'channel-overview', 'k1', '{"rows":[]}', 3600, db);
    const hit = (await getYoutubeAnalyticsCache('ws-1', 'yta_1', 'k1', db))!;
    assert.equal(hit.payload_json, '{"rows":[]}');
    assert.equal(await getYoutubeAnalyticsCache('ws-1', 'yta_2', 'k1', db), null);
    // Backdate to force expiry.
    [...db.cache.values()][0].expires_at = new Date(Date.now() - 1000).toISOString();
    assert.equal(await getYoutubeAnalyticsCache('ws-1', 'yta_1', 'k1', db), null);
    console.log('✓ D8 passed: analytics cache TTL');
  }

  // D9: SQL audit — every statement is workspace-scoped or isolated DDL.
  {
    const db = createFakeYoutubeDb();
    await ensureYoutubeSchema(db);
    const acc = await upsertYoutubeAccount(
      {
        workspaceId: 'ws-1', channelId: 'UCA', channelTitle: 'C',
        channelThumbnail: '', encryptedAccessToken: 'a', encryptedRefreshToken: 'r',
        tokenExpiresAt: null, scopes: '',
      },
      db
    );
    await listYoutubeAccounts('ws-1', db);
    await updateYoutubeAccountTokens('ws-1', acc.id, { encryptedAccessToken: 'b', tokenExpiresAt: null }, db);
    await createYoutubeUpload(
      {
        workspaceId: 'ws-1', youtubeAccountId: acc.id, channelId: 'UCA', channelTitle: 'C',
        title: 'T', description: '', tags: [], categoryId: '22', privacyStatus: 'unlisted',
        publishAt: null, fileName: 'f', mimeType: 'video/mp4', fileSizeBytes: 1,
        durationSeconds: null, width: null, height: null,
      },
      db
    );
    await listYoutubeUploads('ws-1', {}, db);
    await setYoutubeAnalyticsCache('ws-1', acc.id, 'rt', 'k', '{}', 60, db);
    await getYoutubeAnalyticsCache('ws-1', acc.id, 'k', db);
    for (const q of db.queries) {
      const t = q.text.replace(/\s+/g, ' ');
      const scoped = t.includes('workspace_id') || t.includes('CREATE TABLE IF NOT EXISTS youtube_');
      assert.ok(scoped, `unscoped SQL: ${t.slice(0, 100)}`);
      assert.ok(!t.includes('connected_social_accounts'), 'must not touch Meta tables');
      assert.ok(!t.includes('publishing_jobs'), 'must not touch publishing tables');
    }
    console.log('✓ D9 passed: SQL workspace-scoping audit');
  }

  console.log('\n✅ ALL YOUTUBE REPOSITORY TESTS PASSED!\n');
}

runYoutubeRepositoryTests().catch((err) => {
  console.error('\n❌ YOUTUBE REPOSITORY TESTS FAILED:', err);
  process.exit(1);
});
