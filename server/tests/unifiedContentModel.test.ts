/**
 * Unified Publisher content-inheritance suite.
 *
 * Proves the locked product rules of shared/unifiedContentModel.ts:
 * independent platform values, no cross-platform leakage, no silent master
 * overwrites, explicit copy/reset with override tracking. Pure logic —
 * deterministic, no DB, no network.
 */
import assert from 'node:assert/strict';
import {
  copyMasterToPlatform,
  createUnifiedContent,
  deriveMetaCaption,
  editMasterField,
  editPlatformField,
  isFieldOverridden,
  resetPlatformToMaster,
  type UnifiedGroupContent,
  type UnifiedMasterContent,
} from '../../shared/unifiedContentModel.ts';

const MASTER: UnifiedMasterContent = {
  title: 'Master Title',
  description: 'Master description body.',
  hashtags: '#shorts #maker',
  firstComment: 'Master pinned comment',
};

function fresh(): UnifiedGroupContent {
  return createUnifiedContent(MASTER);
}

async function runUnifiedContentModelTests(): Promise<void> {
  // U1: fresh group derives documented starting values, nothing overridden,
  // and every platform object is reference-independent.
  {
    const c = fresh();
    assert.equal(c.instagram.caption, 'Master description body.\n\n#shorts #maker');
    assert.equal(c.facebook.caption, c.instagram.caption);
    assert.equal(c.youtube.title, 'Master Title');
    assert.equal(c.youtube.description, deriveMetaCaption(MASTER));
    assert.deepEqual(c.youtube.tags, ['shorts', 'maker']);
    assert.equal(c.youtube.categoryId, '22');
    assert.equal(c.youtube.privacyStatus, 'unlisted');
    assert.deepEqual(c.instagram.overriddenFields, []);
    assert.deepEqual(c.facebook.overriddenFields, []);
    assert.deepEqual(c.youtube.overriddenFields, []);
    // Reference independence: mutating one platform's object cannot affect
    // siblings (guards against shared-reference derivation bugs).
    (c.instagram as { caption: string }).caption = 'MUTATED';
    (c.youtube.tags as string[]).push('MUTATED');
    assert.equal(c.facebook.caption, 'Master description body.\n\n#shorts #maker');
    assert.equal(c.master.description, 'Master description body.');
    assert.equal(c.master.hashtags, '#shorts #maker');
    console.log('✓ U1 passed: derivation + reference independence');
  }

  // U2: YouTube metadata can never leak into Meta captions.
  {
    let c = fresh();
    c = editPlatformField(c, 'youtube', 'title', 'YT ONLY TITLE');
    c = editPlatformField(c, 'youtube', 'description', 'YT ONLY DESC');
    c = editPlatformField(c, 'youtube', 'tags', ['leak-test']);
    c = editPlatformField(c, 'youtube', 'firstComment', 'YT ONLY COMMENT');
    assert.ok(!c.instagram.caption.includes('YT ONLY'));
    assert.ok(!c.facebook.caption.includes('YT ONLY'));
    assert.equal(c.instagram.firstComment, 'Master pinned comment');
    assert.equal(c.facebook.firstComment, 'Master pinned comment');
    assert.equal(c.master.title, 'Master Title');
    console.log('✓ U2 passed: YouTube edits never leak into Meta');
  }

  // U3: Instagram edits cannot overwrite Facebook, YouTube, or master.
  {
    let c = fresh();
    c = editPlatformField(c, 'instagram', 'caption', 'IG CUSTOM');
    c = editPlatformField(c, 'instagram', 'firstComment', 'IG COMMENT');
    assert.equal(c.facebook.caption, 'Master description body.\n\n#shorts #maker');
    assert.equal(c.facebook.firstComment, 'Master pinned comment');
    assert.equal(c.youtube.title, 'Master Title');
    assert.equal(c.youtube.description, deriveMetaCaption(MASTER));
    assert.equal(c.master.description, 'Master description body.');
    assert.equal(isFieldOverridden(c, 'instagram', 'caption'), true);
    assert.equal(isFieldOverridden(c, 'facebook', 'caption'), false);
    assert.equal(isFieldOverridden(c, 'youtube', 'title'), false);
    console.log('✓ U3 passed: Instagram edit isolation + override tracking');
  }

  // U4: Facebook edits cannot overwrite Instagram, YouTube, or master.
  {
    let c = fresh();
    c = editPlatformField(c, 'facebook', 'caption', 'FB CUSTOM');
    assert.equal(c.instagram.caption, 'Master description body.\n\n#shorts #maker');
    assert.equal(c.youtube.title, 'Master Title');
    assert.equal(c.master.description, 'Master description body.');
    assert.equal(isFieldOverridden(c, 'facebook', 'caption'), true);
    assert.equal(isFieldOverridden(c, 'instagram', 'caption'), false);
    console.log('✓ U4 passed: Facebook edit isolation');
  }

  // U5: master edits never propagate silently to any platform.
  {
    let c = fresh();
    c = editMasterField(c, 'description', 'MASTER CHANGED');
    c = editMasterField(c, 'title', 'NEW MASTER TITLE');
    c = editMasterField(c, 'hashtags', '#changed');
    assert.equal(c.instagram.caption, 'Master description body.\n\n#shorts #maker');
    assert.equal(c.facebook.caption, 'Master description body.\n\n#shorts #maker');
    assert.equal(c.youtube.title, 'Master Title');
    assert.deepEqual(c.youtube.tags, ['shorts', 'maker']);
    assert.deepEqual(c.instagram.overriddenFields, []);
    console.log('✓ U5 passed: no silent master overwrite');
  }

  // U6: explicit Copy from master syncs only the targeted platform/fields
  // and clears overridden flags for exactly those fields.
  {
    let c = fresh();
    c = editPlatformField(c, 'instagram', 'caption', 'IG CUSTOM');
    c = editPlatformField(c, 'facebook', 'caption', 'FB CUSTOM');
    c = editMasterField(c, 'description', 'V2 description');
    // Single-field copy: only IG caption updates; FB keeps its custom value.
    c = copyMasterToPlatform(c, 'instagram', ['caption']);
    assert.equal(c.instagram.caption, 'V2 description\n\n#shorts #maker');
    assert.equal(c.facebook.caption, 'FB CUSTOM');
    assert.equal(isFieldOverridden(c, 'instagram', 'caption'), false);
    assert.equal(isFieldOverridden(c, 'facebook', 'caption'), true);
    // Whole-platform copy incl. first comment.
    c = editPlatformField(c, 'facebook', 'firstComment', 'FB C');
    c = copyMasterToPlatform(c, 'facebook');
    assert.equal(c.facebook.caption, 'V2 description\n\n#shorts #maker');
    assert.equal(c.facebook.firstComment, 'Master pinned comment');
    assert.deepEqual(c.facebook.overriddenFields, []);
    // YouTube title copies only on explicit action — never automatically.
    c = editMasterField(c, 'title', 'V2 TITLE');
    assert.equal(c.youtube.title, 'Master Title');
    c = copyMasterToPlatform(c, 'youtube', ['title']);
    assert.equal(c.youtube.title, 'V2 TITLE');
    assert.equal(isFieldOverridden(c, 'youtube', 'title'), false);
    console.log('✓ U6 passed: explicit copy-from-master semantics');
  }

  // U7: Reset to master restores every field of one platform only.
  {
    let c = fresh();
    c = editPlatformField(c, 'youtube', 'title', 'CUSTOM YT');
    c = editPlatformField(c, 'youtube', 'privacyStatus', 'public');
    c = editPlatformField(c, 'instagram', 'caption', 'IG CUSTOM');
    c = resetPlatformToMaster(c, 'youtube');
    assert.equal(c.youtube.title, 'Master Title');
    assert.equal(c.youtube.privacyStatus, 'unlisted');
    assert.deepEqual(c.youtube.tags, ['shorts', 'maker']);
    assert.deepEqual(c.youtube.overriddenFields, []);
    assert.equal(c.instagram.caption, 'IG CUSTOM');
    assert.equal(isFieldOverridden(c, 'instagram', 'caption'), true);
    console.log('✓ U7 passed: reset-to-master is platform-scoped');
  }

  // U8: tags stay separate from hashtags; invalid privacy rejected.
  {
    let c = fresh();
    c = editPlatformField(c, 'youtube', 'tags', ['a', 'b']);
    assert.equal(c.master.hashtags, '#shorts #maker');
    assert.equal(c.instagram.caption, 'Master description body.\n\n#shorts #maker');
    assert.throws(() =>
      editPlatformField(c, 'youtube', 'privacyStatus', 'everyone' as 'public')
    );
    console.log('✓ U8 passed: tag/hashtag separation + privacy guard');
  }

  // U9: runtime field allowlists reject cross-shape/junk fields (defense for
  // untyped callers; TS overloads prevent this at compile time).
  {
    const c = fresh();
    assert.throws(() =>
      editPlatformField(c, 'youtube', 'caption' as 'title', 'junk')
    );
    assert.throws(() =>
      editPlatformField(c, 'instagram', 'title' as 'caption', 'junk')
    );
    assert.throws(() =>
      copyMasterToPlatform(c, 'youtube', ['caption' as 'title'])
    );
    assert.throws(() =>
      copyMasterToPlatform(c, 'facebook', ['privacyStatus' as 'caption'])
    );
    // Failed calls leave the input object untouched (clone-before-write).
    assert.equal((c.youtube as unknown as Record<string, unknown>).caption, undefined);
    assert.equal((c.instagram as unknown as Record<string, unknown>).title, undefined);
    console.log('✓ U9 passed: runtime field allowlists');
  }

  console.log('\n✅ ALL UNIFIED CONTENT MODEL TESTS PASSED!\n');
}

runUnifiedContentModelTests().catch((err) => {
  console.error('\n❌ UNIFIED CONTENT MODEL TESTS FAILED:', err);
  process.exit(1);
});
