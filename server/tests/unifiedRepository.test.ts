/**
 * Unified Publisher persistence suite (Phase 1).
 *
 * Proves repository behavior against the in-memory fake (see
 * unifiedTestUtils.ts for what fakes can and cannot prove about
 * Neon/PostgreSQL): content seeding, override round-trips, workspace
 * isolation, idempotent creates, leg lifecycle, error mapping, transaction
 * rollback, and pagination. No network, no real database.
 */
import assert from 'node:assert/strict';
import {
  copyMasterToPlatformPersisted,
  createUnifiedGroup,
  createUnifiedLegs,
  findGroupByIdempotencyKey,
  getUnifiedGroup,
  getUnifiedGroupFull,
  listUnifiedGroups,
  resetPlatformToMasterPersisted,
  runUnifiedTransaction,
  UnifiedRepositoryError,
  updateLegStatus,
  updateMasterContent,
  updatePlatformContent,
  type UnifiedDbClient,
} from '../db/unifiedRepository.ts';
import { runUnifiedMigrations } from '../db/migrateUnified.ts';
import { createFakeUnifiedDb } from './unifiedTestUtils.ts';

const MASTER = {
  title: 'Master Title',
  description: 'Master description body.',
  hashtags: '#shorts #maker',
  firstComment: 'Master pinned comment',
};

async function runUnifiedRepositoryTests(): Promise<void> {
  // P1: group creation seeds all three platform rows (inherited, none
  // overridden); YouTube-only columns stay empty on Meta rows.
  {
    const db = createFakeUnifiedDb();
    const { record, created } = await createUnifiedGroup(
      { workspaceId: 'ws-a', master: MASTER },
      db
    );
    assert.equal(created, true);
    assert.equal(record.status, 'draft');
    assert.equal(record.masterTitle, 'Master Title');
    const full = await getUnifiedGroupFull('ws-a', record.id, db);
    assert.ok(full);
    assert.equal(full!.content.length, 3);
    const ig = full!.content.find((r) => r.platform === 'instagram')!;
    const fb = full!.content.find((r) => r.platform === 'facebook')!;
    const yt = full!.content.find((r) => r.platform === 'youtube')!;
    assert.equal(ig.caption, 'Master description body.\n\n#shorts #maker');
    assert.equal(fb.caption, ig.caption);
    assert.equal(yt.ytTitle, 'Master Title');
    assert.deepEqual(yt.ytTags, ['shorts', 'maker']);
    assert.equal(ig.ytTitle, '');
    assert.deepEqual(ig.ytTags, []);
    assert.equal(fb.ytDescription, '');
    assert.deepEqual(ig.overriddenFields, []);
    assert.deepEqual(yt.overriddenFields, []);
    assert.deepEqual(full!.legs, []);
    console.log('✓ P1 passed: group seeding + full fetch');
  }

  // P2: manual overrides survive database reload; siblings untouched.
  {
    const db = createFakeUnifiedDb();
    const { record } = await createUnifiedGroup({ workspaceId: 'ws-a', master: MASTER }, db);
    await updatePlatformContent(
      'ws-a',
      record.id,
      'instagram',
      { caption: 'IG CUSTOM', overriddenFields: ['caption'] },
      db
    );
    const reloaded = await getUnifiedGroupFull('ws-a', record.id, db);
    const ig = reloaded!.content.find((r) => r.platform === 'instagram')!;
    const fb = reloaded!.content.find((r) => r.platform === 'facebook')!;
    const yt = reloaded!.content.find((r) => r.platform === 'youtube')!;
    assert.equal(ig.caption, 'IG CUSTOM');
    assert.deepEqual(ig.overriddenFields, ['caption']);
    assert.equal(fb.caption, 'Master description body.\n\n#shorts #maker');
    assert.equal(yt.ytTitle, 'Master Title');
    console.log('✓ P2 passed: overrides persist after reload');
  }

  // P3: master edits never silently overwrite platform content rows.
  {
    const db = createFakeUnifiedDb();
    const { record } = await createUnifiedGroup({ workspaceId: 'ws-a', master: MASTER }, db);
    await updatePlatformContent(
      'ws-a',
      record.id,
      'facebook',
      { caption: 'FB CUSTOM', overriddenFields: ['caption'] },
      db
    );
    const updated = await updateMasterContent(
      'ws-a',
      record.id,
      { masterDescription: 'V2', masterTitle: 'V2 TITLE' },
      db
    );
    assert.equal(updated.masterDescription, 'V2');
    const full = await getUnifiedGroupFull('ws-a', record.id, db);
    const ig = full!.content.find((r) => r.platform === 'instagram')!;
    const fb = full!.content.find((r) => r.platform === 'facebook')!;
    const yt = full!.content.find((r) => r.platform === 'youtube')!;
    assert.equal(ig.caption, 'Master description body.\n\n#shorts #maker');
    assert.equal(fb.caption, 'FB CUSTOM');
    assert.deepEqual(fb.overriddenFields, ['caption']);
    assert.equal(yt.ytTitle, 'Master Title');
    console.log('✓ P3 passed: master edits never touch content rows');
  }

  // P4: persisted copy-from-master and reset-to-master are field- and
  // platform-scoped.
  {
    const db = createFakeUnifiedDb();
    const { record } = await createUnifiedGroup({ workspaceId: 'ws-a', master: MASTER }, db);
    await updatePlatformContent(
      'ws-a',
      record.id,
      'instagram',
      { caption: 'IG CUSTOM', overriddenFields: ['caption'] },
      db
    );
    await updateMasterContent('ws-a', record.id, { masterDescription: 'V2 desc' }, db);
    const copied = await copyMasterToPlatformPersisted(
      'ws-a',
      record.id,
      'instagram',
      ['caption'],
      db
    );
    assert.equal(copied.caption, 'V2 desc\n\n#shorts #maker');
    assert.deepEqual(copied.overriddenFields, []);
    const full = await getUnifiedGroupFull('ws-a', record.id, db);
    const fb = full!.content.find((r) => r.platform === 'facebook')!;
    assert.equal(fb.caption, 'Master description body.\n\n#shorts #maker');
    const reset = await resetPlatformToMasterPersisted('ws-a', record.id, 'youtube', db);
    assert.equal(reset.ytTitle, 'Master Title');
    assert.deepEqual(reset.overriddenFields, []);
    console.log('✓ P4 passed: persisted copy/reset scoping');
  }

  // P5: workspace isolation — B cannot read or modify A's data.
  {
    const db = createFakeUnifiedDb();
    const { record } = await createUnifiedGroup({ workspaceId: 'ws-a', master: MASTER }, db);
    assert.equal(await getUnifiedGroup('ws-b', record.id, db), null);
    assert.equal(await getUnifiedGroupFull('ws-b', record.id, db), null);
    assert.equal(await findGroupByIdempotencyKey('ws-b', 'nope', db), null);
    await assert.rejects(
      updateMasterContent('ws-b', record.id, { masterTitle: 'HIJACK' }, db),
      (err: unknown) =>
        err instanceof UnifiedRepositoryError && err.code === 'UNIFIED_NOT_FOUND'
    );
    await assert.rejects(
      updatePlatformContent('ws-b', record.id, 'instagram', { caption: 'HIJACK' }, db),
      (err: unknown) =>
        err instanceof UnifiedRepositoryError && err.code === 'UNIFIED_NOT_FOUND'
    );
    await assert.rejects(
      createUnifiedLegs('ws-b', record.id, [{ platform: 'youtube' }], db),
      (err: unknown) =>
        err instanceof UnifiedRepositoryError && err.code === 'UNIFIED_NOT_FOUND'
    );
    const { groups, total } = await listUnifiedGroups('ws-b', {}, db);
    assert.deepEqual(groups, []);
    assert.equal(total, 0);
    // A's data is byte-identical after the attempts.
    assert.equal((await getUnifiedGroup('ws-a', record.id, db))!.masterTitle, 'Master Title');
    console.log('✓ P5 passed: workspace isolation');
  }

  // P6: idempotency — duplicate keys return the existing group, never a copy.
  // (True parallel-statement atomicity is PostgreSQL ON CONFLICT; the fake
  // proves the create-or-return repository flow.)
  {
    const db = createFakeUnifiedDb();
    const first = await createUnifiedGroup(
      { workspaceId: 'ws-a', master: MASTER, idempotencyKey: 'key-1' },
      db
    );
    const second = await createUnifiedGroup(
      { workspaceId: 'ws-a', master: { ...MASTER, title: 'OTHER' }, idempotencyKey: 'key-1' },
      db
    );
    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(second.record.id, first.record.id);
    assert.equal(second.record.masterTitle, 'Master Title');
    assert.equal(db.groups.size, 1);
    assert.equal(db.content.size, 3);
    const [a, b] = await Promise.all([
      createUnifiedGroup({ workspaceId: 'ws-a', master: MASTER, idempotencyKey: 'key-race' }, db),
      createUnifiedGroup({ workspaceId: 'ws-a', master: MASTER, idempotencyKey: 'key-race' }, db),
    ]);
    assert.equal(a.record.id, b.record.id);
    assert.ok([a.created, b.created].filter(Boolean).length === 1);
    assert.equal(db.groups.size, 2);
    console.log('✓ P6 passed: idempotent group creation');
  }

  // P7: legs are idempotent per (group, platform) with independent status.
  {
    const db = createFakeUnifiedDb();
    const { record } = await createUnifiedGroup({ workspaceId: 'ws-a', master: MASTER }, db);
    const first = await createUnifiedLegs(
      'ws-a',
      record.id,
      [{ platform: 'instagram' }, { platform: 'youtube', publishMode: 'scheduled', scheduledFor: '2030-01-01T00:00:00.000Z' }],
      db
    );
    assert.equal(first.legs.length, 2);
    assert.equal(first.createdIds.length, 2);
    const ytLeg = first.legs.find((l) => l.platform === 'youtube')!;
    assert.equal(ytLeg.status, 'scheduled');
    const again = await createUnifiedLegs('ws-a', record.id, [{ platform: 'youtube' }], db);
    assert.equal(again.createdIds.length, 0);
    assert.equal(again.legs.length, 2);
    const igLeg = first.legs.find((l) => l.platform === 'instagram')!;
    const moved = await updateLegStatus(
      'ws-a',
      igLeg.id,
      {
        status: 'processing',
        attemptCount: 1,
        youtubeAccountId: null,
        metaDraftId: 'draft-1',
        commentStatus: 'pending',
      },
      db
    );
    assert.equal(moved.status, 'processing');
    assert.equal(moved.metaDraftId, 'draft-1');
    assert.equal(moved.commentStatus, 'pending');
    // Cross-workspace leg update is rejected.
    await assert.rejects(
      updateLegStatus('ws-b', igLeg.id, { status: 'published' }, db),
      (err: unknown) =>
        err instanceof UnifiedRepositoryError && err.code === 'UNIFIED_NOT_FOUND'
    );
    console.log('✓ P7 passed: leg lifecycle + idempotent legs');
  }

  // P8: input validation + PostgreSQL error-code mapping.
  {
    const db = createFakeUnifiedDb();
    const { record } = await createUnifiedGroup({ workspaceId: 'ws-a', master: MASTER }, db);
    await assert.rejects(
      updatePlatformContent('ws-a', record.id, 'instagram', { ytTitle: 'LEAK' }, db),
      /YouTube-only fields/
    );
    await assert.rejects(
      updatePlatformContent('ws-a', record.id, 'youtube', { caption: 'LEAK' }, db),
      /cannot be written to youtube/
    );
    await assert.rejects(
      updatePlatformContent(
        'ws-a',
        record.id,
        'youtube',
        { ytPrivacyStatus: 'everyone' as 'public' },
        db
      ),
      /yt_privacy_status/
    );
    await assert.rejects(
      updateLegStatus('ws-a', 'upl_x', { status: 'bogus' as 'published' }, db),
      /Unknown leg status/
    );
    await assert.rejects(createUnifiedLegs('ws-a', record.id, [], db), /At least one leg/);
    // PG error mapping through the real query path (stub transport).
    const stub = (code: string): UnifiedDbClient => ({
      query: async () => {
        throw Object.assign(new Error('pg'), { code });
      },
    });
    await assert.rejects(getUnifiedGroup('ws-a', 'x', stub('23505')), (err: unknown) => {
      assert.ok(err instanceof UnifiedRepositoryError && err.code === 'UNIFIED_DUPLICATE');
      return true;
    });
    await assert.rejects(getUnifiedGroup('ws-a', 'x', stub('23503')), (err: unknown) => {
      assert.ok(err instanceof UnifiedRepositoryError && err.code === 'UNIFIED_REFERENCE_INVALID');
      return true;
    });
    await assert.rejects(getUnifiedGroup('ws-a', 'x', stub('23514')), (err: unknown) => {
      assert.ok(
        err instanceof UnifiedRepositoryError && err.code === 'UNIFIED_CONSTRAINT_VIOLATED'
      );
      return true;
    });
    console.log('✓ P8 passed: validation + PG error mapping');
  }

  // P9: transaction rollback leaves no partial rows; ordering is recorded.
  {
    const db = createFakeUnifiedDb();
    await assert.rejects(
      runUnifiedTransaction(async (c) => {
        await createUnifiedGroup({ workspaceId: 'ws-a', master: MASTER }, c);
        throw new Error('boom-after-insert');
      }, db),
      /boom-after-insert/
    );
    assert.equal(db.groups.size, 0);
    assert.equal(db.content.size, 0);
    const kinds = db.queries.map((q) => q.text);
    assert.equal(kinds[0], 'BEGIN');
    assert.equal(kinds[kinds.length - 1], 'ROLLBACK');
    // Happy path commits.
    await runUnifiedTransaction(async (c) => {
      await createUnifiedGroup({ workspaceId: 'ws-a', master: MASTER }, c);
    }, db);
    assert.equal(db.groups.size, 1);
    assert.equal(db.queries[db.queries.length - 1].text, 'COMMIT');
    console.log('✓ P9 passed: transaction atomicity');
  }

  // P10: history pagination + status filter + total.
  {
    const db = createFakeUnifiedDb();
    for (let i = 0; i < 5; i++) {
      await createUnifiedGroup({ workspaceId: 'ws-a', master: MASTER }, db);
    }
    const { record } = await createUnifiedGroup({ workspaceId: 'ws-a', master: MASTER }, db);
    await updateMasterContent('ws-a', record.id, { status: 'scheduled' }, db);
    const page1 = await listUnifiedGroups('ws-a', { limit: 2, offset: 0 }, db);
    assert.equal(page1.groups.length, 2);
    assert.equal(page1.total, 6);
    const page2 = await listUnifiedGroups('ws-a', { limit: 2, offset: 2 }, db);
    assert.equal(page2.groups.length, 2);
    assert.ok(!page2.groups.some((g) => page1.groups.some((h) => h.id === g.id)));
    const scheduled = await listUnifiedGroups('ws-a', { status: 'scheduled' }, db);
    assert.equal(scheduled.total, 1);
    assert.equal(scheduled.groups[0].id, record.id);
    console.log('✓ P10 passed: pagination + filters');
  }

  // P11: migration dry-run validates the additive DDL.
  {
    const result = await runUnifiedMigrations({ dryRun: true });
    assert.equal(result.applied, false);
    assert.equal(result.version, '2026_12_unified_publisher_v1');
    console.log('✓ P11 passed: migration dry-run');
  }

  console.log('\n✅ ALL UNIFIED REPOSITORY TESTS PASSED!\n');
}

runUnifiedRepositoryTests().catch((err) => {
  console.error('\n❌ UNIFIED REPOSITORY TESTS FAILED:', err);
  process.exit(1);
});
